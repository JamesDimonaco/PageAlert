/// <reference types="vite/client" />
import { hashApiKey } from "@prowl/shared";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import schema from "./schema";
import { api, components, internal } from "./_generated/api";
import betterAuthSchema from "./betterAuth/schema";
import { hashOAuthToken, withRevocableRefreshTokens } from "./betterAuth/auth";
import { deleteAllUserData, deleteAuthIdentity } from "./account";

const modules = import.meta.glob("./**/*.*s");
const betterAuthModules = import.meta.glob("./betterAuth/**/*.*s");

const NOW = 1_700_000_000_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

function setup() {
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  return t;
}
type T = ReturnType<typeof setup>;

async function seedUser(t: T, email: string) {
  const user = (await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: "user",
      data: { name: "A Person", email, emailVerified: true, createdAt: NOW, updatedAt: NOW },
    },
  })) as { _id: string };
  return { userId: user._id, asUser: t.withIdentity({ subject: user._id, email }) };
}

async function seedClient(t: T, clientId: string, name: string) {
  await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: "oauthClient",
      data: { clientId, name, redirectUris: ["https://claude.ai/api/mcp/auth_callback"], createdAt: NOW },
    },
  });
}

/** The rows Better Auth writes when a user approves an app, with a live access token. */
async function connect(
  t: T,
  userId: string,
  clientId: string,
  token: string,
  expiresAt = NOW + HOUR
) {
  await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: "oauthConsent",
      data: { clientId, userId, scopes: ["offline_access"], createdAt: NOW, updatedAt: NOW },
    },
  });
  const refresh = (await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: "oauthRefreshToken",
      data: {
        token: await hashOAuthToken(`refresh-${token}`),
        clientId,
        userId,
        scopes: ["offline_access"],
        createdAt: NOW,
        expiresAt: NOW + 30 * 24 * HOUR,
      },
    },
  })) as { _id: string };
  await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: "oauthAccessToken",
      data: {
        token: await hashOAuthToken(token),
        clientId,
        userId,
        refreshId: refresh._id,
        scopes: ["offline_access"],
        createdAt: NOW,
        expiresAt,
      },
    },
  });
}

async function rowsLeft(t: T, model: "oauthAccessToken" | "oauthRefreshToken" | "oauthConsent", userId: string) {
  const { page } = await t.query(components.betterAuth.adapter.findMany, {
    model,
    where: [{ field: "userId", operator: "eq", value: userId }],
    paginationOpts: { numItems: 50, cursor: null },
  });
  return page.length;
}

async function countRefreshTokens(t: T) {
  const { page } = await t.query(components.betterAuth.adapter.findMany, {
    model: "oauthRefreshToken",
    paginationOpts: { numItems: 500, cursor: null },
  });
  return page.length;
}

const MONITOR = { url: "https://example.com/huts", prompt: "any Feb start date", name: "Milford" };
const REFUSED = "Invalid API key";

test("an app's token acts for the user who approved it, and nobody else", async () => {
  const t = setup();
  const ann = await seedUser(t, "ann@example.com");
  const bob = await seedUser(t, "bob@example.com");
  await seedClient(t, "claude", "Claude");
  await connect(t, ann.userId, "claude", "ann-token");
  await connect(t, bob.userId, "claude", "bob-token");

  const annMonitor = await t.mutation(api.mcp.createMonitor, { apiKey: "ann-token", ...MONITOR });
  const stored = await t.run((ctx) => ctx.db.get(annMonitor));
  // Alerts go to userEmail, so a token that resolved the wrong user would email a stranger.
  expect(stored).toMatchObject({ userId: ann.userId, userEmail: "ann@example.com" });

  expect(await t.query(api.mcp.listMonitors, { apiKey: "ann-token" })).toHaveLength(1);
  expect(await t.query(api.mcp.listMonitors, { apiKey: "bob-token" })).toEqual([]);
  await expect(t.query(api.mcp.getMatches, { apiKey: "bob-token", monitorId: annMonitor })).rejects.toThrow();
  await expect(t.mutation(api.mcp.deleteMonitor, { apiKey: "bob-token", monitorId: annMonitor })).rejects.toThrow();
  expect(await t.run((ctx) => ctx.db.get(annMonitor))).not.toBeNull();
});

