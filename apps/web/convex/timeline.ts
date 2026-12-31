import { v, type Infer } from "convex/values";
import { applyMatchConditions, currentItems, type ExtractedItem, type MatchConditions, type PriceChange } from "@prowl/shared";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, query, type MutationCtx } from "./_generated/server";
import { windowFor } from "./logs";
import { alertType, type eventKind } from "./schema";
import { filterBlacklisted, matchKey, webUrl } from "./shared";

/** Items or prices one event keeps. `total` holds the full count. */
const MAX_EVENT_ITEMS = 20;
/** Events one read of the page takes. */
const MAX_EVENTS = 200;
/** Events looked back through for the last one of a kind. */
const EVENT_LOOKBACK = 20;
/** An alert goes out as its event is recorded. Anything older is an earlier one. */
const TOLD_WINDOW_MS = 10 * 60 * 1000;

/** The matches the monitor page shows. */
export function shownMatches(monitor: Doc<"monitors">): ExtractedItem[] {
  const conditions = (monitor.schema as { matchConditions?: MatchConditions } | undefined)?.matchConditions ?? {};
  return filterBlacklisted(applyMatchConditions(currentItems(monitor), conditions), monitor.blacklistedItems ?? []);
}

/** The matches that were not already showing before a scan or a first full read. */
export function notShownBefore(monitor: Doc<"monitors">, matches: Record<string, unknown>[]): Record<string, unknown>[] {
  const before = new Set(shownMatches(monitor).map(matchKey));
  return matches.filter((match) => !before.has(matchKey(match)));
}

type NewEvent = {
  kind: Infer<typeof eventKind>;
  items?: Record<string, unknown>[];
  prices?: PriceChange[];
  note?: string;
  at?: number;
  /** Checks made by then, this one included. */
  checkCount?: number;
};

/** Add one event to a monitor's timeline. A list with nothing in it is no event. */
export async function addEvent(ctx: MutationCtx, monitorId: Id<"monitors">, event: NewEvent): Promise<void> {
  const list = event.items ?? event.prices;
  if (list?.length === 0) return;
  await ctx.db.insert("monitorEvents", {
    monitorId,
    at: event.at ?? Date.now(),
    kind: event.kind,
    ...(event.checkCount !== undefined ? { checkCount: event.checkCount } : {}),
    ...(event.note ? { note: event.note } : {}),
    ...(event.prices ? { prices: event.prices.slice(0, MAX_EVENT_ITEMS) } : {}),
    ...(event.items
      ? {
          items: event.items.slice(0, MAX_EVENT_ITEMS).map((item) => {
            const url = webUrl(item.url);
            return {
              key: matchKey(item),
              title: String(item.title ?? item.name ?? "Item"),
              ...(url ? { url } : {}),
              ...(typeof item.price === "number" ? { price: item.price } : {}),
              ...(typeof item.currency === "string" ? { currency: item.currency } : {}),
            };
          }),
        }
      : {}),
    ...(list && list.length > MAX_EVENT_ITEMS ? { total: list.length } : {}),
  });
}

/**
 * Record that a page stopped being readable, or started again. Every failed
 * check calls this, so it writes only when it is news.
 */
export async function addOutage(
  ctx: MutationCtx,
  monitor: Pick<Doc<"monitors">, "_id" | "checkCount">,
  kind: "failed" | "stopped" | "recovered",
  note?: string
): Promise<void> {
  const recent = await ctx.db
    .query("monitorEvents")
    .withIndex("by_monitorId", (q) => q.eq("monitorId", monitor._id))
    .order("desc")
    .take(EVENT_LOOKBACK);
  const last = recent.find((e) => e.kind === "failed" || e.kind === "stopped" || e.kind === "recovered")?.kind ?? "recovered";
  if (last === kind) return;
  await addEvent(ctx, monitor._id, { kind, note, checkCount: (monitor.checkCount ?? 0) + (kind === "recovered" ? 1 : 0) });
}

/** The channels that took an alert, noted on the event it was about. */
export const noteTold = internalMutation({
  args: { monitorId: v.id("monitors"), type: alertType, channels: v.array(v.string()) },
  handler: async (ctx, { monitorId, type, channels }) => {
    const kind = { match: "found", stock: "in_stock", price: "price" }[type];
    const recent = await ctx.db
      .query("monitorEvents")
      .withIndex("by_monitorId", (q) => q.eq("monitorId", monitorId).gt("at", Date.now() - TOLD_WINDOW_MS))
      .order("desc")
      .take(EVENT_LOOKBACK);
    const event = recent.find((e) => e.kind === kind);
    if (event) await ctx.db.patch(event._id, { told: channels });
  },
});

/** What has happened on a monitor, newest first, as far back as the owner's plan goes. */
export const forMonitor = query({
  args: { monitorId: v.id("monitors") },
  handler: async (ctx, { monitorId }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;
    const monitor = await ctx.db.get(monitorId);
    if (!monitor || monitor.userId !== identity.subject) return null;
    const { windowDays, cutoff } = await windowFor(ctx, identity.subject, Date.now());
    const events = await ctx.db
      .query("monitorEvents")
      .withIndex("by_monitorId", (q) => q.eq("monitorId", monitorId).gte("at", cutoff))
      .order("desc")
      .take(MAX_EVENTS);
    return { events, windowDays };
  },
});
