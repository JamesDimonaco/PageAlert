import { itemIdentity } from "@prowl/shared";
import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, mutation, query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { badMatchReason } from "./schema";

const verdictValidator = v.union(v.literal("good"), v.literal("bad"));

/**
 * Record a verdict and act on it.
 *
 * "Wrong item" also blacklists the entry — the same list the dismiss button
 * writes to — so the person who said it never hears about it again. The other
 * reasons do not: a right item that sold out should alert when it is back.
 * "good" clears any blacklisting, which is what undo means here. A "bad" with
 * no reason is the first press, before we have asked, and hides nothing.
 */
async function record(
  ctx: MutationCtx,
  args: {
    monitor: Doc<"monitors">;
    itemKey: string;
    itemTitle: string;
    verdict: "good" | "bad";
    reason?: Infer<typeof badMatchReason>;
    matchScore?: number;
    source: "dashboard" | "telegram" | "email";
  }
) {
  const { monitor, itemKey, verdict } = args;

  const existing = await ctx.db
    .query("matchFeedback")
    .withIndex("by_monitor_item", (q) =>
      q.eq("monitorId", monitor._id).eq("itemKey", itemKey)
    )
    .unique();
  const reason = verdict === "bad" ? (args.reason ?? (existing?.verdict === "bad" ? existing.reason : undefined)) : undefined;

  const row = {
    userId: monitor.userId,
    monitorId: monitor._id,
    itemKey,
    itemTitle: args.itemTitle,
    verdict,
    reason,
    matchScore: args.matchScore,
    prompt: monitor.prompt,
    source: args.source,
    createdAt: Date.now(),
  };

  if (existing) {
    await ctx.db.patch(existing._id, row);
  } else {
    await ctx.db.insert("matchFeedback", row);
  }

  await ctx.scheduler.runAfter(0, internal.analytics.capture, {
    distinctId: monitor.userId,
    event: "match_rated",
    properties: { verdict, reason: reason ?? "", source: args.source, monitor_id: monitor._id },
  });

  if (verdict === "bad" && reason === undefined) return;
  const blacklist = monitor.blacklistedItems ?? [];
  const hide = reason === "wrong_item";
  // The dismiss button hides items too. Only a "good", or taking back a "wrong
  // item", may show one again.
  if (!hide && verdict === "bad" && existing?.reason !== "wrong_item") return;
  if (hide === blacklist.includes(itemKey)) return;
  await ctx.db.patch(monitor._id, {
    blacklistedItems: hide ? [...blacklist, itemKey] : blacklist.filter((k) => k !== itemKey),
    updatedAt: Date.now(),
  });
}

export const submit = mutation({
  args: {
    monitorId: v.id("monitors"),
    itemKey: v.string(),
    itemTitle: v.string(),
    verdict: verdictValidator,
    reason: v.optional(badMatchReason),
    matchScore: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Not authenticated");

    const monitor = await ctx.db.get(args.monitorId);
    if (!monitor || monitor.userId !== identity.subject) {
      throw new Error("Monitor not found");
    }

    await record(ctx, { ...args, monitor, source: "dashboard" });
  },
});

/**
 * Drop a verdict.
 *
 * Restoring an entry that a thumbs-down hid has to retract the verdict too,
 * or the thumbs data keeps an answer the user visibly took back — and that
 * data is what the score threshold gets calibrated against.
 */
export const clear = mutation({
  args: { monitorId: v.id("monitors"), itemKey: v.string() },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Not authenticated");

    const monitor = await ctx.db.get(args.monitorId);
    if (!monitor || monitor.userId !== identity.subject) return;

    const existing = await ctx.db
      .query("matchFeedback")
      .withIndex("by_monitor_item", (q) =>
        q.eq("monitorId", args.monitorId).eq("itemKey", args.itemKey)
      )
      .unique();
    if (existing) await ctx.db.delete(existing._id);
  },
});

export const forMonitor = query({
  args: { monitorId: v.id("monitors") },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return {};

    const monitor = await ctx.db.get(args.monitorId);
    if (!monitor || monitor.userId !== identity.subject) return {};

    const rows = await ctx.db
      .query("matchFeedback")
      .withIndex("by_monitorId", (q) => q.eq("monitorId", args.monitorId))
      .collect();

    return Object.fromEntries(rows.map((r) => [r.itemKey, { verdict: r.verdict, reason: r.reason }]));
  },
});

/**
 * Record a verdict pressed on a Telegram alert.
 *
 * The button only carries a result row and an index, so the entry is read
 * back from the alert that was actually sent. The chat is resolved to a user
 * independently and has to be the monitor's owner: a callback payload is
 * attacker-controlled, and the ids in it are guessable.
 */
