/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "./schema";
import betterAuthSchema from "./betterAuth/schema";
import { api, components, internal } from "./_generated/api";
import { authComponent } from "./betterAuth/auth";

const modules = import.meta.glob("./**/*.*s");
const betterAuthModules = import.meta.glob("./betterAuth/**/*.*s");

const NOW = 1_700_000_000_000;
const DAY = 86_400_000;

function harness() {
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  return t;
}
type T = ReturnType<typeof harness>;

async function seedUser(t: T, email: string): Promise<string> {
  const user = (await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: "user",
      data: { name: "A Person", email, emailVerified: true, createdAt: NOW, updatedAt: NOW },
    },
  })) as { _id: string };
  return user._id;
}

async function seedSession(t: T, userId: string, updatedAt: number, impersonatedBy?: string) {
  await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: "session",
      data: {
        userId,
        token: `tok_${userId}_${updatedAt}`,
        expiresAt: updatedAt + DAY,
        createdAt: updatedAt,
        updatedAt,
        ...(impersonatedBy ? { impersonatedBy } : {}),
      },
    },
  });
}

async function seedMonitor(t: T, userId: string, name: string) {
  return await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId,
      name,
      url: "https://shop.test/laptops",
      prompt: "MacBook under £1000",
      status: "active",
      checkInterval: "1h",
      matchCount: 0,
      createdAt: NOW,
      updatedAt: NOW,
    }),
  );
}

function signInAs(email: string) {
  vi.spyOn(authComponent, "safeGetAuthUser").mockResolvedValue({ email } as never);
}

beforeEach(() => {
  vi.stubEnv("SUPER_ADMIN_EMAILS", "admin@example.com");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("admin.userDetail", () => {
  it("refuses a caller who is not on the admin allow-list", async () => {
    const t = harness();
    const target = await seedUser(t, "target@example.com");
    signInAs("someone@example.com");

    await expect(t.query(api.admin.userDetail, { userId: target })).rejects.toThrow(/Not authorised/);
  });

  it("returns the user's own monitors and notifications, never another user's", async () => {
    const t = harness();
    const target = await seedUser(t, "target@example.com");
    const other = await seedUser(t, "other@example.com");
    const mine = await seedMonitor(t, target, "Mine");
    const theirs = await seedMonitor(t, other, "Theirs");
    await t.run(async (ctx) => {
      await ctx.db.insert("notifications", { userId: target, monitorId: mine, channel: "email", title: "Mine hit", message: "", sentAt: NOW, read: false });
      await ctx.db.insert("notifications", { userId: other, monitorId: theirs, channel: "email", title: "Theirs hit", message: "", sentAt: NOW, read: false });
    });
    signInAs("admin@example.com");

    const detail = await t.query(api.admin.userDetail, { userId: target });

    expect(detail.user?.email).toBe("target@example.com");
    expect(detail.monitors.map((m) => m.name)).toEqual(["Mine"]);
    expect(detail.notifications.map((n) => n.title)).toEqual(["Mine hit"]);
  });
});

describe("admin.listUsers", () => {
  // An admin viewing the account as the user must not make it look used: the
  // inactivity reaper reads the same last-active figure.
  it("ignores impersonation sessions when working out last active", async () => {
    const t = harness();
    const adminId = await seedUser(t, "admin@example.com");
    const target = await seedUser(t, "target@example.com");
    await seedSession(t, target, NOW - 30 * DAY);
    await seedSession(t, target, NOW, adminId);
    signInAs("admin@example.com");

    const users = await t.query(api.admin.listUsers, {});

    expect(users.find((u) => u.userId === target)?.lastActiveAt).toBe(NOW - 30 * DAY);
  });
});

// Thank-you grants for interviewees are run from the CLI, which has no admin
// session, so they go by email. A paying customer must never be overwritten.
describe("grantTrialByEmail", () => {
  it("gives a free user 30 days of Pro and leaves a paying user alone", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const t = harness();
    const free = await seedUser(t, "free@example.com");
    const paying = await seedUser(t, "paying@example.com");
    await t.run((ctx) =>
      ctx.db.insert("userTiers", { userId: paying, tier: "max", polarSubscriptionId: "sub_1", updatedAt: NOW })
    );

    const result = await t.mutation(internal.admin.grantTrialByEmail, {
      emails: ["Free@Example.com", "paying@example.com", "nobody@example.com"],
      tier: "pro",
      days: 30,
    });

    expect(result).toEqual({ granted: 1, skippedPaying: 1, notFound: ["nobody@example.com"] });
    const tiers = await t.run((ctx) => ctx.db.query("userTiers").collect());
    // grantSource "admin" is what lets a later subscription count as a converted sale.
    expect(tiers.find((r) => r.userId === free)).toMatchObject({ tier: "pro", grantUntil: NOW + 30 * DAY, grantSource: "admin" });
    expect(tiers.find((r) => r.userId === paying)).toMatchObject({ tier: "max" });
    expect(tiers.find((r) => r.userId === paying)?.grantUntil).toBeUndefined();
    vi.useRealTimers();
  });

  it("grants a person listed twice only once", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const t = harness();
    const id = await seedUser(t, "jo@example.com");
    const result = await t.mutation(internal.admin.grantTrialByEmail, { emails: ["Jo@example.com", "jo@example.com"], tier: "pro", days: 30 });
    expect(result.granted).toBe(1);
    const row = await t.run((ctx) => ctx.db.query("userTiers").withIndex("by_userId", (q) => q.eq("userId", id)).unique());
    expect(row?.grantUntil).toBe(NOW + 30 * DAY);
    vi.useRealTimers();
  });
});

