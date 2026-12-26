import { v } from "convex/values";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { components, internal } from "./_generated/api";
import { claimSlot, claimUse } from "./admin";
import { hashOAuthToken } from "./betterAuth/auth";

/**
 * AI apps that connected over OAuth (Claude, ChatGPT). Better Auth's
 * oauthProvider plugin runs the sign-in and writes the rows; this file reads
 * them to check a call's token and to let a user see and cut a connection.
 */

/** Newest first, so past this many the oldest connections drop off the Connect AI card. */
const MAX_LISTED = 50;

/**
 * The account an OAuth access token acts for, or null for a token that is
 * unknown, expired, no longer approved, or whose account is gone. Read from
 * the tables on every call, so a disconnect takes effect on the next one. The
 * approval is checked too, because an app that was mid sign-in at the
 * disconnect can still be handed a token just after it.
 */
export async function findTokenOwner(
  ctx: QueryCtx,
  token: string
): Promise<{ userId: string; userEmail: string | undefined } | null> {
  const row = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: "oauthAccessToken",
    where: [{ field: "token", operator: "eq", value: await hashOAuthToken(token) }],
  })) as { userId?: string | null; clientId: string; expiresAt?: number | null } | null;
  if (!row?.userId || !row.expiresAt || row.expiresAt <= Date.now()) return null;
  const approval = await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: "oauthConsent",
    where: [
      { field: "clientId", operator: "eq", value: row.clientId },
      { field: "userId", operator: "eq", value: row.userId },
    ],
  });
  if (!approval) return null;
  const user = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: "user",
    where: [{ field: "_id", operator: "eq", value: row.userId }],
  })) as { email?: string } | null;
  if (!user) return null;
  return { userId: row.userId, userEmail: user.email };
}

type Where = { field: "userId" | "clientId"; operator: "eq"; value: string };

/**
 * Deletes a user's access tokens, refresh tokens and approvals, for one app
 * or for all of them. The refresh tokens matter most: one left behind would
 * mint a new access token.
 */
export async function deleteOAuthRows(ctx: MutationCtx, userId: string, clientId?: string): Promise<void> {
  const where: Where[] = [{ field: "userId", operator: "eq", value: userId }];
  if (clientId !== undefined) where.push({ field: "clientId", operator: "eq", value: clientId });
  for (const model of ["oauthAccessToken", "oauthRefreshToken", "oauthConsent"] as const) {
    for (let page = 0; page < 40; page++) {
      const result = await ctx.runMutation(components.betterAuth.adapter.deleteMany, {
        input: { model, where },
        paginationOpts: { numItems: 200, cursor: null },
      });
      if (result.count === 0 || result.isDone) break;
    }
  }
}

const PRUNE_PAGES = 10;

/**
 * Deletes tokens past their expiry. A connected app takes a new pair every
 * hour, so without this the tables only grow. Approvals stay: they are what
 * lists an app in Settings.
 */
export const pruneExpiredTokens = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    let finished = true;
    for (const model of ["oauthAccessToken", "oauthRefreshToken"] as const) {
      let modelDone = false;
      for (let page = 0; page < PRUNE_PAGES && !modelDone; page++) {
        const result = await ctx.runMutation(components.betterAuth.adapter.deleteMany, {
          input: { model, where: [{ field: "expiresAt", operator: "lte", value: now }] },
          paginationOpts: { numItems: 200, cursor: null },
        });
        modelDone = result.count === 0 || result.isDone;
      }
      finished &&= modelDone;
    }
    if (!finished) await ctx.scheduler.runAfter(0, internal.connectedApps.pruneExpiredTokens, {});
  },
});

/**
 * App registrations allowed in a clock hour, across everyone. Registering
 * needs no sign-in and each one is a row, so something has to bound it. Not
 * counted per address: Claude and ChatGPT register from shared servers.
 */
const REGISTRATIONS_PER_HOUR = 500;
const HOUR_MS = 60 * 60_000;

/** Called by the auth hook on /oauth2/register. */
export const claimRegistration = internalMutation({
  args: {},
  handler: async (ctx): Promise<boolean> => {
    if (await claimUse(ctx, "oauthRegister:", REGISTRATIONS_PER_HOUR, HOUR_MS)) return true;
    // No new app can connect until the hour ends, and nobody would say so.
    if (await claimSlot(ctx, "admin:oauth-register", HOUR_MS)) {
      await ctx.scheduler.runAfter(0, internal.admin.notify, {
        text: `PageAlert: ${REGISTRATIONS_PER_HOUR} AI app registrations this hour, so new ones are refused until the next. Existing connections still work.`,
      });
    }
    return false;
  },
});

export const listMine = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return [];
    const { page } = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
      model: "oauthConsent",
      where: [{ field: "userId", operator: "eq", value: identity.subject }],
      sortBy: { field: "createdAt", direction: "desc" },
      paginationOpts: { numItems: MAX_LISTED, cursor: null },
    })) as { page: { clientId: string; createdAt?: number | null }[] };
    return Promise.all(
      page.map(async ({ clientId, createdAt }) => {
        const client = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
          model: "oauthClient",
          where: [{ field: "clientId", operator: "eq", value: clientId }],
        })) as { name?: string | null } | null;
        return { clientId, name: client?.name || "An AI app", connectedAt: createdAt ?? null };
      })
    );
  },
});

export const disconnect = mutation({
  args: { clientId: v.string() },
  handler: async (ctx, { clientId }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Not authenticated");
    await deleteOAuthRows(ctx, identity.subject, clientId);
  },
});