test("the route's gate accepts a live token and names its user", async () => {
  const t = setup();
  const ann = await seedUser(t, "ann@example.com");
  await seedClient(t, "claude", "Claude");
  await connect(t, ann.userId, "claude", "ann-token");
  expect(await t.mutation(api.apiKeys.verify, { key: "ann-token" })).toEqual({ userId: ann.userId });
  expect(await t.mutation(api.apiKeys.verify, { key: "not-a-token" })).toBeNull();
});

test("a token stops working the moment it expires", async () => {
  const t = setup();
  const ann = await seedUser(t, "ann@example.com");
  await seedClient(t, "claude", "Claude");
  await connect(t, ann.userId, "claude", "ann-token", NOW + HOUR);

  vi.setSystemTime(NOW + HOUR - 1);
  expect(await t.query(api.mcp.listMonitors, { apiKey: "ann-token" })).toEqual([]);

  vi.setSystemTime(NOW + HOUR);
  await expect(t.query(api.mcp.listMonitors, { apiKey: "ann-token" })).rejects.toThrow(REFUSED);
  await expect(t.mutation(api.mcp.createMonitor, { apiKey: "ann-token", ...MONITOR })).rejects.toThrow(REFUSED);
  expect(await t.mutation(api.apiKeys.verify, { key: "ann-token" })).toBeNull();
});

test("a token with no expiry is refused", async () => {
  const t = setup();
  const ann = await seedUser(t, "ann@example.com");
  await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: "oauthAccessToken",
      data: { token: await hashOAuthToken("forever"), clientId: "claude", userId: ann.userId, scopes: [] },
    },
  });
  await expect(t.query(api.mcp.listMonitors, { apiKey: "forever" })).rejects.toThrow(REFUSED);
});

test("the stored hash is not itself a credential", async () => {
  const t = setup();
  const ann = await seedUser(t, "ann@example.com");
  await seedClient(t, "claude", "Claude");
  await connect(t, ann.userId, "claude", "ann-token");
  const hash = await hashOAuthToken("ann-token");
  await expect(t.query(api.mcp.listMonitors, { apiKey: hash })).rejects.toThrow(REFUSED);
});

test("disconnecting an app revokes its tokens at once and forgets the approval", async () => {
  const t = setup();
  const ann = await seedUser(t, "ann@example.com");
  await seedClient(t, "claude", "Claude");
  await seedClient(t, "chatgpt", "ChatGPT");
  await connect(t, ann.userId, "claude", "claude-token");
  await connect(t, ann.userId, "chatgpt", "chatgpt-token");

  await ann.asUser.mutation(api.connectedApps.disconnect, { clientId: "claude" });

  await expect(t.query(api.mcp.listMonitors, { apiKey: "claude-token" })).rejects.toThrow(REFUSED);
  expect(await t.mutation(api.apiKeys.verify, { key: "claude-token" })).toBeNull();
  // The other app is untouched.
  expect(await t.query(api.mcp.listMonitors, { apiKey: "chatgpt-token" })).toEqual([]);
  // One row of each kind left: ChatGPT's. A surviving refresh token would mint a new access token.
  expect(await rowsLeft(t, "oauthAccessToken", ann.userId)).toBe(1);
  expect(await rowsLeft(t, "oauthRefreshToken", ann.userId)).toBe(1);
  expect(await rowsLeft(t, "oauthConsent", ann.userId)).toBe(1);
  expect((await ann.asUser.query(api.connectedApps.listMine, {})).map((a) => a.name)).toEqual(["ChatGPT"]);
});

