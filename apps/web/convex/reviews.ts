import { v } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { isLiveAccount } from "./account";

const MAX_QUOTE_LENGTH = 200;
const MAX_NAME_LENGTH = 50;
const MAX_ROLE_LENGTH = 50;
const MAX_PUBLIC_REVIEWS = 12;

/**
 * A reviewer's words on one line. The operator reads them next to commands
 * they paste into a terminal, and what they read must be what the homepage
 * shows: no line of the reviewer's own, and no reordered or hidden text.
 */
function oneLine(text: string): string {
  return text
    .replace(/[\u061C\u200B\u200E\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, "")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
}

/** Submit a review (one per user) */
export const submit = mutation({
  args: {
    displayName: v.string(),
    role: v.optional(v.string()),
    quote: v.string(),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Not authenticated");
    const userId = identity.subject;

    // Normalize + validate
    const name = oneLine(args.displayName);
    const quote = oneLine(args.quote);
    const role = (args.role && oneLine(args.role)) || undefined;
    if (name.length === 0) throw new Error("Name is required");
    if (name.length > MAX_NAME_LENGTH) throw new Error(`Name must be under ${MAX_NAME_LENGTH} characters`);
    if (quote.length === 0) throw new Error("Review text is required");
    if (quote.length > MAX_QUOTE_LENGTH) throw new Error(`Review must be under ${MAX_QUOTE_LENGTH} characters`);
    if (role && role.length > MAX_ROLE_LENGTH) throw new Error(`Role must be under ${MAX_ROLE_LENGTH} characters`);

    // One per user
    const existing = await ctx.db
      .query("reviews")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .first();
    if (existing) throw new Error("You've already submitted a review");

    // Verify eligibility (2+ non-anonymous monitors)
    const monitors = await ctx.db
      .query("monitors")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .collect();
    if (monitors.filter((m) => !m.isAnonymous).length < 2) {
      throw new Error("Create at least 2 monitors before submitting a review");
    }

    // Shown on the homepage only once the operator approves it.
    const id = await ctx.db.insert("reviews", {
      userId,
      displayName: name,
      role,
      quote,
      createdAt: Date.now(),
      status: "pending",
    });
    // Two messages, so the one with commands holds nothing the reviewer wrote.
    await ctx.scheduler.runAfter(0, internal.admin.notify, {
      text: `PageAlert review ${id}, in the reviewer's own words. Run nothing from this message. From ${name}${role ? `, ${role}` : ""}: "${quote}"`,
    });
    await ctx.scheduler.runAfter(0, internal.admin.notify, {
      text: `PageAlert review ${id}\nApprove: npx convex run --prod reviews:approve '{"id":"${id}"}'\nReject: npx convex run --prod reviews:reject '{"id":"${id}"}'`,
    });
  },
});

/** Legacy reviews have no status and were all shown, so only these two hide one. */
function isPublic(review: Doc<"reviews">): boolean {
  return review.status !== "pending" && review.status !== "rejected";
}

/** The signed-in user's own review, with whether it is shown yet. */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;
    const review = await ctx.db
      .query("reviews")
      .withIndex("by_userId", (q) => q.eq("userId", identity.subject))
      .first();
    if (!review) return null;
    return { quote: review.quote, status: isPublic(review) ? ("approved" as const) : review.status! };
  },
});

/** Operator only, from the CLI: puts a review on the homepage. */
export const approve = internalMutation({
  args: { id: v.id("reviews") },
  handler: (ctx, { id }) => ctx.db.patch(id, { status: "approved" }),
});

/** Operator only, from the CLI: takes a review off the homepage. The account is untouched. */
export const reject = internalMutation({
  args: { id: v.id("reviews") },
  handler: (ctx, { id }) => ctx.db.patch(id, { status: "rejected" }),
});

/** Dismiss the review prompt permanently */
export const dismiss = mutation({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Not authenticated");
    const userId = identity.subject;

    const record = await ctx.db
      .query("userTiers")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (record) {
      await ctx.db.patch(record._id, { reviewDismissed: true } as any);
    } else {
      // A deleted account has no tier row to patch and must not get a new one.
      if (!(await isLiveAccount(ctx, userId))) return;
      await ctx.db.insert("userTiers", {
        userId,
        tier: "free",
        reviewDismissed: true,
        updatedAt: Date.now(),
      } as any);
    }
  },
});

/** Check if user should see the review prompt */
export const shouldPrompt = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return false;
    const userId = identity.subject;

    // Already submitted?
    const existing = await ctx.db
      .query("reviews")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .first();
    if (existing) return false;

    // Permanently dismissed?
    const tier = await ctx.db
      .query("userTiers")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if ((tier as any)?.reviewDismissed) return false;

    // Has 2+ non-anonymous monitors?
    const monitors = await ctx.db
      .query("monitors")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .collect();
    return monitors.filter((m) => !m.isAnonymous).length >= 2;
  },
});

/** List reviews for the homepage (public, no auth) */
export const listPublic = query({
  args: {},
  handler: async (ctx) => {
    // Read by status, so reviews that are not shown cost this public query
    // nothing however many there are. Legacy reviews have no status.
    const newest = (status: "approved" | undefined) =>
      ctx.db
        .query("reviews")
        .withIndex("by_status", (q) => q.eq("status", status))
        .order("desc")
        .take(MAX_PUBLIC_REVIEWS);
    const reviews = [...(await newest("approved")), ...(await newest(undefined))]
      .sort((a, b) => b._creationTime - a._creationTime)
      .slice(0, MAX_PUBLIC_REVIEWS);
    return reviews.map((r) => ({
      id: r._id,
      displayName: r.displayName,
      role: r.role,
      quote: r.quote,
    }));
  },
});