// Managing a live admin trial from the users table: extend it, switch plan,
// or end it. A bought pass or a real subscription is never touched.
describe("admin trial management", () => {
  async function seedTier(t: T, userId: string, row: Record<string, unknown>) {
    await t.run((ctx) => ctx.db.insert("userTiers", { userId, tier: "pro", updatedAt: NOW, ...row } as never));
  }
  async function tierOf(t: T, userId: string) {
    return await t.run((ctx) => ctx.db.query("userTiers").withIndex("by_userId", (q) => q.eq("userId", userId)).unique());
  }
  async function intervalsOf(t: T, userId: string) {
    const ms = await t.run((ctx) => ctx.db.query("monitors").withIndex("by_userId", (q) => q.eq("userId", userId)).collect());
    return ms.map((m) => m.checkInterval);
  }
  async function setCheckInterval(t: T, id: Awaited<ReturnType<typeof seedMonitor>>, checkInterval: "5m" | "15m") {
    await t.run((ctx) => ctx.db.patch(id, { checkInterval }));
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it("extends a trial to the chosen end date", async () => {
    const t = harness();
    const user = await seedUser(t, "trial@example.com");
    await seedTier(t, user, { tier: "pro", grantUntil: NOW + 3 * DAY, grantSource: "admin" });
    signInAs("admin@example.com");

    await t.mutation(api.admin.updateTrial, { userId: user, tier: "pro", grantUntil: NOW + 17 * DAY });

    expect(await tierOf(t, user)).toMatchObject({ tier: "pro", grantUntil: NOW + 17 * DAY, grantSource: "admin" });
  });

  it("switches Max to Pro and slows monitors Pro cannot run", async () => {
    const t = harness();
    const user = await seedUser(t, "trial@example.com");
    await seedTier(t, user, { tier: "max", grantUntil: NOW + 10 * DAY, grantSource: "admin" });
    await setCheckInterval(t, await seedMonitor(t, user, "Fast"), "5m");
    signInAs("admin@example.com");

    await t.mutation(api.admin.updateTrial, { userId: user, tier: "pro", grantUntil: NOW + 10 * DAY });

    expect(await tierOf(t, user)).toMatchObject({ tier: "pro", grantUntil: NOW + 10 * DAY });
    expect(await intervalsOf(t, user)).toEqual(["15m"]);
  });

  // A new trial makes the grant live again, so the daily sweep that would have
  // slowed the lapsed one skips the row.
  it("a Pro trial granted on a lapsed, unswept Max trial slows monitors Pro cannot run", async () => {
    const t = harness();
    const user = await seedUser(t, "trial@example.com");
    await seedTier(t, user, { tier: "max", grantUntil: NOW - 1, grantSource: "admin" });
    await setCheckInterval(t, await seedMonitor(t, user, "Fast"), "5m");
    signInAs("admin@example.com");

    await t.mutation(api.admin.grantTrial, { userIds: [user], tier: "pro", days: 7 });

    expect(await tierOf(t, user)).toMatchObject({ tier: "pro", grantUntil: NOW + 7 * DAY });
    expect(await intervalsOf(t, user)).toEqual(["15m"]);
  });

  it("rejects an end date in the past or more than 365 days out", async () => {
    const t = harness();
    const user = await seedUser(t, "trial@example.com");
    await seedTier(t, user, { tier: "pro", grantUntil: NOW + 3 * DAY, grantSource: "admin" });
    signInAs("admin@example.com");

    await expect(t.mutation(api.admin.updateTrial, { userId: user, tier: "pro", grantUntil: NOW - 1 })).rejects.toThrow(/end date/);
    await expect(t.mutation(api.admin.updateTrial, { userId: user, tier: "pro", grantUntil: NOW + 365 * DAY + 1 })).rejects.toThrow(/end date/);
    await expect(t.mutation(api.admin.updateTrial, { userId: user, tier: "pro", grantUntil: NOW + 365 * DAY })).resolves.toBeNull();
    // NaN passes both range comparisons, and expireGrants skips a falsy grantUntil: the trial would never end.
    await expect(t.mutation(api.admin.updateTrial, { userId: user, tier: "pro", grantUntil: NaN })).rejects.toThrow(/end date/);
  });

  it("refuses a bought pass, a paid subscription and a non-admin caller", async () => {
    const t = harness();
    const pass = await seedUser(t, "pass@example.com");
    const sub = await seedUser(t, "sub@example.com");
    await seedTier(t, pass, { tier: "pro", grantUntil: NOW + 3 * DAY, grantSource: "pass" });
    await seedTier(t, sub, { tier: "max", polarSubscriptionId: "sub_1" });

    signInAs("someone@example.com");
    await expect(t.mutation(api.admin.updateTrial, { userId: pass, tier: "max", grantUntil: NOW + DAY })).rejects.toThrow(/Not authorised/);

    signInAs("admin@example.com");
    for (const userId of [pass, sub]) {
      await expect(t.mutation(api.admin.updateTrial, { userId, tier: "max", grantUntil: NOW + DAY })).rejects.toThrow(/not on a trial/);
      await expect(t.mutation(api.admin.endTrial, { userId })).rejects.toThrow(/not on a trial/);
    }
    expect(await tierOf(t, pass)).toMatchObject({ tier: "pro", grantSource: "pass" });
  });

  it("ending a trial drops to free now and slows monitors to the free pace", async () => {
    const t = harness();
    const user = await seedUser(t, "trial@example.com");
    await seedTier(t, user, { tier: "max", grantUntil: NOW + 10 * DAY, grantSource: "admin" });
    await setCheckInterval(t, await seedMonitor(t, user, "Fast"), "5m");
    signInAs("admin@example.com");

    await t.mutation(api.admin.endTrial, { userId: user });

    const row = await tierOf(t, user);
    expect(row).toMatchObject({ tier: "free" });
    expect(row?.grantUntil).toBeUndefined();
    expect(row?.grantSource).toBeUndefined();
    expect(await intervalsOf(t, user)).toEqual(["6h"]);
  });
});

// Free moved from hourly to 6-hourly checks. A limit is only applied when a
// monitor is written, so the monitors already on a faster pace would have run
// on at it, costing what the change was made to save.
describe("slowFreeMonitors", () => {
  async function seedTier(t: T, userId: string, row: Record<string, unknown>) {
    await t.run((ctx) => ctx.db.insert("userTiers", { userId, tier: "pro", updatedAt: NOW, ...row } as never));
  }
  async function seedAt(t: T, userId: string, checkInterval: "15m" | "1h" | "6h" | "24h", extra: Record<string, unknown> = {}) {
    const id = await seedMonitor(t, userId, checkInterval);
    await t.run((ctx) => ctx.db.patch(id, { checkInterval, ...extra }));
    return id;
  }
  async function intervalsOf(t: T, userId: string) {
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const ms = await t.run((ctx) => ctx.db.query("monitors").withIndex("by_userId", (q) => q.eq("userId", userId)).collect());
    return ms.map((m) => m.checkInterval);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it("is a dry run by default: it counts what it would slow and changes nothing", async () => {
    const t = harness();
    await seedAt(t, "free_1", "1h");
    await seedAt(t, "free_1", "1h");
    await seedAt(t, "free_1", "24h");
    await seedAt(t, "free_2", "1h");

    expect(await t.action(internal.admin.slowFreeMonitors, {})).toEqual({ dryRun: true, users: 2, monitors: 3 });
    expect(await intervalsOf(t, "free_1")).toEqual(["1h", "1h", "24h"]);
    expect(await intervalsOf(t, "free_2")).toEqual(["1h"]);
  });

  it("moves a free account's faster monitors to 6 hours, paused ones too, and leaves 6h and 24h alone", async () => {
    const t = harness();
    await seedAt(t, "free_1", "1h");
    await seedAt(t, "free_1", "1h", { status: "paused" });
    await seedAt(t, "free_1", "6h");
    await seedAt(t, "free_1", "24h");
    // A trial that ran out today and the daily sweep has not reached: already Free.
    await seedTier(t, "lapsed", { tier: "max", grantUntil: NOW - 1, grantSource: "admin" });
    await seedAt(t, "lapsed", "15m");

    expect(await t.action(internal.admin.slowFreeMonitors, { dryRun: false })).toEqual({ dryRun: false, users: 2, monitors: 3 });
    expect(await intervalsOf(t, "free_1")).toEqual(["6h", "6h", "6h", "24h"]);
    expect(await intervalsOf(t, "lapsed")).toEqual(["6h"]);
  });

  // A product keeps its own copy of the pace. Left at 1h, its page and
  // get_product would go on saying hourly over monitors that check every 6.
  it("moves a product's own interval with its monitors, on Free and when a trial ends", async () => {
    const t = harness();
    async function seedProduct(userId: string) {
      await seedAt(t, userId, "1h");
      return await t.run((ctx) =>
        ctx.db.insert("monitorGroups", {
          userId, name: "Cooler", region: "GB", alertOn: { backInStock: true }, checkInterval: "1h", listings: [], createdAt: NOW, updatedAt: NOW,
        }),
      );
    }
    const freeProduct = await seedProduct("free_1");
    const trial = await seedUser(t, "trial@example.com");
    await seedTier(t, trial, { tier: "pro", grantUntil: NOW + DAY, grantSource: "admin" });
    const trialProduct = await seedProduct(trial);

    await t.action(internal.admin.slowFreeMonitors, { dryRun: false });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await t.run((ctx) => ctx.db.get(freeProduct)))?.checkInterval).toBe("6h");
    expect((await t.run((ctx) => ctx.db.get(trialProduct)))?.checkInterval).toBe("1h");

    signInAs("admin@example.com");
    await t.mutation(api.admin.endTrial, { userId: trial });
    expect((await t.run((ctx) => ctx.db.get(trialProduct)))?.checkInterval).toBe("6h");
  });

  it("leaves a trial, a bought pass and a subscription at the pace they have", async () => {
    const t = harness();
    await seedTier(t, "trial", { tier: "pro", grantUntil: NOW + DAY, grantSource: "admin" });
    await seedTier(t, "pass", { tier: "sprint", grantUntil: NOW + DAY, grantSource: "pass" });
    await seedTier(t, "subscriber", { tier: "pro", polarSubscriptionId: "sub_1" });
    // Cancelled, with paid time left: still Pro until the period ends.
    await seedTier(t, "leaving", { tier: "pro", polarSubscriptionId: "sub_2", cancelledAt: NOW - DAY, periodEnd: NOW + DAY });
    const paying = ["trial", "pass", "subscriber", "leaving"];
    for (const userId of paying) {
      await seedAt(t, userId, "15m");
      await seedAt(t, userId, "1h");
    }
    await seedAt(t, "free_1", "1h");

    expect(await t.action(internal.admin.slowFreeMonitors, { dryRun: false })).toEqual({ dryRun: false, users: 1, monitors: 1 });
    for (const userId of paying) expect(await intervalsOf(t, userId)).toEqual(["15m", "1h"]);
  });

  it("finds nothing to do on a second run", async () => {
    const t = harness();
    await seedAt(t, "free_1", "1h");

    await t.action(internal.admin.slowFreeMonitors, { dryRun: false });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const after = await t.run((ctx) => ctx.db.query("monitors").collect());

    expect(await t.action(internal.admin.slowFreeMonitors, { dryRun: false })).toEqual({ dryRun: false, users: 0, monitors: 0 });
    expect(await t.run((ctx) => ctx.db.query("monitors").collect())).toEqual(after);
  });

  // One page holds 1,000 monitors. A search that stopped there would report
  // done with the rest still hourly.
  it("searches past the first page of monitors", async () => {
    const t = harness();
    await t.run(async (ctx) => {
      for (let i = 0; i < 1001; i++) {
        await ctx.db.insert("monitors", {
          userId: `free_${i}`, name: "M", url: "https://shop.test/m", prompt: "x", status: "active", checkInterval: "1h",
          matchCount: 0, createdAt: NOW, updatedAt: NOW,
        });
      }
    });

    expect(await t.action(internal.admin.slowFreeMonitors, {})).toEqual({ dryRun: true, users: 1001, monitors: 1001 });
  });

  // The inactivity job pauses a dormant account's monitors and emails a
  // restart link. Restarting changes nothing but the status, so the pause
  // must not have hidden the monitor from the move to 6 hours.
  it("a monitor paused for inactivity restarts from its email link at 6 hours", async () => {
    const t = harness();
    const id = await seedAt(t, "free_1", "1h", { status: "paused", autoPausedAt: NOW - DAY, resumeToken: "tok_1" });

    await t.action(internal.admin.slowFreeMonitors, { dryRun: false });
    expect(await t.mutation(api.monitors.resumeByToken, { token: "tok_1" })).toMatchObject({ status: "ok" });

    expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({ status: "active", checkInterval: "6h" });
  });
});

