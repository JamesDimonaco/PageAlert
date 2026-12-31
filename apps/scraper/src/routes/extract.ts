import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { PAGE_NOT_FOUND, type PagePicture } from "@prowl/shared";
import { FALLBACK_PROVIDER_ERROR, PageGone, ServiceFault, scrapeUrl } from "../services/scraper.js";
import { SERVICE_FAULT_MESSAGE } from "./quick-check.js";
import { extractWithAI, scoreCandidates } from "../services/extractor.js";
import { judgeMatches } from "../services/judge-matches.js";
import { MAX_ABOUT_LENGTH, MAX_URL_LENGTH } from "../utils/url-validation.js";
import { hashContent } from "../utils/content-hash.js";

const extractSchema = z.object({
  url: z.string().url().max(MAX_URL_LENGTH),
  prompt: z.string().min(1).max(2000),
  name: z.string().max(200).optional(),
  // For the fetch only. A scheduled read sends no name, and `name` would change what the AI is told.
  about: z.string().max(MAX_ABOUT_LENGTH).optional(),
  // Attributes the AI call in PostHog to this user instead of a throwaway person
  // Analytics attribution only, so a bad value is dropped rather than failing the scan.
  userId: z.string().max(200).optional().catch(undefined),
  timeout: z.number().int().min(1000).max(60000).optional(),
  retryAttempt: z.number().int().min(0).max(10).optional(),
  skipBlockCheck: z.boolean().optional(),
  useProxy: z.boolean().optional(),
  // Text the caller already scraped, so the page is not fetched again: from
  // /scrape in the split scan flow (PROWL-039), or from /quick-check with
  // includeText on the scheduler's drift refresh.
  scrapedText: z.string().max(5 * 1024 * 1024).optional(),
  // Asks for a picture, unless the page's text still has this hash.
  pictureUnless: z.string().max(64).optional(),
});

export const extractRoutes = new Hono();

extractRoutes.post("/", zValidator("json", extractSchema), async (c) => {
  const { url, prompt, name, about = `${name ?? ""} ${prompt}`.trim(), timeout, retryAttempt, skipBlockCheck, useProxy, scrapedText, userId, pictureUnless } = c.req.valid("json");

  let picture: PagePicture | undefined;
  let blocked: boolean | undefined;
  try {
    let text: string;
    let scrapedAt: string;

    if (scrapedText) {
      // Pre-scraped text provided — skip Playwright entirely.
      text = scrapedText;
      scrapedAt = new Date().toISOString();
    } else {
      const scraped = await scrapeUrl(url, { about, pictureUnless, timeout, retryAttempt, useProxy });

      // Don't waste AI credits on anti-bot challenge pages — unless caller
      // explicitly skips (e.g., forced retry where we want the AI to try anyway).
      // A dropped connection has no page at all, so there is nothing to try.
      if (scraped.blocked && (!skipBlockCheck || !scraped.text)) {
        const safeUrl = (() => { try { return new URL(url).hostname; } catch { return "[invalid]"; } })();
        console.warn(`[extract] Blocked by anti-bot for ${safeUrl}: ${scraped.blockReason}`);
        return c.json({
          error: "blocked",
          message: `Site is blocking automated access: ${scraped.blockReason ?? "anti-bot protection detected"}`,
          picture: scraped.picture,
        }, 403);
      }

      text = scraped.text;
      scrapedAt = scraped.scrapedAt;
      picture = scraped.picture;
      blocked = scraped.blocked;
    }

    const read = await extractWithAI(text, prompt, url, name, userId);
    const { schema, matches } = await judgeMatches(read.schema, read.matches, (candidates, readStock) =>
      scoreCandidates(candidates, prompt, name, userId, readStock)
    );

    return c.json({
      url,
      schema,
      matches,
      totalItems: schema.items.length,
      // hashContent takes the local rather than scraped.text: the pre-scraped
      // path never calls scrapeUrl, and the fingerprint has to cover both or
      // the scheduler's unchanged short-circuit silently stops working.
      contentHash: hashContent(text),
      picture,
      blocked,
      scrapedAt,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const safeUrl = (() => { try { return new URL(url).hostname; } catch { return "[invalid]"; } })();
    console.error(`[extract] Failed for ${safeUrl}:`, message);

    if (error instanceof ServiceFault) {
      return c.json({ error: "extract_failed", message: SERVICE_FAULT_MESSAGE, fault: "service" }, 503);
    }

    // Categorise the error for the client without leaking internals
    let clientMessage = "Extraction failed";
    let statusCode = 500;

    if (message.startsWith("Site is blocking automated access")) {
      // Same shape and status as the detected-block response above
      clientMessage = message;
      statusCode = 403;
    } else if (message.startsWith(FALLBACK_PROVIDER_ERROR)) {
      // Checked before the billing branch: Scrapfly's reason can say "credits"
      clientMessage = message;
      statusCode = 502;
    } else if (message.startsWith(PAGE_NOT_FOUND)) {
      clientMessage = message;
      statusCode = 404;
    } else if (message.includes("URL") || message.includes("hostname") || message.includes("not allowed")) {
      clientMessage = message; // URL validation errors are safe to return
      statusCode = 400;
    } else if (message.includes("Could not resolve authentication") || message.includes("api_key")) {
      clientMessage = "AI service authentication error - check ANTHROPIC_API_KEY";
      console.error("[extract] Anthropic API key issue - is ANTHROPIC_API_KEY set correctly?");
    } else if (message.includes("credit") || message.includes("billing") || message.includes("insufficient")) {
      clientMessage = "AI service billing error - check Anthropic account credits";
    } else if (message.includes("rate_limit") || message.includes("429")) {
      clientMessage = "AI service rate limited - try again shortly";
      statusCode = 429;
    } else if (message.includes("timeout") || message.includes("Timeout")) {
      clientMessage = "Page took too long to load";
      statusCode = 504;
    } else if (message.includes("Too many concurrent")) {
      clientMessage = message;
      statusCode = 429;
    } else if (message.includes("JSON") || message.includes("parse")) {
      clientMessage = "AI returned invalid response - try a different prompt";
    } else if (typeof (error as { status?: unknown }).status === "number") {
      // Anthropic APIError from whichever SDK copy threw it. The PostHog
      // wrapper ships its own @anthropic-ai/sdk, so an instanceof check against
      // ours never matches in prod. A retired-model 404 used to land in the
      // generic "Extraction failed" bucket and hid a total outage for weeks —
      // always name the status so the next one is obvious from a log.
      clientMessage = `AI service error ${(error as { status: number }).status}: ${message}`;
    }

    // The web app shows it as what was there instead, so never one of a page that read well
    const failure = error instanceof PageGone ? error.picture : blocked ? picture : undefined;
    return c.json({ error: "extract_failed", message: clientMessage, picture: failure }, statusCode as 400 | 403 | 404 | 429 | 500 | 502 | 504);
  }
});
