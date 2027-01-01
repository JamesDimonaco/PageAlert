import { chromium, type Browser, type Page, type Request } from "playwright";
import { PAGE_NOT_FOUND, type PagePicture, type ScrapeResponse } from "@prowl/shared";
import { readDocHut } from "./doc-huts.js";
import { readGreatWalk } from "./doc-walks.js";
import { pictureCalendar, takePicture, type BookingCalendar } from "./picture.js";
import { hashContent } from "../utils/content-hash.js";
import { resolvesToPrivate, validateUrlForScraping } from "../utils/url-validation.js";

type LaunchedBrowser = { instance: Browser; userAgent: string };

/**
 * Shared by every caller: scrapes arrive in bursts, and a caller that
 * launched its own browser would leave the others' running unclosed.
 */
let browserLaunch: Promise<LaunchedBrowser> | null = null;

/**
 * Maximum number of concurrent browser contexts. Each one is a live renderer,
 * so this is a memory ceiling and raising it to cover peaks is the wrong
 * trade: a rejection costs one check, an OOM kills the browser and every
 * check in flight with it.
 *
 * Bursts are absorbed by waiting instead. A full extract runs up to 120s
 * against a one-minute cron tick, so several of the scheduler's dispatches
 * overlap, and manual scans share this pool — but they overlap in bursts, not
 * steadily, and a caller that waits a few seconds for a slot beats one that
 * gets an error the scheduler records as a failed check.
 */
const MAX_CONCURRENT_CONTEXTS = 20;
/** Well inside the caller's 90s quick-check and 120s extract timeouts */
const SLOT_WAIT_MS = 20_000;
let activeContexts = 0;

/**
 * Wait for a free context slot, giving up rather than queueing forever.
 * The check and the increment share a tick, so two callers can't take the
 * same slot.
 */
