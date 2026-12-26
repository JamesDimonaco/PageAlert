import { v } from "convex/values";
import { DAY_MS } from "@prowl/shared";
import { APIError } from "better-auth/api";
import { constantTimeEqual } from "better-auth/crypto";
import { internalMutation, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { SITE_KEY_HEADER, VISITOR_HEADER } from "./shared";

/**
 * Login limits. Better Auth counts in memory, and Convex keeps no memory
 * between calls, so the counts live in the `rateLimits` table.
 */

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

type Limit = { max: number; windowMs: number };

const EMAILS_PER_INBOX: Limit = { max: 3, windowMs: HOUR_MS };

// Sign-in's perEmail is high on purpose: reaching it locks the owner out too, so
// one or two visitors (40 tries an hour each) must not be able to.
const AUTH_LIMITS: Record<string, { perVisitor: Limit; perEmail?: Limit }> = {
  "/sign-in/email": { perVisitor: { max: 10, windowMs: 15 * MINUTE_MS }, perEmail: { max: 100, windowMs: HOUR_MS } },
  // An office or a mobile network can share one address, and refused tries count too.
  "/sign-up/email": { perVisitor: { max: 10, windowMs: HOUR_MS }, perEmail: EMAILS_PER_INBOX },
  "/request-password-reset": { perVisitor: { max: 5, windowMs: HOUR_MS }, perEmail: EMAILS_PER_INBOX },
  "/reset-password": { perVisitor: { max: 10, windowMs: HOUR_MS } },
  "/send-verification-email": { perVisitor: { max: 5, windowMs: HOUR_MS }, perEmail: EMAILS_PER_INBOX },
};

/** The one visitor that every caller without our site's key counts as. */
const DIRECT = "direct";

/**
 * Who is asking. Convex's own address is public, so anyone can call it with
 * any header they like. The visitor's address is believed only beside the key
 * our site sends. Every other caller shares one count.
 */
function visitorOf(headers: Headers | undefined): string {
  const key = process.env.SCRAPER_API_KEY;
  if (key && constantTimeEqual(headers?.get(SITE_KEY_HEADER) ?? "", key)) {
    return headers?.get(VISITOR_HEADER) ?? "unknown";
  }
  console.warn("[auth] a sign-in request did not come through our site, so it shares one limit");
  return DIRECT;
}

/** Counts this auth request, and refuses it once its visitor or its email address has had enough. */
export async function limitAuthRequest(
  ctx: Pick<ActionCtx, "runMutation" | "scheduler">,
  request: { path: string; headers?: Headers; body?: unknown }
): Promise<void> {
  const limits = AUTH_LIMITS[request.path];
  if (!limits) return;
  const counts = [{ key: `${request.path}|${visitorOf(request.headers)}`, ...limits.perVisitor }];
  const email = (request.body as { email?: unknown } | undefined)?.email;
  if (limits.perEmail && typeof email === "string") {
    counts.push({ key: `${request.path}|${email.toLowerCase()}`, ...limits.perEmail });
  }
  for (const count of counts) {
    const waitMs = await ctx.runMutation(internal.rateLimits.take, count);
    if (waitMs === null) continue;
    if (
      count.key === `${request.path}|${DIRECT}` &&
      (await ctx.runMutation(internal.admin.claimAlertSlot, { key: "admin:direct-sign-ins", minIntervalMs: DAY_MS }))
    ) {
      await ctx.scheduler.runAfter(0, internal.admin.notify, {
        text: "PageAlert: sign-in requests that did not come through our site hit their limit. If people cannot sign in, SCRAPER_API_KEY differs between Vercel and Convex. If they can, someone is guessing and was stopped.",
      });
    }
    const minutes = Math.ceil(waitMs / MINUTE_MS);
    throw new APIError("TOO_MANY_REQUESTS", {
      code: "TOO_MANY_TRIES",
      message: `Too many tries. Wait ${minutes} minute${minutes === 1 ? "" : "s"} and try again.`,
    });
  }
}

/** Takes one try from `key`'s allowance. Null if there was one, or how long until there is. */
export const take = internalMutation({
  args: { key: v.string(), max: v.number(), windowMs: v.number() },
  handler: async (ctx, { key, max, windowMs }): Promise<number | null> => {
    const now = Date.now();
    const row = await ctx.db
      .query("rateLimits")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    if (!row) {
      await ctx.db.insert("rateLimits", { key, count: 1, endsAt: now + windowMs });
      return null;
    }
    if (row.endsAt <= now) {
      await ctx.db.patch(row._id, { count: 1, endsAt: now + windowMs });
      return null;
    }
    if (row.count >= max) return row.endsAt - now;
    await ctx.db.patch(row._id, { count: row.count + 1 });
    return null;
  },
});

const SWEEP_BATCH = 1000;

/** Deletes finished counts. Their keys hold IP and email addresses. */
export const sweep = internalMutation({
  args: {},
  handler: async (ctx) => {
    const finished = await ctx.db
      .query("rateLimits")
      .withIndex("by_endsAt", (q) => q.lte("endsAt", Date.now()))
      .take(SWEEP_BATCH);
    for (const row of finished) await ctx.db.delete(row._id);
    if (finished.length === SWEEP_BATCH) await ctx.scheduler.runAfter(0, internal.rateLimits.sweep, {});
  },
});