test("disconnecting works when an app has more users than one page of rows", async () => {
  const t = setup();
  const ann = await seedUser(t, "ann@example.com");
  await seedClient(t, "claude", "Claude");
  // Other people's rows sit in front of Ann's. A scan that stops after a page
  // never reaches hers, and her token would outlive the disconnect.
  for (let i = 0; i < 201; i++) await connect(t, `someone-${i}`, "claude", `token-${i}`);
  await connect(t, ann.userId, "claude", "ann-token");

  await ann.asUser.mutation(api.connectedApps.disconnect, { clientId: "claude" });

  expect(await rowsLeft(t, "oauthAccessToken", ann.userId)).toBe(0);
  expect(await rowsLeft(t, "oauthRefreshToken", ann.userId)).toBe(0);
  await expect(t.query(api.mcp.listMonitors, { apiKey: "ann-token" })).rejects.toThrow(REFUSED);
  expect(await rowsLeft(t, "oauthRefreshToken", "someone-0")).toBe(1);
});

test("a token issued after the disconnect is refused", async () => {
  const t = setup();
  const ann = await seedUser(t, "ann@example.com");
  await seedClient(t, "claude", "Claude");
  await ann.asUser.mutation(api.connectedApps.disconnect, { clientId: "claude" });
  // The app was halfway through signing in, and swaps its code just after.
  await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: "oauthAccessToken",
      data: { token: await hashOAuthToken("late"), clientId: "claude", userId: ann.userId, scopes: [], expiresAt: NOW + HOUR },
    },
  });
  await expect(t.query(api.mcp.listMonitors, { apiKey: "late" })).rejects.toThrow(REFUSED);
});

test("disconnecting only touches the caller's own connection", async () => {
  const t = setup();
  const ann = await seedUser(t, "ann@example.com");
  const bob = await seedUser(t, "bob@example.com");
  await seedClient(t, "claude", "Claude");
  await connect(t, ann.userId, "claude", "ann-token");
  await connect(t, bob.userId, "claude", "bob-token");

  await bob.asUser.mutation(api.connectedApps.disconnect, { clientId: "claude" });

  expect(await t.query(api.mcp.listMonitors, { apiKey: "ann-token" })).toEqual([]);
  expect(await rowsLeft(t, "oauthRefreshToken", ann.userId)).toBe(1);
  await expect(t.mutation(api.connectedApps.disconnect, { clientId: "claude" })).rejects.toThrow("Not authenticated");
});

test("lists the caller's connected apps by name, and nobody else's", async () => {
  const t = setup();
  const ann = await seedUser(t, "ann@example.com");
  const bob = await seedUser(t, "bob@example.com");
  await seedClient(t, "claude", "Claude");
  await seedClient(t, "chatgpt", "ChatGPT");
  await connect(t, ann.userId, "claude", "ann-token");
  await connect(t, bob.userId, "chatgpt", "bob-token");

  expect(await ann.asUser.query(api.connectedApps.listMine, {})).toEqual([
    { clientId: "claude", name: "Claude", connectedAt: NOW },
  ]);
  expect(await t.query(api.connectedApps.listMine, {})).toEqual([]);
});

test("the newest connections are listed when there are too many to show", async () => {
  const t = setup();
  const ann = await seedUser(t, "ann@example.com");
  for (let i = 0; i <= 50; i++) {
    vi.setSystemTime(NOW + i);
    await connect(t, ann.userId, `app-${i}`, `token-${i}`);
  }
  // This card is the only place to cut an app off, so the one just approved must be on it.
  const listed = (await ann.asUser.query(api.connectedApps.listMine, {})).map((a) => a.clientId);
  expect(listed).toHaveLength(50);
  expect(listed[0]).toBe("app-50");
});

test("a banned user's token is refused", async () => {
  const t = setup();
  const ann = await seedUser(t, "ann@example.com");
  await seedClient(t, "claude", "Claude");
  await connect(t, ann.userId, "claude", "ann-token");
  await t.run((ctx) => ctx.db.insert("bannedUsers", { userId: ann.userId, email: "ann@example.com", bannedAt: NOW, bannedBy: "admin" }));
  await expect(t.query(api.mcp.listMonitors, { apiKey: "ann-token" })).rejects.toThrow(REFUSED);
});

test("deleting an account removes its tokens and approvals", async () => {
  const t = setup();
  const ann = await seedUser(t, "ann@example.com");
  await seedClient(t, "claude", "Claude");
  await connect(t, ann.userId, "claude", "ann-token");

  await t.run((ctx) => deleteAuthIdentity(ctx, ann.userId));

  await expect(t.query(api.mcp.listMonitors, { apiKey: "ann-token" })).rejects.toThrow(REFUSED);
  expect(await rowsLeft(t, "oauthAccessToken", ann.userId)).toBe(0);
  expect(await rowsLeft(t, "oauthRefreshToken", ann.userId)).toBe(0);
  expect(await rowsLeft(t, "oauthConsent", ann.userId)).toBe(0);
});