async function acquireContextSlot(): Promise<void> {
  const deadline = Date.now() + SLOT_WAIT_MS;
  while (activeContexts >= MAX_CONCURRENT_CONTEXTS) {
    if (Date.now() >= deadline) {
      throw new Error("Too many concurrent scraping requests. Please try again later.");
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  activeContexts++;
}

/**
 * A failure of the scraper itself, not of the page it was asked for. The web
 * app puts such a check off instead of counting it against the monitor.
 */
export class ServiceFault extends Error {}

/** Maximum response body size (5MB) to prevent memory exhaustion */
const MAX_RESPONSE_SIZE = 5 * 1024 * 1024;

/** Hard cap on timeout to prevent indefinite resource consumption */
const MAX_TIMEOUT = 60000;

async function getBrowser(relaunched = false): Promise<LaunchedBrowser> {
  const launch = browserLaunch ?? (browserLaunch = launchBrowser());
  let launched: LaunchedBrowser;
  try {
    launched = await launch;
  } catch (error) {
    // Let the next caller retry rather than inherit this failure forever
    if (browserLaunch === launch) browserLaunch = null;
    throw error;
  }
  if (launched.instance.isConnected()) return launched;
  // Crashed or killed. Only the first caller to notice starts the relaunch.
  if (browserLaunch === launch) browserLaunch = null;
  // One that dies straight after launching would otherwise respawn in a loop
  if (relaunched) throw new Error("Browser disconnected right after launch");
  return getBrowser(true);
}

async function launchBrowser(): Promise<LaunchedBrowser> {
  const instance = await chromium.launch({
    // The full browser in new headless mode. The default headless shell
    // sends "HeadlessChrome" in sec-ch-ua on every request.
    channel: "chromium",
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      // Prevent the browser from accessing file:// and other dangerous protocols
      "--disable-file-system",
      // Limit process memory
      "--js-flags=--max-old-space-size=256",
    ],
  });
  try {
    // New headless still says "HeadlessChrome" in the user agent. Keep the
    // rest of the real string: a made-up one contradicts the version and
    // platform the engine reports in its client hints, itself a bot signal.
    const probe = await instance.newPage();
    const userAgent = (await probe.evaluate(() => navigator.userAgent)).replace("HeadlessChrome", "Chrome");
    await probe.close();
    return { instance, userAgent };
  } catch (error) {
    // The probe's error is the one worth reporting
    await instance.close().catch(() => {});
    throw error;
  }
}

/** No data call in this long means the page has what it came for. Its own scripts can pause between calls. */
const DATA_QUIET_MS = 2_000;
/**
 * When the wait for data stops, counted from the page loading. The dashboard
 * gives up on a scan at 55s, and a slow page can take 30s of that to load.
 */
const MAX_DATA_WAIT_MS = 15_000;

function isDataCall(request: Request, page: Page): boolean {
  // Calls made by embedded frames are ads and widgets, which are not read
  if (!["xhr", "fetch"].includes(request.resourceType()) || request.frame() !== page.mainFrame()) return false;
  if (request.method() !== "POST") return true;
  // A beacon posts nothing or plain text. A page asking for data posts JSON or a form.
  const contentType = request.headers()["content-type"];
  return contentType !== undefined && !contentType.startsWith("text/plain");
}

/**
 * Tracks the page's own data calls. The returned wait ends once they have
 * been quiet for a while, or at the deadline on a page that never stops.
 *
 * Playwright's "networkidle" would never come on most shops: it also waits on
 * ad beacons, and some of those are never answered.
 */
function trackDataCalls(page: Page): (deadline: number) => Promise<void> {
  const open = new Set<Request>();
  let lastActivity = Date.now();
  const settle = (request: Request) => {
    if (open.delete(request)) lastActivity = Date.now();
  };
  page.on("request", (request) => {
    if (!isDataCall(request, page)) return;
    open.add(request);
    lastActivity = Date.now();
  });
  page.on("requestfinished", settle);
  page.on("requestfailed", settle);

  return async (deadline) => {
    while (Date.now() < deadline && (open.size > 0 || Date.now() - lastActivity < DATA_QUIET_MS)) {
      await page.waitForTimeout(100);
    }
  };
}

/** How long to wait for the proxy, unless the caller can wait longer. */
const UNBLOCKER_TIMEOUT_MS = 45_000;

/** Prefix for failures of the fallback provider itself, as opposed to the site blocking us. */
export const FALLBACK_PROVIDER_ERROR = "Fallback provider error";

function isGoneStatus(status: number | undefined): status is 404 | 410 {
  return status === 404 || status === 410;
}

export class PageGone extends Error {
  constructor(status: 404 | 410, readonly picture?: PagePicture) {
    super(`${PAGE_NOT_FOUND} (HTTP ${status}). The shop may have removed or moved it.`);
  }
}

type ScrapflyResponse = {
  result?: {
    content?: string;
    success?: boolean;
    status_code?: number;
    error?: { code?: string; message?: string };
  };
  context?: { cost?: { total?: number } };
  message?: string;
};

/**
 * Blocked-site fallback: Scrapfly fetches the page with its anti-bot
 * protection and returns rendered HTML. Null when no key is configured so
 * the caller falls back to a direct fetch. Docs: docs/research/unblocker-providers.md
 */
async function fetchViaUnblocker(url: string, timeout: number): Promise<string | null> {
  const key = process.env.SCRAPFLY_API_KEY;
  if (!key) {
    console.warn("[scraper] Fallback requested but SCRAPFLY_API_KEY not set, using direct connection");
    return null;
  }
  // asp=true lets Scrapfly escalate the proxy pool only when a site needs it,
  // so a plain page costs 6 credits. The average was 34 in December 2026.
  const params = new URLSearchParams({ key, url, render_js: "true", asp: "true" });
  // Its own budget, not the page timeout: callers rarely pass one, and the
  // 30s default is too short for an anti-bot pass.
  const res = await fetch(`https://api.scrapfly.io/scrape?${params}`, {
    signal: AbortSignal.timeout(timeout),
  });
  const body = (await res.json().catch((error: unknown) => {
    // Our own cut-off, half way through the page, is not an unreadable answer.
    if (error instanceof Error && error.name === "TimeoutError") throw error;
    return null;
  })) as ScrapflyResponse | null;
  const result = body?.result;
  // Scrapfly got through and the shop answered "gone", whether Scrapfly
  // calls that a failure or passes the page on. Not a provider fault.
  if (isGoneStatus(result?.status_code)) throw new PageGone(result.status_code);
  if (!res.ok || !result || result.success === false || !result.content) {
    const reason = result?.error?.message ?? body?.message ?? (result ? "empty page" : `HTTP ${res.status}`);
    // ERR::ASP::* means Scrapfly reached the site and could not get past its
    // protection: a real block. Anything else is the provider itself failing
    // (bad key, no credits, outage) and must not be blamed on the site.
    if (result?.error?.code?.startsWith("ERR::ASP")) {
      throw new Error(`Site is blocking automated access: ${reason}`);
    }
    throw new Error(`${FALLBACK_PROVIDER_ERROR}: ${reason}`);
  }
  console.log(`[scraper] Fallback fetch ${url}: upstream ${result.status_code}, ${body?.context?.cost?.total ?? "?"} credits`);
  // The HTML is already rendered; running its scripts again against a fresh
  // DOM lets SPA hydration blank the page after we paid for it.
  return result.content.replace(/<script\b[\s\S]*?<\/script>/gi, "");
}

/** Ready Scrapfly's HTML for setContent: relative links need a real origin, and it comes with no doctype. */
function asDocument(html: string, url: string): string {
  const base = `<base href="${url.replace(/"/g, "&quot;")}">`;
  const page = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => `${m}${base}`) : `${base}${html}`;
  return `<!doctype html>${page}`;
}

