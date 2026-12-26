import { ConvexError, v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { apiKeyHint, formatApiKey, hashApiKey, looksLikeApiKey } from "@prowl/shared";
import { isBanned, isLiveAccount, recordVisit, requireLiveAccount } from "./account";
import { claimUse } from "./admin";
import { findTokenOwner } from "./connectedApps";
import { mcpCallPrefix } from "./shared";

const MAX_NAME_LENGTH = 100;
/** Every key has to fit on the Settings page, since that is the only place to revoke one. */
const MAX_KEYS_PER_USER = 20;
/** lastUsedAt is for "is this key still in use?", so hourly is plenty and saves a write per call. */
const LAST_USED_RESOLUTION_MS = 60 * 60 * 1000;
/**
 * MCP calls one account may make in a clock minute, across all its keys and
 * apps. It stops a looping agent, not a busy one: what costs money (monitors,
 * scans, searches) has the plan's own limits.
 */
const CALLS_PER_MINUTE = 300;

export type KeyOwner = { userId: string; userEmail: string | undefined };

async function findKey(ctx: QueryCtx, key: string) {
  if (!looksLikeApiKey(key)) return null;
  const keyHash = await hashApiKey(key);
  const row = await ctx.db
    .query("apiKeys")
    .withIndex("by_keyHash", (q) => q.eq("keyHash", keyHash))
    .unique();
  if (!row || (await isBanned(ctx, row.userId))) return null;
  return row;
}

/** A pasted key, or the OAuth token of a connected app. */
async function findOwner(ctx: QueryCtx, credential: string): Promise<KeyOwner | null> {
  if (looksLikeApiKey(credential)) {
    const row = await findKey(ctx, credential);
    return row && { userId: row.userId, userEmail: row.userEmail };
  }
  const owner = await findTokenOwner(ctx, credential);
  if (!owner || (await isBanned(ctx, owner.userId))) return null;
  return owner;
}

/**
 * The account an MCP call acts for. The credential is the whole proof, the
 * same way a session is for the web app, so every MCP function starts here
 * and none takes a user id from its caller.
 */
export async function requireKeyOwner(ctx: QueryCtx, credential: string): Promise<KeyOwner> {
  const owner = await findOwner(ctx, credential);
  if (!owner) throw new ConvexError("Invalid API key");
  return owner;
}

async function requireUser(ctx: QueryCtx) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new Error("Not authenticated");
  return identity;
}

/** Returns the key in plaintext. This is the only time it exists outside the caller. */
export const create = mutation({
  args: { name: v.string() },
  handler: async (ctx: MutationCtx, { name }) => {
    const identity = await requireUser(ctx);
    const trimmed = name.trim();
    if (trimmed.length === 0) throw new Error("Name is required");
    if (trimmed.length > MAX_NAME_LENGTH) throw new Error(`Name exceeds ${MAX_NAME_LENGTH} characters`);
    if (await isBanned(ctx, identity.subject)) throw new Error("This account has been suspended.");
    await requireLiveAccount(ctx, identity.subject);
    const held = await ctx.db
      .query("apiKeys")
      .withIndex("by_userId", (q) => q.eq("userId", identity.subject))
      .take(MAX_KEYS_PER_USER);
    if (held.length >= MAX_KEYS_PER_USER) {
      throw new Error(`You can have up to ${MAX_KEYS_PER_USER} API keys. Revoke one to make another.`);
    }

    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    const key = formatApiKey(bytes);
    await ctx.db.insert("apiKeys", {
      userId: identity.subject,
      userEmail: identity.email ?? undefined,
      name: trimmed,
      keyHash: await hashApiKey(key),
      hint: apiKeyHint(key),
      createdAt: Date.now(),
    });
    return { key };
  },
});

export const revoke = mutation({
  args: { id: v.id("apiKeys") },
  handler: async (ctx, { id }) => {
    const identity = await requireUser(ctx);
    const row = await ctx.db.get(id);
    if (!row || row.userId !== identity.subject) throw new Error("Key not found");
    await ctx.db.delete(id);
  },
});

export const listMine = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return [];
    const rows = await ctx.db
      .query("apiKeys")
      .withIndex("by_userId", (q) => q.eq("userId", identity.subject))
      .order("desc")
      .take(MAX_KEYS_PER_USER);
    return rows.map(({ _id, name, hint, createdAt, lastUsedAt }) => ({ _id, name, hint, createdAt, lastUsedAt }));
  },
});

/**
 * Checks a credential for the MCP route before it runs any tool, and records
 * that a key was used. Null for anything that is not a live key or token.
 */
export const verify = mutation({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    if (!looksLikeApiKey(key)) {
      const owner = await findOwner(ctx, key);
      return owner && { userId: owner.userId };
    }
    const row = await findKey(ctx, key);
    if (!row) return null;
    const now = Date.now();
    if (row.lastUsedAt === undefined || now - row.lastUsedAt >= LAST_USED_RESOLUTION_MS) {
      await ctx.db.patch(row._id, { lastUsedAt: now });
    }
    return { userId: row.userId };
  },
});

/**
 * Counts a request's calls. Using a tool is also a visit, as an AI app may be
 * the only way its owner uses PageAlert. An app that only connects is not: it
 * does so each time it starts, long after its owner has gone. False when the account is out of them for this
 * minute. Kept out of verify: calls made at the same moment collide on the
 * count and some throw, which the route lets through.
 */
export const countCalls = mutation({
  args: { key: v.string(), calls: v.number(), usesTool: v.optional(v.boolean()) },
  handler: async (ctx, { key, calls, usesTool }): Promise<boolean> => {
    if (!Number.isInteger(calls) || calls < 1) throw new ConvexError("Invalid call count");
    const { userId, userEmail } = await requireKeyOwner(ctx, key);
    // A deleted account's key can outlive the sweep of its counters.
    if (!(await isLiveAccount(ctx, userId))) return true;
    if (usesTool) await recordVisit(ctx, userId, userEmail);
    return claimUse(ctx, mcpCallPrefix(userId), CALLS_PER_MINUTE, 60_000, calls);
  },
});
