import { ConvexError } from "convex/values";
import { alertsFromPrompt, applyMatchConditions, canonicalUrl, DAY_MS, isProductMonitor, PAGE_NOT_FOUND, productItem, wantsProductAlerts, type AlertChoices, type ExtractedItem, type MatchConditions } from "@prowl/shared";
import type { Doc } from "./_generated/dataModel";

/** The visitor's IP address, added by our own site (lib/auth-server.ts) when it passes a sign-in on. */
export const VISITOR_HEADER = "x-pagealert-visitor";
/** SCRAPER_API_KEY, which our site and Convex both hold. It proves our site wrote VISITOR_HEADER. */
export const SITE_KEY_HEADER = "x-pagealert-site-key";

export { MATCH_SCORE_THRESHOLD, alertsOnScore, matchConfidence, MATCH_CONFIDENCE_LABEL, canonicalUrl, wantsProductAlerts } from "@prowl/shared";

/** A product monitor whose owner wants a stock or price alert. */
export function wantsProductRead(monitor: Pick<Doc<"monitors">, "alertOn" | "schema" | "groupId" | "url">): boolean {
  return wantsProductAlerts(monitor.alertOn) && isProductMonitor(monitor);
}

/** The scraper rejects longer titles with a 400, which would fail every check until the monitor parks. */
const MAX_PRODUCT_TITLE = 500;

/**
 * The product's name, for finding it on the page and naming it in alerts. A
 * listing in a product uses its search result's title. Otherwise it is the
 * product item from the last full read (see productItem).
 */
export function productTitle(monitor: Pick<Doc<"monitors">, "name" | "schema" | "productTitle" | "url">): string {
  const title = monitor.productTitle ?? productItem(monitor.schema, monitor.url)?.title;
  const name = typeof title === "string" && title.trim() ? title.trim() : monitor.name;
  return name.slice(0, MAX_PRODUCT_TITLE);
}

/** The alerts a monitor's prompt asks for, once its page is read as one product. */
export function promptAlerts(monitor: Pick<Doc<"monitors">, "prompt" | "schema" | "url">): AlertChoices | undefined {
  const product = productItem(monitor.schema, monitor.url);
  if (!product) return undefined;
  return alertsFromPrompt(monitor.prompt, typeof product.currency === "string" ? product.currency.toUpperCase() : undefined);
}

/** A monitor's alerts after a full read, which turns on what the prompt asks for unless alerts are set. */
export function alertsAfterRead(
  monitor: Pick<Doc<"monitors">, "alertOn" | "alertsFollowPrompt" | "prompt" | "schema" | "url">
): AlertChoices | undefined {
  return monitor.alertOn ?? (monitor.alertsFollowPrompt ? promptAlerts(monitor) : undefined);
}

/**
 * After a first full read, how soon the first routine check runs. That check
 * records the entries already on the page, and a product's price and stock.
 * Anything that appears before it can't be told from what was there.
 */
export const FIRST_CHECK_DELAY_MS = 60_000;

/**
 * A scan still "scanning" after this is stuck: a real one takes about 6
 * minutes at most. Pausing it then is immediate, as there is no scan left to
 * wait for, and scheduler.releaseStuckScans hands it back to the scheduler.
 */
export const STUCK_SCAN_MS = 15 * 60_000;

type ScanState = Pick<Doc<"monitors">, "status" | "pauseAfterScan" | "scanStartedAt" | "createdAt">;

/**
 * Monitors from before scanStartedAt are dated from creation. updatedAt
 * would move on any edit. At worst a pause then lands at once, as it did
 * before pauses waited for scans.
 */
export function scanStuck(m: ScanState, now: number): boolean {
  return m.status === "scanning" && now - (m.scanStartedAt ?? m.createdAt) > STUCK_SCAN_MS;
}

/** Set to pause once its scan ends. A stuck scan never ends, so its pause is not pending. */
export function pausePending(m: ScanState, now: number): boolean {
  return m.status === "scanning" && m.pauseAfterScan === true && !scanStuck(m, now);
}