/**
 * `about` is the monitor's name and prompt, for a page that shows nothing until a form is filled in.
 * `pictureUnless` asks for a picture, unless the page's text still has this hash.
 */
type ScrapeOptions = { about?: string; pictureUnless?: string; timeout?: number; waitFor?: string; retryAttempt?: number; useProxy?: boolean; proxyTimeout?: number };

export async function scrapeUrl(url: string, options?: ScrapeOptions): Promise<ScrapeResponse> {
  // What is fetched for these is data, which makes no picture
  const forData = { ...options, pictureUnless: undefined };
  const booking =
    (await readDocHut(url, (gridUrl) => scrapePage(gridUrl, forData)))
    // Not through the proxy, which cannot post
    ?? (options?.about === undefined ? null : await readGreatWalk(url, options.about, (gridUrl, post) => scrapePage(gridUrl, { ...forData, useProxy: false }, post)));
  if (!booking) return scrapePage(url, options);
  const { calendar, ...read } = booking;
  const picture = calendar && (await pictureOf(read.text, options, () => drawCalendar(calendar)));
  return { ...read, ...(picture ? { picture: { ...picture, drawn: true } } : {}) };
}

/** A picture is an extra, so one that fails costs the check nothing. */
async function pictureOf(text: string, options: ScrapeOptions | undefined, take: () => Promise<string>): Promise<PagePicture | undefined> {
  const of = hashContent(text);
  if (options?.pictureUnless === undefined || options.pictureUnless === of) return undefined;
  try {
    return { jpeg: await take(), of };
  } catch (error) {
    console.warn("[scraper] No picture:", error instanceof Error ? error.message : error);
    return undefined;
  }
}

async function drawCalendar(calendar: BookingCalendar): Promise<string> {
  await acquireContextSlot();
  try {
    const { instance } = await getBrowser();
    const page = await instance.newPage();
    try {
      return await pictureCalendar(page, calendar);
    } finally {
      await page.close();
    }
  } finally {
    activeContexts--;
  }
}

