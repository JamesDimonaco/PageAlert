/**
 * The public price history: shop pages PageAlert reads for itself, on its own
 * schedule. No user's monitor feeds it. See price-watch.ts in shared.
 */
import { readCards, WATCHED_PAGES } from "@prowl/shared";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation } from "./_generated/server";
import { claimSlot } from "./admin";
import { priceCardValidator } from "./schema";

/** Gap between reads, so one shop is not asked for every page at once. */
const READ_GAP_MS = 20_000;
/** Once a day. Under 24 hours, or a round that starts a little early would miss its turn. */
const ALERT_GAP_MS = 23 * 60 * 60_000;
/** Long enough for a scraper deploy to finish. */
const RETRY_MS = 10 * 60_000;
const READ_TIMEOUT_MS = 90_000;
/** By then the last page has had both its tries. */
const REPORT_MS = WATCHED_PAGES.length * READ_GAP_MS + RETRY_MS + 2 * READ_TIMEOUT_MS;

/** What this file uses of a quick check's answer. */
interface QuickCheck {
  accessible: boolean;
  blockReason?: string;
  scrapedAt: string;
  candidates: Parameters<typeof readCards>[1];
}

export const startRound = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (!process.env.SCRAPER_URL) return;
    for (const [i, page] of WATCHED_PAGES.entries()) {
      await ctx.scheduler.runAfter(i * READ_GAP_MS, internal.priceWatch.readPage, { pageId: page.id });
    }
    await ctx.scheduler.runAfter(REPORT_MS, internal.priceWatch.reportGaps, { since: Date.now() });
  },
});

/** Tell James which pages the round could not read, each at most once a day. One message, as an outage fails them all. */
export const reportGaps = internalMutation({
  args: { since: v.number() },
  handler: async (ctx, { since }) => {
    const missed: string[] = [];
    for (const { id } of WATCHED_PAGES) {
      const latest = await ctx.db
        .query("priceSnapshots")
        .withIndex("by_pageId_readAt", (q) => q.eq("pageId", id))
        .order("desc")
        .first();
      const stored = latest !== null && latest._creationTime >= since;
      if (!stored && (await claimSlot(ctx, `admin:price-watch:${id}`, ALERT_GAP_MS))) missed.push(id);
    }
    if (missed.length === 0) return;
    await ctx.scheduler.runAfter(0, internal.admin.notify, {
      text: `PageAlert: price history has a gap. Could not read ${missed.join(", ")}. The Convex logs say why: search for [price-watch].`,
    });
  },
});

/** Read one page. A failed read is tried once more, then waits for the next round. */
export const readPage = internalAction({
  args: { pageId: v.string(), isRetry: v.optional(v.boolean()) },
  handler: async (ctx, { pageId, isRetry }) => {
    const page = WATCHED_PAGES.find((p) => p.id === pageId);
    if (!page) return;
    try {
      const res = await fetch(`${process.env.SCRAPER_URL}/api/quick-check`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-api-key": process.env.SCRAPER_API_KEY ?? "" },
        body: JSON.stringify({ url: page.url, matchConditions: { mustInclude: [page.keyword] } }),
        signal: AbortSignal.timeout(READ_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`scraper answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const result: QuickCheck = await res.json();
      if (!result.accessible) throw new Error(result.blockReason ?? "the page came back empty");
      const cards = readCards(page, result.candidates);
      // With no price anywhere, only a page where every card is sold out is believable. Else it is a wall or a new layout.
      const soldOut = cards.length > 0 && cards.every((c) => c.buyable === false);
      if (!soldOut && !cards.some((c) => c.price !== undefined)) throw new Error("no prices or stock on the page");
      await ctx.runMutation(internal.priceWatch.record, {
        pageId,
        currency: page.currency,
        readAt: Date.parse(result.scrapedAt),
        cards,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[price-watch] ${pageId}: ${message}`);
      if (!isRetry) await ctx.scheduler.runAfter(RETRY_MS, internal.priceWatch.readPage, { pageId, isRetry: true });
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