export const submitFromTelegram = internalMutation({
  args: {
    chatId: v.string(),
    resultId: v.string(),
    index: v.number(),
    verdict: verdictValidator,
    reason: v.optional(badMatchReason),
  },
  handler: async (ctx, args): Promise<{ ok: boolean; title?: string }> => {
    // More than one account can alert the same chat.
    const settings = await ctx.db
      .query("notificationSettings")
      .withIndex("by_channel_target", (q) =>
        q.eq("channel", "telegram").eq("target", args.chatId)
      )
      .collect();

    // normalizeId, not a cast: a callback payload is attacker-controlled, and
    // db.get throws on a malformed id before the promise exists, so the throw
    // escapes any .catch and the button spins forever on the user's phone.
    const resultId = ctx.db.normalizeId("scrapeResults", args.resultId);
    if (!resultId) return { ok: false };
    const result = await ctx.db.get(resultId);
    if (!result) return { ok: false };

    const monitor = await ctx.db.get(result.monitorId);
    if (!monitor || !settings.some((s) => s.userId === monitor.userId)) return { ok: false };

    const item = (result.matches as Record<string, unknown>[])[args.index];
    if (!item) return { ok: false };

    const itemKey = itemIdentity(item);
    if (!itemKey.trim() || itemKey === "-") return { ok: false };

    await record(ctx, {
      monitor,
      itemKey,
      itemTitle: String(item.title ?? itemKey),
      verdict: args.verdict,
      reason: args.reason,
      matchScore: typeof item.matchScore === "number" ? item.matchScore : undefined,
      source: "telegram",
    });

    return { ok: true, title: String(item.title ?? itemKey) };
  },
});

/** The vote filed for one item, if any. */
const voteFor = (ctx: QueryCtx, monitorId: Id<"monitors">, itemKey: string) =>
  ctx.db
    .query("matchFeedback")
    .withIndex("by_monitor_item", (q) => q.eq("monitorId", monitorId).eq("itemKey", itemKey))
    .unique();

const byRateToken = (ctx: QueryCtx, token: string) =>
  ctx.db.query("sentAlerts").withIndex("by_rateToken", (q) => q.eq("rateToken", token)).unique();

/** What the vote page shows. No sign-in: only the owner's email holds this token. */
export const forAlert = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const alert = await byRateToken(ctx, token);
    const monitor = alert && (await ctx.db.get(alert.monitorId));
    if (!alert || !monitor) return null;
    const items = await Promise.all(
      alert.items.map(async ({ key, title }) => {
        const vote = await voteFor(ctx, monitor._id, key);
        return { title, verdict: vote?.verdict, reason: vote?.reason };
      })
    );
    return { monitorName: monitor.name, sentAt: alert.sentAt, items };
  },
});

export const submitForAlert = mutation({
  args: {
    token: v.string(),
    item: v.number(),
    verdict: verdictValidator,
    reason: v.optional(badMatchReason),
  },
  handler: async (ctx, { token, item, verdict, reason }) => {
    const alert = await byRateToken(ctx, token);
    const rated = alert?.items[item];
    const monitor = alert && (await ctx.db.get(alert.monitorId));
    if (!alert || !rated || !monitor) return;
    await record(ctx, {
      monitor,
      itemKey: rated.key,
      itemTitle: rated.title,
      verdict,
      reason,
      matchScore: rated.matchScore,
      source: "email",
    });
    // Someone who answers is still here, so the inactivity pause must see it.
    await ctx.db.patch(alert._id, { clickedAt: Date.now(), clickedItem: item });
  },
});

/** Opened alerts looked through for one still to ask about. */
const ASK_LOOKBACK = 10;

/**
 * The match the user last opened from an alert and has not rated. The card
 * decides if it was recent enough: a query's answer is cached, so it can't
 * depend on the clock.
 */
export const toAsk = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;
    const opened = await ctx.db
      .query("sentAlerts")
      .withIndex("by_userId_clickedAt", (q) => q.eq("userId", identity.subject).gt("clickedAt", 0))
      .order("desc")
      .take(ASK_LOOKBACK);
    for (const alert of opened) {
      const item = alert.items[alert.clickedItem ?? (alert.items.length === 1 ? 0 : -1)];
      if (alert.type !== "match" || alert.askDismissed || !item) continue;
      const monitor = await ctx.db.get(alert.monitorId);
      if (!monitor || (await voteFor(ctx, monitor._id, item.key))) continue;
      return {
        alertId: alert._id,
        monitorId: monitor._id,
        monitorName: monitor.name,
        itemKey: item.key,
        itemTitle: item.title,
        matchScore: item.matchScore,
        clickedAt: alert.clickedAt!,
      };
    }
    return null;
  },
});

export const dismissAsk = mutation({
  args: { alertId: v.id("sentAlerts") },
  handler: async (ctx, { alertId }) => {
    const identity = await ctx.auth.getUserIdentity();
    const alert = await ctx.db.get(alertId);
    if (!identity || alert?.userId !== identity.subject) throw new Error("Alert not found");
    await ctx.db.patch(alertId, { askDismissed: true });
  },
});