/** With `post`, the address is asked for with that JSON as its body. */
async function scrapePage(url: string, options?: ScrapeOptions, post?: object): Promise<ScrapeResponse> {
  // SSRF protection: validate URL before making any request
  await validateUrlForScraping(url);

  // Enforce timeout cap
  const timeout = Math.min(options?.timeout ?? 30000, MAX_TIMEOUT);
  const retry = options?.retryAttempt ?? 0;
  const useProxy = options?.useProxy ?? false;

  const browser = () =>
    getBrowser().catch((error: unknown) => {
      throw new ServiceFault(error instanceof Error ? error.message : String(error));
    });

  // The fallback fetch is paid for, and the page it returns still needs a
  // browser. One that will not launch fails the check before the money goes.
  if (useProxy) await browser();

  // Fetched before taking a browser slot: the wait is pure HTTP
  const unblockedHtml = useProxy ? await fetchViaUnblocker(url, options?.proxyTimeout ?? UNBLOCKER_TIMEOUT_MS) : null;

  // Resource exhaustion protection: limit concurrent contexts
  await acquireContextSlot();

  try {
    const b = await browser();

    // Service workers are blocked because their requests never reach the
    // route handler below, so one could call addresses it would refuse.
    const context = await b.instance.newContext({ userAgent: b.userAgent, viewport: { width: 1920, height: 1080 }, serviceWorkers: "block" });

    const page = await context.newPage();

    const dataCallsQuiet = trackDataCalls(page);

    // Status of the last main-frame document, so a challenge that clears
    // itself and navigates to the real page is judged by where it ended up.
    let documentStatus: number | undefined;
    page.on("response", (response) => {
      if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) {
        documentStatus = response.status();
      }
    });

    // One lookup per host per scrape: a page asks the same few hosts for everything.
    const privateHosts = new Map<string, Promise<boolean>>();
    const isPrivateHost = (host: string): Promise<boolean> => {
      let verdict = privateHosts.get(host);
      if (!verdict) privateHosts.set(host, (verdict = resolvesToPrivate(host)));
      return verdict;
    };

    // Where redirects led, on the page and in its frames. The route handler never sees those.
    const redirectedTo: Promise<boolean>[] = [];
    page.on("request", (request) => {
      if (request.redirectedFrom()) redirectedTo.push(isPrivateHost(new URL(request.url()).hostname));
    });

    // Intercept all requests: block dangerous protocols and heavy resources
    let picturing = false;
    const BLOCKED_EXTENSIONS = /\.(png|jpg|jpeg|gif|webp|svg|ico|woff|woff2|ttf|mp4|webm)$/i;
    await page.route("**/*", async (route) => {
      const requestUrl = route.request().url();
      try {
        const parsedUrl = new URL(requestUrl);
        // Block non-http(s) protocols (file://, data://, etc.) to prevent SSRF via redirects
        if (!["http:", "https:"].includes(parsedUrl.protocol)) {
          return route.abort();
        }
        // Block heavy resources that slow things down and aren't needed for content
        if (!picturing && BLOCKED_EXTENSIONS.test(parsedUrl.pathname)) {
          return route.abort();
        }
        // A public page can redirect to, or load from, an address inside our
        // network. The check before the scrape saw only the first URL.
        if (await isPrivateHost(parsedUrl.hostname)) {
          return route.abort();
        }
      } catch {
        return route.abort();
      }
      if (post && route.request().isNavigationRequest()) {
        return route.continue({
          method: "POST",
          postData: JSON.stringify(post),
          headers: { ...route.request().headers(), "content-type": "application/json" },
        });
      }
      return route.continue();
    });

    const picture = (text: string, blocked = false) =>
      pictureOf(text, options, async () => {
        picturing = true;
        const jpeg = await takePicture(page, blocked);
        if ((await Promise.all(redirectedTo)).includes(true)) throw new Error("something on the page came from a private address");
        return jpeg;
      });

    try {
      if (unblockedHtml !== null) {
        // Already rendered upstream; load it so the same DOM extraction runs
        await page.setContent(asDocument(unblockedHtml, url), { waitUntil: "domcontentloaded", timeout });
      } else {
        try {
          // Use domcontentloaded instead of networkidle - much more reliable
          // networkidle waits for zero network connections which many sites never reach
          await page.goto(url, { waitUntil: "domcontentloaded", timeout });
        } catch (error) {
          const drop = connectionDropReason(error);
          if (!drop) throw error;
          return { url, text: "", title: "", scrapedAt: new Date().toISOString(), blocked: true, blockReason: drop };
        }

        const dataDeadline = Date.now() + MAX_DATA_WAIT_MS;

        // Wait for the body to have meaningful content
        await page.waitForFunction(
          () => (document.body?.innerText?.length ?? 0) > 100,
          { timeout: 15000 }
        ).catch(() => {});

        if (options?.waitFor) {
          // Sanitize the waitFor selector to prevent injection
          const safeSelector = options.waitFor.slice(0, 200);
          await page.waitForSelector(safeSelector, { timeout: 10000 }).catch(() => {});
        }

        // Let JS frameworks render — wait longer on retries to give anti-bot challenges time to resolve
        await page.waitForTimeout(retry >= 1 ? 5000 : 3000);
        // A booking calendar can be the last of a dozen calls, long after the menu has rendered
        await dataCallsQuiet(dataDeadline);
      }

      // Read as a page, a 404 is a quiet success with nothing on it.
      if (unblockedHtml === null && isGoneStatus(documentStatus)) {
        // Gone is the news, so nothing that goes wrong with the picture may replace it
        const wanted = options?.pictureUnless !== undefined;
        throw new PageGone(documentStatus, wanted ? await getTextWithLinks(page).then((text) => picture(text), () => undefined) : undefined);
      }

      const title = (await page.title()).slice(0, 500);

      // Scrapfly only returns success once its anti-bot pass got a real page,
      // and real pages embed captcha widgets in forms, so only run our own
      // detector on direct fetches.
      const botCheck = unblockedHtml !== null
        ? { blocked: false as const }
        : blockedByStatus(documentStatus) ?? await detectAntiBot(page);

      const text = await getTextWithLinks(page);

      // The route handler above never sees a redirect's later hops: the
      // browser follows those itself. So the page we ended on is checked
      // too, and one inside our network is not handed back. After the reads,
      // so a redirect that lands while they run is caught as well.
      const landed = new URL(page.url());
      if (landed.protocol.startsWith("http") && (await isPrivateHost(landed.hostname))) {
        throw new Error("URL resolves to a private/internal IP address");
      }

      // Enforce max response size
      if (text.length > MAX_RESPONSE_SIZE) {
        throw new Error("Page content exceeds maximum allowed size");
      }

      const seen = await picture(text, botCheck.blocked);
      return {
        url,
        text,
        title,
        scrapedAt: new Date().toISOString(),
        ...(seen ? { picture: seen } : {}),
        ...(botCheck.blocked ? { blocked: true, blockReason: botCheck.reason } : {}),
        ...(unblockedHtml !== null ? { proxied: true } : {}),
      };
    } finally {
      await context.close();
    }
  } finally {
    activeContexts--;
  }
}