/** Paused, or about to be. Either way, the next action offered is Resume. */
export function isPausedOrPausing(m: ScanState, now: number): boolean {
  return m.status === "paused" || pausePending(m, now);
}

/** Longest message the feedback dialog accepts. */
export const FEEDBACK_MAX = 2000;

/** The counters row holding when this user last sent feedback. */
export const feedbackSlotKey = (userId: string) => `contact:${userId}`;
/** Start of a user's daily preview proxy counter names. Account deletion removes their rows by it. */
export const previewUserPrefix = (userId: string) => `previewProxy:${userId}:`;

/** Start of a user's MCP call counter names. Account deletion removes their row by it. */
export const mcpCallPrefix = (userId: string) => `mcpCalls:${userId}:`;

/** Maximum retry attempts before marking a monitor as error */
export const MAX_RETRIES = 3;

/**
 * Minimum gap between error alerts for one monitor. A flapping monitor
 * (works, fails, works) re-enters "error" each time, and each entry would
 * otherwise send a fresh alert. The "checks stopped" notice ignores this.
 */
export const ERROR_ALERT_COOLDOWN_MS = 7 * DAY_MS;

/**
 * Confirmed Scrapfly blocks (proxy, asp=true) before a monitor stops being
 * rescheduled entirely. Scrapfly is the specialist for anti-bot pages — if it
 * gets blocked this many times, the site has genuinely beaten it and further
 * 6-hourly attempts are pure spend.
 *
 * Only blocks on the recovery lane count (see confirmedProxyBlock in
 * scheduler.ts), so these are ERROR_RECOVERY_INTERVAL_MS apart. Counting the
 * fast 2min/8min ladder instead would park a live monitor inside one
 * Cloudflare spike.
 */
export const MAX_PROXY_BLOCKS = 2;

/**
 * How often an errored monitor retries. Slow enough not to burn scrapes on a
 * permanently dead URL, fast enough to self-heal within a day of a fix.
 */
export const ERROR_RECOVERY_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * Consecutive failures before a monitor that has never once succeeded stops
 * being rescheduled.
 *
 * A monitor that has never worked was set up wrong — a dead URL, a page we
 * cannot read, a prompt matching nothing. Unlike a monitor that worked and
 * broke, there is no outage for it to recover from, so the 6h recovery lane
 * just bills forever. Eight of them were doing exactly that, at 40 to 52
 * failures each, and together with the rest of the error lane accounted for
 * 18% of all scans.
 *
 * 32 sits beyond anything that has ever come good: across six months of prod
 * the worst monitor to eventually succeed needed 30 failures first, and every
 * other one managed it inside 9. Deliberately generous — a monitor that has
 * worked even once is exempt by construction (checkCount counts successes
 * only), so this never decides anything for a working monitor.
 *
 * Counted in `retryCount`. A success resets it, and so does the manual retry
 * path (monitors.ts saveScanError), which rewrites
 * it to a small number. So pressing Retry on a parked monitor deliberately
 * buys it the better part of another budget — an explicit "I have fixed it,
 * try again" is worth more than a scheduled attempt.
 */
export const MAX_NEVER_SUCCEEDED_RETRIES = 32;

/**
 * The longest a monitor that has never been read keeps retrying before it
 * parks. The fast ladder ends at MAX_RETRIES; every failure after that is
 * ERROR_RECOVERY_INTERVAL_MS apart until MAX_NEVER_SUCCEEDED_RETRIES. A ceiling,
 * not a promise: a site that also refuses our proxy parks after
 * MAX_PROXY_BLOCKS recovery-lane attempts, about half a day. The
 * blocked-first-scan toast quotes it as "up to", which holds either way, and
 * both parks send the email that toast mentions.
 */
export const NEVER_SUCCEEDED_RETRY_DAYS = Math.round(
  ((MAX_NEVER_SUCCEEDED_RETRIES - MAX_RETRIES) * ERROR_RECOVERY_INTERVAL_MS) / DAY_MS,
);

