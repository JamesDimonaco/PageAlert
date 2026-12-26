/**
 * The public price history: shop pages PageAlert reads for itself, on its own
 * schedule. No user's monitor feeds it. See price-watch.ts in shared.
 */
import { readCards, WATCHED_PAGES } from "@prowl/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation } from "./_generated/server";
import { priceCardValidator } from "./schema";

/** Gap between reads, so one shop is not asked for every page at once. */
const READ_GAP_MS = 20_000;
/** Once a day. Under 24 hours, or a read quicker than yesterday's would miss its turn. */
const ALERT_GAP_MS = 23 * 60 * 60_000;

export const startRound = internalMutation({
  args: {},
  handler: async (ctx) => {
    for (const [i, page] of WATCHED_PAGES.entries()) {
      await ctx.scheduler.runAfter(i * READ_GAP_MS, internal.priceWatch.readPage, { pageId: page.id });
    }
  },
});

/** Read one page. A failed read waits for the next round, and James hears once a day. */
export const readPage = internalAction({
  args: { pageId: v.string() },
  handler: async (ctx, { pageId }) => {
    const page = WATCHED_PAGES.find((p) => p.id === pageId);
    if (!page) return;
    try {
      const res = await fetch(`${process.env.SCRAPER_URL}/api/quick-check`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-api-key": process.env.SCRAPER_API_KEY ?? "" },
        body: JSON.stringify({ url: page.url, matchConditions: { mustInclude: [page.keyword] } }),
        signal: AbortSignal.timeout(90_000),
      });
      if (!res.ok) throw new Error(`scraper answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const result = await res.json();
      if (!result.accessible) throw new Error(result.blockReason ?? "the page came back empty");
      const cards = readCards(page, result.candidates);
      // A wall or a new layout, not a shop with nothing to sell.
      if (!cards.some((c) => c.price !== undefined || c.buyable === false)) throw new Error("no prices or stock on the page");
      await ctx.runMutation(internal.priceWatch.record, {
        pageId,
        currency: page.currency,
        readAt: Date.parse(result.scrapedAt),
        cards,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[price-watch] ${pageId}: ${message}`);
      const send = await ctx.runMutation(internal.admin.claimAlertSlot, { key: `admin:price-watch:${pageId}`, minIntervalMs: ALERT_GAP_MS });
      if (send) {
        await ctx.runAction(internal.admin.notify, { text: `PageAlert: price history has a gap. ${pageId} could not be read: ${message}` });
      }
    }
  },
});

export const record = internalMutation({
  args: {
    pageId: v.string(),
    currency: v.string(),
    readAt: v.number(),
    cards: v.array(priceCardValidator),
  },
  handler: async (ctx, args) => {
    await ctx.db.insert("priceSnapshots", args);
  },
});
