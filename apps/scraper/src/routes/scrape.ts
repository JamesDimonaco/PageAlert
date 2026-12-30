import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { scrapeUrl } from "../services/scraper.js";
import { MAX_ABOUT_LENGTH, MAX_URL_LENGTH } from "../utils/url-validation.js";
import { PAGE_NOT_FOUND } from "@prowl/shared";
import { isTimeoutError, slowLoadMessage } from "./quick-check.js";

const scrapeSchema = z.object({
  url: z.string().url().max(MAX_URL_LENGTH),
  about: z.string().max(MAX_ABOUT_LENGTH).optional(),
  timeout: z.number().int().min(1000).max(60000).optional(),
  waitFor: z.string().max(200).optional(),
  useProxy: z.boolean().optional(),
});

export const scrapeRoutes = new Hono();

scrapeRoutes.post("/", zValidator("json", scrapeSchema), async (c) => {
  const { url, about, timeout, waitFor, useProxy } = c.req.valid("json");

  try {
    const result = await scrapeUrl(url, { about, timeout, waitFor, useProxy });
    return c.json(result);
  } catch (error) {
    // Only expose safe error messages; do not leak internal details
    const safeMessages = [
      "URL exceeds maximum length",
      "Invalid URL format",
      "Only http and https URLs are allowed",
      "URL must contain a valid hostname",
      "This hostname is not allowed",
      "URLs pointing to private/internal IP addresses are not allowed",
      "URL resolves to a private/internal IP address",
      "Could not resolve hostname",
      "Too many concurrent scraping requests",
      "Page content exceeds maximum allowed size",
    ];
    const message = error instanceof Error ? error.message : "";
    // The first scan saves this as the monitor's error, and the scheduler
    // parks a gone page by its PAGE_NOT_FOUND prefix.
    if (message.startsWith(PAGE_NOT_FOUND)) {
      return c.json({ error: "scrape_failed", message, statusCode: 404 }, 404);
    }
    if (isTimeoutError(message)) {
      return c.json({ error: "scrape_failed", message: slowLoadMessage(useProxy), statusCode: 504 }, 504);
    }
    const isSafe = safeMessages.some((m) => message.startsWith(m));
    return c.json(
      { error: "scrape_failed", message: isSafe ? message : "Scrape failed", statusCode: 500 },
      500
    );
  }
});