const PARK_OPENING = "Checks have stopped. ";
const PARK_CLOSING = " Use Retry to try again.";

/** What a parked monitor's lastError says, on every channel. */
export function parkMessage(reason: string): string {
  return `${PARK_OPENING}${reason}${PARK_CLOSING}`;
}

/** The reason alone, for a screen with its own "checks stopped" title and Retry button. */
export function parkReasonOf(lastError: string): string {
  return lastError.startsWith(PARK_OPENING) && lastError.endsWith(PARK_CLOSING)
    ? lastError.slice(PARK_OPENING.length, -PARK_CLOSING.length)
    : lastError;
}

/**
 * Why a monitor stopped being rescheduled, in the user's words. Set as
 * `lastError` at the park and passed to the stopped-checks alerts, so the
 * email, Telegram, Discord, push and in-app copies cannot drift apart or
 * describe the wrong park — see the park branches in scheduler.ts.
 */
export const PARK_REASON_PROXY_BLOCKED =
  "This site blocks automated access even through our proxy, so every attempt was turned away.";
export const PARK_REASON_PAGE_GONE =
  "The shop says this page no longer exists, so the listing may have been removed or moved.";
export const PARK_REASON_NEVER_SUCCEEDED =
  "We have never managed to read this page since you set the monitor up, so it is worth checking the URL and the prompt.";

/**
 * How often a proxy-preferred monitor tries direct again. Without this a site
 * that drops its anti-bot protection keeps costing Scrapfly credits forever.
 *
 * Counted in checks, and proxy-preferred monitors are floored at
 * PROXY_MIN_INTERVAL_MS, so this is really "every N x 6 hours". At 20 that was
 * five days of paying Scrapfly for a site that may have dropped its WAF on day
 * one; 8 brings it back to about two.
 */
export const PROXY_REPROBE_EVERY = 8;

/**
 * Sites that block every direct fetch, so their checks always go through the
 * proxy, with no direct re-probe. Costco serves an empty page rather than a
 * challenge, so it never read as blocked and every retry failed the same way.
 * Matches the domain and its subdomains.
 */
const PROXY_FIRST_DOMAINS = ["costco.com"];

export function isProxyFirstHost(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return PROXY_FIRST_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
}

/**
 * One classifier for "the site refused us" across scheduler, scan errors, and
 * operator tooling. An empty page does not count: a page can be briefly empty,
 * and a block moves a monitor towards a park. It gets a proxy retry instead
 * (isEmptyPageError). PROXY_FIRST_DOMAINS skips even the first direct attempt.
 */
export function isBlockedError(message: string): boolean {
  return /blocking automated access|anti-bot|CAPTCHA|Cloudflare|Access denied|blocked/i.test(message);
}

/**
 * The scraper's error for a page that did not load in time. Its wording says
 * "blocking", so it counts as a block for the retry, which may use the proxy.
 * But a slow load is not evidence the site needs the proxy every time.
 */
export function isSlowLoadError(message: string): boolean {
  return message.startsWith("Page took too long to load");
}

/** Start of a quick check's error for a page that loaded with almost nothing on it. */
export const EMPTY_PAGE = "Page inaccessible — no meaningful content found";

/**
 * Some sites answer our browser with an empty page instead of a challenge.
 * That is not counted as a block (see isBlockedError), but it does earn the
 * retries one go through the proxy. A site the proxy has to rescue that way
 * twice running is treated as needing it from then on.
 */
export function isEmptyPageError(message: string): boolean {
  return message.startsWith(EMPTY_PAGE);
}

/** The scraper's error for a page the shop answered 404 or 410 for. */
export function isPageGoneError(message: string): boolean {
  return message.startsWith(PAGE_NOT_FOUND);
}

/** Start of the error for a check that failed before our scraper answered it. */
export const SCRAPER_UNREACHABLE = "Scraper unreachable";

/**
 * The error for a scraper response that is not OK. The scraper's own failures
 * are JSON with an `error` code and a message for the user. A 502 to 504
 * without that code came from the platform in front of the scraper, which
 * answers for it while it restarts, in HTML or in JSON of its own.
 */