/**
 * Extract text but convert <a> tags to [text](href) format so AI can extract URLs.
 *
 * Each card of a grid or list is set off as "\n\n• card\n\n", and there is no
 * other blank line. segment.ts reads those marks to keep a price with its product.
 */
export async function getTextWithLinks(page: Page): Promise<string> {
  return page.evaluate(() => {
    const selectorsToRemove = [
      "script",
      "style",
      "noscript",
      "nav",
      "footer",
      "header",
      "iframe",
      '[role="navigation"]',
      '[role="banner"]',
      '[role="contentinfo"]',
    ];

    const clone = document.body.cloneNode(true) as HTMLElement;
    // The clone has no styles, so what the page shows as boxes is asked of the page itself.
    const copies = clone.querySelectorAll("*");
    const boxes = [...document.body.querySelectorAll("*")].flatMap((el, i) =>
      /^(?:inline.*|contents|none)$/.test(getComputedStyle(el).display) ? [] : [copies[i]!]
    );
    const PRICE_SIGN = /[$£€₹]|kr\b|zł|Kč|\d[,:]-|\b(?:USD|GBP|EUR|AUD|CAD|DKK|SEK|NOK|PLN|CZK)/;
    // An old price is often told only by the line through it. The marks here
    // and below are characters no page prints, until the last lines.
    const STRUCK = "\uE002";
    let struck: Element | null = null;
    document.body.querySelectorAll("*").forEach((el, i) => {
      if (struck?.contains(el) || !getComputedStyle(el).textDecorationLine.includes("line-through") || !PRICE_SIGN.test(el.textContent ?? "")) return;
      struck = el;
      copies[i]!.prepend(STRUCK);
    });
    selectorsToRemove.forEach((selector) => {
      clone.querySelectorAll(selector).forEach((el) => el.remove());
    });

    // "$549" with a raised "99" would read as $54999, and "1.599" with a raised "95 €" as 95 €.
    clone.querySelectorAll("sup").forEach((sup) => {
      const cents = sup.textContent?.trim() ?? "";
      const price = sup.parentElement?.textContent?.trim() ?? "";
      if (!price.endsWith(cents)) return;
      const whole = price.slice(0, -cents.length);
      if (/^\d\d$/.test(cents) && /[$£€₹]\s*[\d,]*\d$/.test(whole)) sup.textContent = `.${cents}`;
      if (/^\d\d\s*€$/.test(cents) && /\d\s*$/.test(whole)) sup.textContent = `,${cents}`;
    });

    // Or the cents share a small box with the sign, beside the rest of the price.
    clone.querySelectorAll("*").forEach((cents) => {
      if (cents.children.length > 0 || !/^\s*\d\d\s*$/.test(cents.textContent ?? "")) return;
      let price = cents.parentElement;
      // Reading a long row of numbers once for each number takes seconds.
      while (price && price.childNodes.length < 10 && /^\s*\d\d\s*(?:zł|€)\s*$/.test(price.textContent ?? "")) price = price.parentElement;
      if (!price || price.childNodes.length >= 10 || !/^\d[\d .]* \d\d ?(?:zł|€)$/.test((price.textContent ?? "").replace(/\s+/g, " ").trim())) return;
      const after = document.createRange();
      after.setStartAfter(cents);
      after.setEndAfter(price.lastChild!);
      if (!/\d/.test(after.toString())) cents.textContent = `,${cents.textContent!.trim()}`;
    });

    // Boxes side by side need no space in the markup: "156" reviews and "189 €" would read as 156189 €.
    boxes.forEach((box) => {
      box.before("\n");
      box.after("\n");
    });
    // A shop can keep a price's cents in a box of their own. Each gap can match
    // only one way, or a run of blank lines takes seconds.
    const splitCents = /(\d)[^\S\n]*\n\s*(?=[.,]\d\d(?!\d))/g;
    // Or the sign, the dollars and the cents in a box each.
    const splitPrice = /([$£])[^\S\n]*\n\s*(\d[\d,]*)[^\S\n]*\n\s*(\d\d)(?=[^\S\n]*(?:\n|[\uE000\uE001]|$))/g;

    // Three or more siblings that each hold a link and a price are cards.
    const CARD_START = "\uE000";
    const CARD_END = "\uE001";
    const linked = new Set<Element>();
    clone.querySelectorAll("a[href]").forEach((a) => {
      for (let el: Element | null = a; el && !linked.has(el); el = el.parentElement) linked.add(el);
    });
    const priced = new Set<Element>();
    const texts = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      if (!PRICE_SIGN.test(texts.currentNode.nodeValue ?? "")) continue;
      for (let el = texts.currentNode.parentElement; el && !priced.has(el); el = el.parentElement) priced.add(el);
    }
    const marked = new Set<Element>();
    new Set([...priced].map((el) => el.parentElement)).forEach((parent) => {
      const cards = [...(parent?.children ?? [])].filter((el) => priced.has(el) && linked.has(el));
      cards
        .filter((card) => cards.filter(({ tagName }) => tagName === card.tagName).length >= 3)
        .forEach((card) => marked.add(card));
    });
    // A row of a grid holds boxes of one kind that each lead somewhere else. They are the cards.
    [...marked].forEach((row) => {
      const boxes = [...row.children].filter((el) => priced.has(el) && linked.has(el));
      const kinds = new Set(boxes.map((el) => `${el.tagName} ${el.classList[0]}`));
      const links = new Set(boxes.map((el) => (el.matches("a") ? el : el.querySelector("a[href]"))?.getAttribute("href")));
      if (boxes.length > 1 && kinds.size === 1 && links.size === boxes.length) boxes.forEach((card) => marked.add(card));
    });
    marked.forEach((card) => {
      card.before(CARD_START);
      card.after(CARD_END);
    });

    // Convert <a> tags to markdown-style links before extracting text
    clone.querySelectorAll("a[href]").forEach((a) => {
      const href = a.getAttribute("href");
      // On one line, as a link broken over two is not read as one. A no-break space can group thousands.
      const text = (a.textContent ?? "").replace(splitCents, "$1").replace(splitPrice, "$1$2.$3").replace(/[^\S\u00a0\u202f]+/g, " ").trim();
      if (!href || !text) return;

      if (!href.trim() || href.trim() === "#") return;
      try {
        // setContent pages have no location; their origin is the injected <base>
        const origin = document.location.href.startsWith("about:") ? document.baseURI : document.location.href;
        const parsed = new URL(href, origin);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
        a.textContent = `[${text}](${parsed.href})`;
      } catch {

        return;
      }
    });

    return clone.innerText
      .replace(splitCents, "$1")
      .replace(splitPrice, "$1$2.$3")
      .replace(/[\s\uE000\uE001]+/g, (gap) => (gap.includes(CARD_START) ? "\n\n• " : gap.includes(CARD_END) ? "\n\n" : gap.includes("\n") ? "\n" : gap))
      .replace(/(\b(?:was|rrp|mrp|uvp)\s*(?::\s*)?)?\uE002+(\s*(?:was|rrp|mrp|uvp)\b)?/gi, (_, above: string | undefined, inside: string | undefined, at: number, all: string) =>
        // "749 SEKWas 802 SEK" would hide the 749.
        (above ?? "") + (inside ?? "") || (/[^\s([]/.test(all[at - 1] ?? "") ? " Was " : "Was "))
      // On a line of its own "6 999 zł" is one number. In a sentence the 6 could be the end of a name.
      .replace(/(?<=(?:^|\n)(?:• )?\[?)\d{1,3}(?: \d{3})+(?=[,:]-|(?:[.,]\d\d)?\s?(?:€|kr|zł|Kč|EUR|DKK|SEK|NOK|PLN|CZK))/g, (price) => price.replaceAll(" ", "\u00a0"))
      .trim();
  });
}

/**
 * Akamai and similar WAFs often drop the connection instead of serving a block
 * page. Reported as a generic failure, that never reached the proxy: REI and
 * Best Buy monitors retried direct until they parked. Refused connections and
 * DNS failures are left out, as those mean the site is down or the URL is wrong.
 */
function connectionDropReason(error: unknown): string | null {
  const message = error instanceof Error ? error.message : "";
  const code = message.match(/net::(ERR_(?:CONNECTION_RESET|CONNECTION_CLOSED|EMPTY_RESPONSE|HTTP2_PROTOCOL_ERROR))/)?.[1];
  return code ? `Connection dropped (${code})` : null;
}

/**
 * Anti-bot services answer with a 403 whatever the page text says, and their
 * block pages often match none of detectAntiBot's markers. 503 is left out as
 * often a site outage, and 429 as usually our own burst being rate limited:
 * flagging either sends a healthy monitor to the proxy and its 6h interval.
 */
function blockedByStatus(status: number | undefined): { blocked: true; reason: string } | null {
  return status === 403 ? { blocked: true, reason: "HTTP 403" } : null;
}

/**
 * Check if a page is serving an anti-bot challenge instead of real content.
 * High-confidence markers trigger immediately. Ambiguous markers only trigger
 * when the page has very little content (< 500 chars), since real pages can
 * contain phrases like "security check" or "access denied" in their normal content.
 *
 * High-confidence phrases are matched on visible text only. Matched on the
 * HTML, they caught real shops: a reCAPTCHA script on a login form, or a
 * <noscript> "please enable JavaScript" that a browser never shows.
 */
export async function detectAntiBot(page: Page): Promise<{ blocked: boolean; reason?: string }> {
  try {
    const result = await page.evaluate(() => {
      const html = document.documentElement.innerHTML.toLowerCase();
      const text = (document.body?.innerText ?? "").toLowerCase();
      const textLen = text.length;

      // Challenge widgets that are unmistakable whatever the page size:
      // PerimeterX and DataDome.
      const challengeSelectors: [string, string][] = [
        ["#px-captcha", "CAPTCHA challenge"],
        ['iframe[src*="captcha-delivery.com"]', "CAPTCHA challenge"],
      ];
      for (const [selector, reason] of challengeSelectors) {
        if (document.querySelector(selector)) return { blocked: true, reason };
      }

      // Always indicate blocking regardless of page size
      const highConfidence: [string, string][] = [
        ["verify you are human", "Human verification"],
        ["are you a robot", "Bot detection"],
        ["please enable javascript", "JavaScript required"],
        ["checking your browser", "Browser verification"],
      ];

      for (const [marker, reason] of highConfidence) {
        if (text.includes(marker)) {
          return { blocked: true, reason };
        }
      }

      // Only flag these on short pages (< 500 chars) — real product pages
      // can legitimately contain "access denied" or "security check" in
      // content, or "protected by reCAPTCHA" under a form
      if (textLen < 500) {
        const ambiguous: [string, string][] = [
          // Cookie banners say this on pages that are otherwise all there.
          ["enable cookies", "Cookies required"],
          ["captcha", "CAPTCHA challenge"],
          ["access denied", "Access denied"],
          ["just a moment", "Cloudflare challenge"],
          ["pardon our interruption", "Anti-bot interruption"],
          ["unusual traffic", "Unusual traffic detection"],
          ["security check", "Security check"],
          ["bot detection", "Bot detection"],
        ];

        for (const [marker, reason] of ambiguous) {
          if (html.includes(marker) || text.includes(marker)) {
            return { blocked: true, reason };
          }
        }
      }

      return { blocked: false };
    });
    return result;
  } catch {
    return { blocked: false };
  }
}