test("a new refresh token is stored as not revoked, which is what lets it be rotated", async () => {
  const stored: unknown[] = [];
  const factory = (() => ({
    create: async (input: { data: unknown }) => {
      stored.push(input);
      return input.data;
    },
  })) as unknown as Parameters<typeof withRevocableRefreshTokens>[0];
  const adapter = withRevocableRefreshTokens(factory)({});

  await adapter.create({ model: "oauthRefreshToken", data: { token: "r" } });
  await adapter.create({ model: "oauthAccessToken", data: { token: "a" } });

  expect(stored).toEqual([
    { model: "oauthRefreshToken", data: { token: "r", revoked: null } },
    { model: "oauthAccessToken", data: { token: "a" } },
  ]);
});

test("the daily prune deletes expired tokens and keeps live ones", async () => {
  const t = setup();
  const ann = await seedUser(t, "ann@example.com");
  await seedClient(t, "claude", "Claude");
  // More than one page of dead access tokens. Each refresh leaves one behind.
  for (let i = 0; i < 201; i++) await connect(t, ann.userId, "claude", `old-${i}`, NOW - 1);
  await connect(t, ann.userId, "claude", "edge", NOW);
  await connect(t, ann.userId, "claude", "live", NOW + 1);

  await t.mutation(internal.connectedApps.pruneExpiredTokens, {});
  expect(await rowsLeft(t, "oauthAccessToken", ann.userId)).toBe(1);
  expect(await t.mutation(api.apiKeys.verify, { key: "live" })).toEqual({ userId: ann.userId });
  // Their refresh tokens still have 30 days, and deleting one would cut the app off.
  expect(await countRefreshTokens(t)).toBe(203);

  vi.setSystemTime(NOW + 30 * 24 * HOUR);
  await t.mutation(internal.connectedApps.pruneExpiredTokens, {});
  expect(await countRefreshTokens(t)).toBe(0);
  // The approval is what lists the app in Settings, so it stays.
  expect(await ann.asUser.query(api.connectedApps.listMine, {})).not.toEqual([]);
});

// Connecting an app must not be a way round the plan the user is on.
test("an app's token is held to the plan's interval, creation and scan limits", async () => {
  const t = setup();
  const ann = await seedUser(t, "ann@example.com");
  await seedClient(t, "claude", "Claude");
  await connect(t, ann.userId, "claude", "ann-token");
  const create = () => t.mutation(api.mcp.createMonitor, { apiKey: "ann-token", ...MONITOR, checkInterval: "5m" });
  const refusal = (promise: Promise<unknown>) => promise.then(() => null, (e: { data?: unknown }) => e.data);

  const id = await create();
  await t.mutation(api.mcp.updateMonitor, { apiKey: "ann-token", monitorId: id, checkInterval: "5m" }).catch(() => {});
  expect((await t.run((ctx) => ctx.db.get(id)))!.checkInterval).toBe("6h");

  await create();
  await create();
  expect(await refusal(create())).toMatchObject({ code: "limit_reached", message: expect.stringMatching(/^Creation limit reached/) });

  // Six hours on, the creation window is clear and the plan's three monitors are what stop it.
  vi.setSystemTime(NOW + 6 * HOUR);
  await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: "oauthAccessToken",
      data: { token: await hashOAuthToken("later"), clientId: "claude", userId: ann.userId, scopes: [], expiresAt: NOW + 7 * HOUR },
    },
  });
  expect(await refusal(t.mutation(api.mcp.createMonitor, { apiKey: "later", ...MONITOR }))).toMatchObject({
    code: "limit_reached",
    message: expect.stringContaining("allows 3 monitors"),
  });

  await t.run(async (ctx) => {
    const row = await ctx.db.query("userTiers").withIndex("by_userId", (q) => q.eq("userId", ann.userId)).unique();
    await ctx.db.patch(row!._id, { dailyScans: 10, dailyScansDate: new Date().toISOString().slice(0, 10) });
  });
  expect(await refusal(t.mutation(api.mcp.consumeScan, { apiKey: "later" }))).toMatchObject({
    code: "limit_reached",
    message: expect.stringContaining("all 10 of today's scans"),
  });
});