export function scraperFailure(status: number, body: string, label: string): string {
  let parsed: { error?: unknown; message?: unknown; fault?: unknown } | null = null;
  try {
    parsed = JSON.parse(body);
  } catch {
    // Not JSON: handled below.
  }
  if (status >= 502 && status <= 504 && typeof parsed?.error !== "string") return `${SCRAPER_UNREACHABLE} (${status})`;
  if (parsed?.fault === "service") return `${SCRAPER_FAULT} (${status}): ${typeof parsed.message === "string" ? parsed.message : ""}`;
  if (typeof parsed?.message === "string" && parsed.message) return parsed.message;
  return parsed === null && body ? `${label} (${status}): ${body.slice(0, 200)}` : `${label} (${status})`;
}

/**
 * Start of the error for a check the scraper failed on its own side, such as
 * a browser that will not launch. Scrapers from before `fault` send none, and
 * their faults read as the page's.
 */
export const SCRAPER_FAULT = "Scraper fault";

export function isScraperFault(message: string): boolean {
  return message.startsWith(SCRAPER_FAULT);
}

/** A check that never reached our scraper: the platform answered for it, or the connection failed. */
export function isScraperUnreachable(message: string): boolean {
  return message.startsWith(SCRAPER_UNREACHABLE) || /^(error sending request|fetch failed)/i.test(message);
}

/**
 * How long a page may stay a fraction of its size before that is believed.
 * Prod walls ran one to five hours. A page that shrank for good, every
 * vacancy filled, must not keep its old match count for ever.
 */
export const WRONG_PAGE_HOLD_MS = 24 * 60 * 60_000;

/** How long a check waits when it could not reach the scraper. Longer than a redeploy takes. */
export const SCRAPER_UNREACHABLE_RETRY_MS = 5 * 60_000;

/**
 * How many checks a monitor has put off before the next one counts as a
 * failure. Half an hour covers a redeploy. A page that crashes the scraper
 * gets the same answer for good, and has to climb the retry ladder like any
 * other, so only a check that works starts the count again.
 */
export const MAX_DEFERRED_CHECKS = 6;

export type CheckFailureKind = "proxy_provider" | "ai_billing" | "timeout" | "blocked" | "page_gone" | "other";

/** What a failed check ran into, for the check_failed event. */
export function checkFailureKind(message: string, isTimeout: boolean): CheckFailureKind {
  if (message.startsWith("Fallback provider error")) return "proxy_provider";
  if (/AI service error 40[01]|authentication error|credit balance|billing/i.test(message)) return "ai_billing";
  if (isTimeout || isSlowLoadError(message)) return "timeout";
  if (isBlockedError(message)) return "blocked";
  if (isPageGoneError(message)) return "page_gone";
  return "other";
}

/**
 * Identity of a matched item, for deciding whether a match is new.
 *
 * Deliberately not `getItemKey` from @prowl/shared, which falls back to
 * `title-price`. That key exists so the blacklist can pin an exact listing;
 * here a price move on the same product must not read as a new match, or every
 * repricing would email the user.
 */
export function matchKey(item: { url?: unknown; title?: unknown; name?: unknown }): string {
  const url = item.url ? String(item.url).trim() : "";
  // Canonical, not raw: Amazon stamps a timestamp and a per-request token on
  // every product link, so the raw URL made one unchanged listing a new
  // arrival on every single check.
  if (url) return canonicalUrl(url);
  const title = String(item.title ?? item.name ?? "").trim().toLowerCase();
  if (title) return title;
  // An AI schema is free to produce items with neither a url nor a title —
  // {description, price}, say. Falling through to "" there would make every key
  // empty, so newMatchKeys would filter them all out and the monitor would
  // never alert again. Hash the item instead: stable for an unchanged item,
  // different for a new one, which is all the diff needs. Stock is left out:
  // the read can flip between true and null, and that is not a new item.
  const { inStock: _stock, ...rest } = item as Record<string, unknown>;
  return `#${hash(JSON.stringify(rest))}`;
}