describe("admin.deleteUser", () => {
  // The admin's forced delete shares the user's path, so it must stop the
  // billing too: deleting a subscriber here used to leave Polar charging them.
  it("revokes the user's Polar subscription once and deletes the account", async () => {
    const t = harness();
    const target = await seedUser(t, "target@example.com");
    await t.run((ctx) =>
      ctx.db.insert("userTiers", { userId: target, tier: "max", polarCustomerId: "cus_t", polarSubscriptionId: "sub_t", updatedAt: NOW }),
    );
    vi.stubEnv("POLAR_ACCESS_TOKEN", "polar_test");
    const revokes: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        revokes.push(url);
        return Response.json({ status: "canceled" });
      }
      return Response.json({ items: [{ id: "sub_t", status: "active", customer_id: "cus_t" }], pagination: { max_page: 1 } });
    }));
    signInAs("admin@example.com");

    vi.useFakeTimers();
    await t.mutation(api.admin.deleteUser, { userId: target, email: "target@example.com" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    vi.useRealTimers();
    vi.unstubAllGlobals();

    expect(revokes).toEqual(["https://sandbox-api.polar.sh/v1/subscriptions/sub_t"]);
    const user = await t.query(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "_id", operator: "eq", value: target }],
    });
    expect(user).toBeNull();
  });
});