test("an account gets 300 calls a minute, across its keys and apps", async () => {
  const t = setup();
  vi.setSystemTime(Math.ceil(NOW / MINUTE) * MINUTE);
  const ann = await seedUser(t, "ann@example.com");
  const bob = await seedUser(t, "bob@example.com");
  await seedClient(t, "claude", "Claude");
  await connect(t, ann.userId, "claude", "ann-token");
  await connect(t, bob.userId, "claude", "bob-token");
  const { key } = await ann.asUser.mutation(api.apiKeys.create, { name: "Script" });
  const allowed = (credential: string, calls = 1) => t.mutation(api.apiKeys.countCalls, { key: credential, calls, usesTool: true });

  for (let i = 0; i < 100; i++) {
    expect(await allowed("ann-token")).toBe(true);
    expect(await allowed(key)).toBe(true);
  }
  // A batch counts as every call in it, and one that would go past the limit is refused whole.
  expect(await allowed("ann-token", 101)).toBe(false);
  expect(await allowed("ann-token", 100)).toBe(true);
  expect(await allowed("ann-token")).toBe(false);
  expect(await allowed(key)).toBe(false);
  // The function is public, so a caller could hand itself more calls.
  for (const calls of [-300, 0, 0.5, NaN]) await expect(allowed("ann-token", calls)).rejects.toThrow("Invalid call count");
  expect(await allowed("ann-token")).toBe(false);
  // One busy agent must not slow anyone else.
  expect(await allowed("bob-token")).toBe(true);
  expect(await allowed("bob-token", 300)).toBe(false);

  vi.setSystemTime(Date.now() + MINUTE - 1);
  expect(await allowed("ann-token")).toBe(false);
  vi.setSystemTime(Date.now() + 1);
  expect(await allowed("ann-token", 301)).toBe(false);
  expect(await allowed("ann-token")).toBe(true);

  // One row per account, not one per minute, and none once the account is gone.
  const rows = () => t.run(async (ctx) => (await ctx.db.query("counters").collect()).filter((c) => c.name.includes(ann.userId)));
  expect(await rows()).toHaveLength(1);
  await t.run(async (ctx) => {
    await deleteAllUserData(ctx, ann.userId, "ann@example.com");
    await deleteAuthIdentity(ctx, ann.userId);
    // A big account's keys outlive the first round of the sweep. A call then must not write the row again.
    await ctx.db.insert("apiKeys", { userId: ann.userId, name: "Script", keyHash: await hashApiKey(key), hint: "x", createdAt: NOW });
  });
  await allowed(key);
  expect(await rows()).toEqual([]);
});

/**
 * The inactivity job pauses the monitors of a Free user it thinks has gone. Someone who only
 * ever asks Claude for their alerts never opens the dashboard, and would be told they had left.
 */
test("using a tool from an AI app counts as a visit, at most once an hour", async () => {
  const t = setup();
  const ann = await seedUser(t, "ann@example.com");
  await seedClient(t, "claude", "Claude");
  await connect(t, ann.userId, "claude", "ann-token", NOW + 24 * HOUR);
  const call = (usesTool = true) => t.mutation(api.apiKeys.countCalls, { key: "ann-token", calls: 1, usesTool });
  const seen = () => t.run(async (ctx) => (await ctx.db.query("userActivity").unique())?.lastSeenAt);

  // An app connects each time it starts, whether or not its owner still uses PageAlert.
  await call(false);
  expect(await seen()).toBeNull();
  await call();
  expect(await seen()).toBe(NOW);
  vi.setSystemTime(NOW + HOUR - 1);
  await call();
  expect(await seen()).toBe(NOW);
  vi.setSystemTime(NOW + HOUR);
  await call();
  expect(await seen()).toBe(NOW + HOUR);
});
