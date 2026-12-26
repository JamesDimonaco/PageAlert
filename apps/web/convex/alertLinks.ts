import { v } from "convex/values";
import { internalMutation, mutation, query, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { APP_URL } from "./emails";
import { alertItem, alertType } from "./schema";
import { webUrl } from "./shared";

/**
 * Links in alerts, which open the shop through /go so we know the alert was
 * used. The address is stored when the alert is sent and looked up by token,
 * never read from the link, so nobody can use us to redirect elsewhere.
 */

const linkChannel = v.union(v.literal("email"), v.literal("telegram"), v.literal("discord"));
export type LinkChannel = typeof linkChannel.type;

/**
 * Mail scanners open every link as an email lands, some seconds after we send
 * it. A person this quick still reaches the shop; only the click is lost.
 */
const EMAIL_SCAN_MS = 60_000;

export function alertLink(token: string, via: LinkChannel, item?: number): string {
  return `${APP_URL}/go/${token}?via=${via}${item === undefined ? "" : `&item=${item}`}`;
}

/** The token is in the fragment, which browsers never send: see resumeUrl in emails.ts. */
export function rateLink(rateToken: string, verdict: "good" | "bad"): string {
  return `${APP_URL}/rate#${rateToken}.${verdict}`;
}

const byToken = (ctx: QueryCtx, token: string) =>
  ctx.db.query("sentAlerts").withIndex("by_token", (q) => q.eq("token", token)).unique();

/** When this user last opened the shop from an alert. */
export async function lastClickAt(ctx: QueryCtx, userId: string): Promise<number | null> {
  const newest = await ctx.db
    .query("sentAlerts")
    .withIndex("by_userId_clickedAt", (q) => q.eq("userId", userId))
    .order("desc")
    .first();
  return newest?.clickedAt ?? null;
}

export const store = internalMutation({
  args: { token: v.string(), rateToken: v.string(), monitorId: v.id("monitors"), type: alertType, items: v.array(alertItem) },
  handler: async (ctx, args) => {
    const monitor = await ctx.db.get(args.monitorId);
    if (!monitor) throw new Error("Monitor deleted");
    await ctx.db.insert("sentAlerts", { ...args, userId: monitor.userId, url: monitor.url, sentAt: Date.now() });
  },
});

/** Where a link goes: the item's own page, or the page the monitor watches. */
export const destination = query({
  args: { token: v.string(), item: v.optional(v.number()) },
  handler: async (ctx, { token, item }) => {
    const alert = await byToken(ctx, token);
    if (!alert) return null;
    return (item === undefined ? undefined : alert.items[item]?.url) ?? webUrl(alert.url) ?? null;
  },
});

/** No sign-in: whoever holds the token was sent the alert. */
export const recordClick = mutation({
  args: { token: v.string(), item: v.optional(v.number()), via: linkChannel },
  handler: async (ctx, { token, item, via }) => {
    const alert = await byToken(ctx, token);
    if (!alert) return;
    const now = Date.now();
    if (via === "email" && now - alert.sentAt < EMAIL_SCAN_MS) return;

    await ctx.db.patch(alert._id, {
      clickedAt: now,
      clickedItem: item !== undefined && alert.items[item] ? item : undefined,
      clickCounted: true,
    });
    if (alert.clickCounted) return;
    await ctx.scheduler.runAfter(0, internal.analytics.capture, {
      distinctId: alert.userId,
      event: "alert_clicked",
      properties: { type: alert.type, channel: via, monitor_id: alert.monitorId },
    });
  },
});
