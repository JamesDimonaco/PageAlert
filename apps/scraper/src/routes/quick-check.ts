import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { entryPrices, findCosts, isDocBooking, matchPageSegments, productExcerpt, segmentPage, stripLinkTargets } from "@prowl/shared";
import { MAX_PAGE_CANDIDATES, PAGE_NOT_FOUND, type MatchConditions } from "@prowl/shared";
import { FALLBACK_PROVIDER_ERROR, PageGone, ServiceFault, scrapeUrl } from "../services/scraper.js";
import { MAX_ABOUT_LENGTH, MAX_URL_LENGTH } from "../utils/url-validation.js";
import { hashContent } from "../utils/content-hash.js";

const MAX_KEYWORD_LENGTH = 200;
/** Per-entry text handed on for AI scoring — a listing card, not a page. */
const MAX_SNIPPET_LENGTH = 600;
/** Of an entry too long to send whole: how much of its start, and how much either side of its price. */
const SNIPPET_START = 300;
const SNIPPET_ROUND_PRICE = 120;
const MAX_STRING_ARRAY_ITEMS = 20;
/**
 * Longest text sent back for includeText. The caller is a Convex action with
 * 64 MiB shared by ten checks, and each holds the text several times over
 * while it passes it on. A longer page is fetched again by /api/extract.
 */
const MAX_HANDOFF_TEXT_LENGTH = 250_000;

/**
 * How long a routine check waits for the proxy. Scrapfly runs a fetch we drop
 * to its end and bills it, so waiting costs less than asking again: at 45s, 3%
 * were dropped. The scheduler gives a proxied check 135s, page reading included.
 */
const PROXY_WAIT_MS = 75_000;

const quickCheckSchema = z.object({
  url: z.string().url().max(MAX_URL_LENGTH),
  matchConditions: z.object({
    mustInclude: z.array(z.string().max(MAX_KEYWORD_LENGTH)).max(MAX_STRING_ARRAY_ITEMS).optional(),
    mustExclude: z.array(z.string().max(MAX_KEYWORD_LENGTH)).max(MAX_STRING_ARRAY_ITEMS).optional(),
    priceMin: z.number().min(0).max(1_000_000_000).optional(),
    priceMax: z.number().min(0).max(1_000_000_000).optional(),
  }),
  timeout: z.number().int().min(1000).max(60000).optional(),
  retryAttempt: z.number().int().min(0).max(10).optional(),
  useProxy: z.boolean().optional(),
  about: z.string().max(MAX_ABOUT_LENGTH).optional(),
  // Set for a single-product monitor that wants stock alerts. See productExcerpt.
  productTitle: z.string().max(500).optional(),
  // Set when the caller will hand the text straight to /api/extract, so the page is fetched once.
  includeText: z.boolean().optional(),
  // Asks for a picture, unless the page's text still has this hash.
  pictureUnless: z.string().max(64).optional(),
});

// Case-insensitive: an AbortSignal timeout says "aborted due to timeout"
export function isTimeoutError(message: string): boolean {
  return /timeout|timed out/i.test(message);
}

/**
 * The web app reads "Page took too long to load" as a slow page (isSlowLoadError).
 * Through the proxy a timeout is Scrapfly being slow, not a block, so that
 * wording misses isBlockedError, or it would count toward parking the monitor.
 */
export function slowLoadMessage(useProxy: boolean | undefined): string {
  return useProxy
    ? "Page took too long to load, even through the proxy."
    : "Page took too long to load. The site may be slow or blocking automated access.";
}

/**
 * For a check that failed on our side. Shown as is on a scan the user
 * started. The scheduler reads `fault`, not this.
 */
export const SERVICE_FAULT_MESSAGE = "The checker had a fault of its own. Try again in a few minutes.";

/** Everything a check reads from a page's text. Pure, so scripts/eval-reads.ts can score it offline. */
export function readPage(text: string, matchConditions: MatchConditions, productTitle?: string, maxCandidates = MAX_PAGE_CANDIDATES) {
  // Match per listing entry rather than against the whole page. The scan
  // this replaced asked only whether the keywords and a price in range
  // appeared somewhere, so two unrelated products could satisfy one
  // condition set between them.
  const candidates = matchPageSegments(text, matchConditions)
    .slice(0, maxCandidates)
    .map((segment) => {
      const price = segment.pricesInRange.length > 0 ? Math.min(...segment.pricesInRange) : null;
      return { title: segment.title || segment.url || "Item", url: segment.url, price, snippet: snippetOf(segment.text, price) };
    });
  return { candidates, entryPrices: entryPrices(text), product: productTitle ? productExcerpt(text, productTitle) : null };
}