/**
 * The sold-out keys to queue for quick-check rechecks after an AI read, when
 * the prompt asks for stock: entries that would match but for their stock.
 * Keys already queued stay unless this read saw them in stock, because a
 * queued entry is already seen and nothing else would judge it again.
 */
export function soldOutKeysOf(schema: unknown, queued: string[] = []): string[] {
  const { items, matchConditions } = (schema ?? {}) as { items?: unknown; matchConditions?: MatchConditions };
  if (matchConditions?.inStockOnly !== true) return [];
  const read = Array.isArray(items) ? (items as ExtractedItem[]) : [];
  const back = new Set(read.filter((i) => i.inStock === true).map(matchKey));
  const soldOut = applyMatchConditions(read, { ...matchConditions, inStockOnly: false }).filter((i) => i.inStock === false);
  return [...new Set([...queued.filter((k) => !back.has(k)), ...soldOut.map(matchKey)])];
}

/** Hash of a quick-check entry's own text. A restock changes it. */
export function entryTextHash(entry: { title: string; price: number | null; snippet: string }): string {
  return hash(`${entry.title}|${entry.price}|${entry.snippet}`);
}

/** FNV-1a. Short, synchronous, and good enough to tell two items apart. */
function hash(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * Keys present now that were not present last time.
 *
 * `previous` being undefined means this monitor has no baseline yet — it
 * predates match tracking, or this is its first extract. Returning nothing
 * seeds the baseline silently instead of announcing every existing match as
 * new, which would have emailed half the fleet the moment this shipped.
 */
export function newMatchKeys(
  previous: string[] | undefined,
  current: string[]
): string[] {
  if (previous === undefined) return [];
  // Baselines recorded before keys were canonicalised hold raw URLs. Counting
  // both forms as seen means the switch costs nobody a repeat alert for
  // everything already on their page; the next write stores canonical only.
  const seen = new Set<string>();
  for (const key of previous) {
    seen.add(key);
    seen.add(canonicalUrl(key));
  }
  return [...new Set(current.filter((k) => k && !seen.has(k)))];
}

/** Hostname without www., or the raw string if it does not parse. */
export function displayHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** What the user picks after "No, it wasn't a good match", in the order shown. */
export const BAD_MATCH_LABELS = {
  wrong_item: "Wrong item",
  wrong_price: "Wrong price",
  sold_out: "Sold out",
  other: "Something else",
} as const;

/** Filter out blacklisted items from a matches array based on item title/url keys */
export function filterBlacklisted<T extends { title?: unknown; url?: unknown; price?: unknown }>(matches: T[], blacklist: string[]): T[] {
  if (!blacklist || blacklist.length === 0) return matches;
  // Both forms of every stored key. A blacklist entry saved from a listing
  // whose URL carries a per-request token would otherwise stop matching the
  // moment the page was scraped again, and the hidden item would come back.
  const blacklistSet = new Set<string>();
  for (const key of blacklist) {
    blacklistSet.add(key);
    blacklistSet.add(canonicalUrl(key));
  }
  return matches.filter((m) => {
    // Match the same key logic as getItemKey in @prowl/shared
    const url = m.url ? String(m.url) : null;
    const key = url ?? `${String(m.title ?? "")}-${String(m.price ?? "")}`;
    return !blacklistSet.has(key) && !blacklistSet.has(canonicalUrl(key));
  });
}

/** An http(s) address safe to link to, or undefined. Shop pages can hold any scheme. */
export function webUrl(url: unknown): string | undefined {
  try {
    const parsed = new URL(String(url));
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 32 random bytes as hex. Hex rather than base64url because it needs no
 * encoder that may or may not exist in this runtime, and it is URL-safe by
 * construction — the length of the link is not worth a dependency.
 */
export function mintToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

const BLOCKED_HOSTS = [
  "localhost", "127.0.0.1", "0.0.0.0", "[::1]",
  "metadata.google.internal", "169.254.169.254",
];

/**
 * Validate a monitor URL: checks length, protocol, blocked hosts,
 * private IP ranges, and FQDN requirement. Throws on failure.
 * Returns the parsed URL on success.
 */
export function validateMonitorUrl(url: string, maxLength = 2048): URL {
  if (url.length > maxLength) {
    throw new ConvexError(`URL exceeds maximum length of ${maxLength} characters`);
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ConvexError("Invalid URL format");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ConvexError("Only http and https URLs are allowed");
  }
  const hostname = parsed.hostname.toLowerCase();
  if (BLOCKED_HOSTS.includes(hostname)) {
    throw new ConvexError("This hostname is not allowed");
  }
  const ipMatch = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipMatch) {
    const [, a, b] = ipMatch.map(Number);
    if (a === 10 || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168) || a === 127 || (a === 169 && b === 254) || a === 0) {
      throw new ConvexError("URLs pointing to private/internal IP addresses are not allowed");
    }
  }
  // Block IPv6 private/link-local/loopback ranges (fc00::/7, fe80::/10, ::1, ::ffff-mapped private)
  const ipv6Match = hostname.match(/^\[([a-f0-9:]+(?:\.\d+)*)\]$/i);
  if (ipv6Match) {
    const addr = ipv6Match[1]!.toLowerCase();
    if (
      addr === "::1" ||
      addr === "::" ||
      addr.startsWith("fc") ||
      addr.startsWith("fd") ||
      addr.startsWith("fe80") ||
      addr.startsWith("::ffff:127.") ||
      addr.startsWith("::ffff:10.") ||
      addr.startsWith("::ffff:192.168.") ||
      addr.startsWith("::ffff:0.")
    ) {
      throw new ConvexError("URLs pointing to private/internal IP addresses are not allowed");
    }
  }
  if (!hostname.includes(".")) {
    throw new ConvexError("URL must use a fully qualified domain name");
  }
  return parsed;
}

/** Convert a check interval string to milliseconds */
export function intervalToMs(interval: string): number {
  const map: Record<string, number> = {
    "5m": 5 * 60_000,
    "15m": 15 * 60_000,
    "30m": 30 * 60_000,
    "1h": 60 * 60_000,
    "6h": 6 * 60 * 60_000,
    "24h": 24 * 60 * 60_000,
  };
  return map[interval] ?? 60 * 60_000;
}

/**
 * Slowest cadence a site that only answers through the proxy is allowed to
 * run at. Every check on such a monitor spends a Scrapfly call, so an hourly
 * one burns the monthly budget six times faster than a six-hourly one — and
 * that budget is shared, so a handful of blocked sites can starve escalation
 * for everyone. A site earns its way back off via PROXY_REPROBE_EVERY.
 */
export const PROXY_MIN_INTERVAL_MS = 6 * 60 * 60_000;

/** How long until this monitor's next check, with the proxy floor applied */
export function effectiveIntervalMs(monitor: {
  checkInterval: string;
  proxyPreferred?: boolean;
}): number {
  const base = intervalToMs(monitor.checkInterval);
  return monitor.proxyPreferred === true ? Math.max(base, PROXY_MIN_INTERVAL_MS) : base;
}

/** True when the proxy floor, not the interval the user picked, sets the pace. */
export function isProxyFloored(monitor: { checkInterval: string; proxyPreferred?: boolean }): boolean {
  return effectiveIntervalMs(monitor) > intervalToMs(monitor.checkInterval);
}

/**
 * The match email's Sprint offer, as sendMatchAlert args: only for Free users,
 * and never on a proxy-only site, which checks every 6 hours on any plan.
 */
export function sprintOfferTo(
  tier: string,
  monitor: { userId: string; url: string; proxyPreferred?: boolean }
): { offerSprintTo?: string } {
  const proxyOnly = monitor.proxyPreferred === true || isProxyFirstHost(monitor.url);
  return tier === "free" && !proxyOnly ? { offerSprintTo: monitor.userId } : {};
}

/** Escape text for HTML element content and quoted attributes. */
export function esc(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