/**
 * Enough of an entry for the AI to judge it without re-reading the page.
 * Without link addresses, which can fill it before the price and stock.
 */
function snippetOf(text: string, price: number | null): string {
  const flat = stripLinkTargets(text).replace(/[^\S\u00a0\u202f]+/g, " ").trim();
  const at = flat.length > MAX_SNIPPET_LENGTH ? findCosts(flat).find((cost) => cost.value === price)?.at : undefined;
  if (at === undefined || at + SNIPPET_ROUND_PRICE <= MAX_SNIPPET_LENGTH) return flat.slice(0, MAX_SNIPPET_LENGTH);
  const start = `${flat.slice(0, SNIPPET_START)} … `;
  return start + flat.slice(at - SNIPPET_ROUND_PRICE).slice(0, MAX_SNIPPET_LENGTH - start.length);
}

export const quickCheckRoutes = new Hono();

quickCheckRoutes.post("/", zValidator("json", quickCheckSchema), async (c) => {
  const { url, matchConditions, timeout, retryAttempt, useProxy, productTitle, includeText, about, pictureUnless } = c.req.valid("json");

  try {
    const scraped = await scrapeUrl(url, { about, pictureUnless, timeout, retryAttempt, useProxy, proxyTimeout: PROXY_WAIT_MS });

    const text = scraped.text;

    // Check for anti-bot blocking
    if (scraped.blocked) {
      return c.json({
        url,
        accessible: false,
        blocked: true,
        blockReason: scraped.blockReason,
        picture: scraped.picture,
        matches: [],
        totalTextLength: text.length,
        hasNewMatches: false,
        scrapedAt: scraped.scrapedAt,
      });
    }

    // Check if the page seems accessible (has meaningful content)
    const isAccessible = text.length > 200;

    if (!isAccessible) {
      return c.json({
        url,
        accessible: false,
        picture: scraped.picture,
        matches: [],
        totalTextLength: text.length,
        hasNewMatches: false,
        scrapedAt: scraped.scrapedAt,
      });
    }

    // A booking calendar is sent whole. Cut short, the next night along would read as new each day.
    const { candidates, entryPrices, product } = readPage(text, matchConditions, productTitle, isDocBooking(url) ? Infinity : undefined);

    return c.json({
      url,
      accessible: true,
      contentHash: hashContent(text),
      picture: scraped.picture,
      candidates,
      entryPrices,
      // The excerpt is all the AI reads, so nothing else on the page is worth a read.
      product: product && { ...product, hash: hashContent(product.excerpt) },
      // Listing entries on the page, not just the matching ones — this is the
      // "out of N items" a user reads in an alert.
      totalEntries: segmentPage(text).length,
      hasNewMatches: candidates.length > 0,
      totalTextLength: text.length,
      scrapedAt: scraped.scrapedAt,
      ...(includeText && text.length <= MAX_HANDOFF_TEXT_LENGTH ? { text } : {}),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[quick-check] Failed for ${url}:`, message);

    if (error instanceof ServiceFault) {
      return c.json({ error: "check_failed", message: SERVICE_FAULT_MESSAGE, fault: "service" }, 503);
    }

    const isTimeout = isTimeoutError(message);
    const isNavigation = message.includes("net::ERR_") || message.includes("Navigation failed");
    const isConcurrency = message.includes("concurrent");
    const isValidationError = message.includes("not allowed") || message.includes("URL")
      || message.toLowerCase().includes("could not resolve") || message.includes("hostname");

    let userMessage: string;
    let statusCode = 500;

    if (message.startsWith("Site is blocking automated access") || message.startsWith(FALLBACK_PROVIDER_ERROR)) {
      // Fallback outcomes carry their own reason. Checked first: the reason text
      // can contain words the branches below match on.
      userMessage = message;
      statusCode = message.startsWith(FALLBACK_PROVIDER_ERROR) ? 502 : 500;
    } else if (message.startsWith(PAGE_NOT_FOUND)) {
      userMessage = message;
      statusCode = 404;
    } else if (isValidationError) {
      userMessage = message;
      statusCode = 400;
    } else if (isTimeout) {
      userMessage = slowLoadMessage(useProxy);
      statusCode = 504;
    } else if (isNavigation) {
      userMessage = "Could not reach the page. The URL may be invalid or the site may be down.";
    } else if (isConcurrency) {
      userMessage = "Too many concurrent checks. Will retry automatically.";
      statusCode = 429;
    } else {
      userMessage = "Check failed — please try again later.";
    }

    const picture = error instanceof PageGone ? error.picture : undefined;
    return c.json({ error: "check_failed", message: userMessage, picture }, statusCode as 400 | 404 | 429 | 500 | 502 | 504);
  }
});
