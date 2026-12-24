/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "./schema";
import type { CheckInterval } from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import betterAuthSchema from "./betterAuth/schema";
import { api, components, internal } from "./_generated/api";
import { authComponent } from "./betterAuth/auth";

// A plan drop slows monitors to what the new plan allows. These pin that a
// plan rise puts them back: otherwise a customer who upgrades pays for faster
// checks and keeps the slow ones until they edit every monitor by hand.

const modules = import.meta.glob("./**/*.*s");
const betterAuthModules = import.meta.glob("./betterAuth/**/*.*s");

const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function harness() {
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  return t;
}
type T = ReturnType<typeof harness>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("SUPER_ADMIN_EMAILS", "admin@example.com");
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function signUp(t: T, email: string) {
  const user = (await t.mutation(components.betterAuth.adapter.create, {
    input: { model: "user", data: { name: "A Person", email, emailVerified: true, createdAt: 0, updatedAt: 0 } },
  })) as { _id: string };
  return { as: t.withIdentity({ subject: user._id, email }), userId: user._id };
}

async function seedMonitor(t: T, userId: string, checkInterval: CheckInterval, fields: Partial<Doc<"monitors">> = {}) {
  return await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId,
      name: "XM5",
      url: "https://shop.test/xm5",
      prompt: "back in stock",
      status: "active",
      checkInterval,
      matchCount: 0,
      createdAt: NOW,
      updatedAt: NOW,
      ...fields,
    }),
  );
}

async function seedProduct(t: T, userId: string, checkInterval: CheckInterval, fields: Partial<Doc<"monitorGroups">> = {}) {
  return await t.run((ctx) =>
    ctx.db.insert("monitorGroups", {
      userId,
      name: "XM5",
      region: "GB",
      alertOn: { backInStock: true },
      checkInterval,
      listings: [],
      createdAt: NOW,
      updatedAt: NOW,
      ...fields,
    }),
  );
}

async function seedTier(t: T, userId: string, row: Partial<Doc<"userTiers">>) {
  await t.run((ctx) => ctx.db.insert("userTiers", { userId, tier: "pro", updatedAt: NOW, ...row }));
}

/** A row's pace and what it was slowed from, once everything queued has run. */
async function paceOf(t: T, id: Id<"monitors"> | Id<"monitorGroups">) {
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const row = await t.run((ctx) => ctx.db.get(id));
  return { checkInterval: row?.checkInterval, slowedFrom: row?.slowedFrom };
}

describe("slowing records the pace the owner chose", () => {
  it("a plan that drops and comes back puts monitors and products back on their own pace", async () => {
    const t = harness();
    const { userId: u } = await signUp(t, "u@example.test");
    await t.mutation(internal.tiers.update, { userId: u, tier: "pro", polarSubscriptionId: "sub_1" });
    const quarter = await seedMonitor(t, u, "15m");
    const hourly = await seedMonitor(t, u, "1h");
    const daily = await seedMonitor(t, u, "24h");
    const product = await seedProduct(t, u, "15m");

    await t.mutation(internal.tiers.update, { userId: u, tier: "free", polarSubscriptionId: "sub_1" });
    expect(await paceOf(t, quarter)).toEqual({ checkInterval: "6h", slowedFrom: "15m" });
    expect(await paceOf(t, hourly)).toEqual({ checkInterval: "6h", slowedFrom: "1h" });
    expect(await paceOf(t, daily)).toEqual({ checkInterval: "24h", slowedFrom: undefined });
    expect(await paceOf(t, product)).toEqual({ checkInterval: "6h", slowedFrom: "15m" });

    await t.mutation(internal.tiers.update, { userId: u, tier: "pro", polarSubscriptionId: "sub_2" });
    expect(await paceOf(t, quarter)).toEqual({ checkInterval: "15m", slowedFrom: undefined });
    expect(await paceOf(t, hourly)).toEqual({ checkInterval: "1h", slowedFrom: undefined });
    expect(await paceOf(t, daily)).toEqual({ checkInterval: "24h", slowedFrom: undefined });
    expect(await paceOf(t, product)).toEqual({ checkInterval: "15m", slowedFrom: undefined });
  });

  // The second drop sees 15m, which is only where the first drop left it.
  it("a second drop keeps the pace from before the first", async () => {
    const t = harness();
    const { userId: u } = await signUp(t, "u@example.test");
    await t.mutation(internal.tiers.update, { userId: u, tier: "max", polarSubscriptionId: "sub_1" });
    const id = await seedMonitor(t, u, "5m");
    const product = await seedProduct(t, u, "5m");

    await t.mutation(internal.tiers.update, { userId: u, tier: "pro", polarSubscriptionId: "sub_1" });
    expect(await paceOf(t, id)).toEqual({ checkInterval: "15m", slowedFrom: "5m" });
    await t.mutation(internal.tiers.update, { userId: u, tier: "free", polarSubscriptionId: "sub_1" });
    expect(await paceOf(t, id)).toEqual({ checkInterval: "6h", slowedFrom: "5m" });
    expect(await paceOf(t, product)).toEqual({ checkInterval: "6h", slowedFrom: "5m" });
  });

  it("the expiry sweep and an ended trial record it too", async () => {
    const t = harness();
    await seedTier(t, "lapsed", { tier: "sprint", grantUntil: NOW - 1, grantSource: "pass" });
    const swept = await seedMonitor(t, "lapsed", "15m");
    const { userId } = await signUp(t, "trial@example.com");
    await seedTier(t, userId, { tier: "max", grantUntil: NOW + DAY, grantSource: "admin" });
    const ended = await seedMonitor(t, userId, "5m");

    await t.mutation(internal.admin.expireGrants, {});
    vi.spyOn(authComponent, "safeGetAuthUser").mockResolvedValue({ email: "admin@example.com" } as never);
    await t.mutation(api.admin.endTrial, { userId });

    expect(await paceOf(t, swept)).toEqual({ checkInterval: "6h", slowedFrom: "15m" });
    expect(await paceOf(t, ended)).toEqual({ checkInterval: "6h", slowedFrom: "5m" });
  });
});

describe("a plan rise restores the pace", () => {
  it("as far as the new plan allows, keeping the rest for a later rise", async () => {
    const t = harness();
    const { userId: u } = await signUp(t, "u@example.test");
    const id = await seedMonitor(t, u, "6h", { slowedFrom: "5m" });
    const product = await seedProduct(t, u, "6h", { slowedFrom: "5m" });

    await t.mutation(internal.tiers.update, { userId: u, tier: "pro", polarSubscriptionId: "sub_1" });
    expect(await paceOf(t, id)).toEqual({ checkInterval: "15m", slowedFrom: "5m" });
    expect(await paceOf(t, product)).toEqual({ checkInterval: "15m", slowedFrom: "5m" });

    await t.mutation(internal.tiers.update, { userId: u, tier: "max", polarSubscriptionId: "sub_1" });
    expect(await paceOf(t, id)).toEqual({ checkInterval: "5m", slowedFrom: undefined });
    expect(await paceOf(t, product)).toEqual({ checkInterval: "5m", slowedFrom: undefined });
  });

  // Queued, so it can run after the plan has moved again. A refund in between
  // must not leave a free account on paid checks.
  it("reads the plan when it runs: a refund before then restores nothing", async () => {
    const t = harness();
    const { userId: u } = await signUp(t, "u@example.test");
    const id = await seedMonitor(t, u, "6h", { slowedFrom: "1h" });

    await t.mutation(internal.tiers.update, { userId: u, tier: "pro", polarSubscriptionId: "sub_1" });
    await t.mutation(internal.tiers.update, { userId: u, tier: "free", polarSubscriptionId: "sub_1" });

    expect(await paceOf(t, id)).toEqual({ checkInterval: "6h", slowedFrom: "1h" });
  });

  it("checks a restored monitor at its new pace from now, not after the slow wait", async () => {
    const t = harness();
    const { userId: u } = await signUp(t, "u@example.test");
    const id = await seedMonitor(t, u, "6h", { slowedFrom: "1h", nextCheckAt: NOW + 5 * HOUR });
    const paused = await seedMonitor(t, u, "6h", { slowedFrom: "1h", status: "paused" });

    await t.mutation(internal.tiers.update, { userId: u, tier: "pro", polarSubscriptionId: "sub_1" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect((await t.run((ctx) => ctx.db.get(id)))?.nextCheckAt).toBe(NOW + HOUR);
    // Paused has no next check. Restoring the pace must not start it.
    expect(await t.run((ctx) => ctx.db.get(paused))).toMatchObject({ checkInterval: "1h", status: "paused" });
    expect((await t.run((ctx) => ctx.db.get(paused)))?.nextCheckAt).toBeUndefined();
  });

  // The scheduler backs off a failing page. A faster plan is no reason to retry it sooner.
  it("keeps a failing monitor's backoff", async () => {
    const t = harness();
    const { userId: u } = await signUp(t, "u@example.test");
    const id = await seedMonitor(t, u, "6h", { slowedFrom: "1h", status: "error", nextCheckAt: NOW + 8 * HOUR });
    await t.mutation(internal.tiers.update, { userId: u, tier: "pro", polarSubscriptionId: "sub_1" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({ checkInterval: "1h", nextCheckAt: NOW + 8 * HOUR });
  });

  it("leaves a monitor that was never slowed alone", async () => {
    const t = harness();
    const { userId: u } = await signUp(t, "u@example.test");
    const id = await seedMonitor(t, u, "6h");
    await t.mutation(internal.tiers.update, { userId: u, tier: "pro", polarSubscriptionId: "sub_1" });
    expect(await paceOf(t, id)).toEqual({ checkInterval: "6h", slowedFrom: undefined });
  });

  it("after a Sprint pass", async () => {
    const t = harness();
    const { userId: u } = await signUp(t, "u@example.test");
    const id = await seedMonitor(t, u, "6h", { slowedFrom: "1h" });
    await t.mutation(internal.tiers.grantPass, { userId: u, tier: "sprint", days: 30, orderId: "order_1" });
    expect(await paceOf(t, id)).toEqual({ checkInterval: "1h", slowedFrom: undefined });
  });

  it("after a Sprint pass on a free account that already has a tier row", async () => {
    const t = harness();
    const { userId: u } = await signUp(t, "u@example.test");
    await seedTier(t, u, { tier: "free" });
    const id = await seedMonitor(t, u, "6h", { slowedFrom: "1h" });
    await t.mutation(internal.tiers.grantPass, { userId: u, tier: "sprint", days: 30, orderId: "order_1" });
    expect(await paceOf(t, id)).toEqual({ checkInterval: "1h", slowedFrom: undefined });
  });

  it("after an admin trial", async () => {
    const t = harness();
    const { userId } = await signUp(t, "trial@example.com");
    const id = await seedMonitor(t, userId, "6h", { slowedFrom: "1h" });
    await t.mutation(internal.admin.grantTrialByEmail, { emails: ["trial@example.com"], tier: "pro", days: 7 });
    expect(await paceOf(t, id)).toEqual({ checkInterval: "1h", slowedFrom: undefined });
  });

  it("after an admin trial on a lapsed one the sweep has not reached", async () => {
    const t = harness();
    const { userId } = await signUp(t, "trial@example.com");
    await seedTier(t, userId, { tier: "pro", grantUntil: NOW - 1, grantSource: "admin" });
    const id = await seedMonitor(t, userId, "6h", { slowedFrom: "1h" });
    await t.mutation(internal.admin.grantTrialByEmail, { emails: ["trial@example.com"], tier: "pro", days: 7 });
    expect(await paceOf(t, id)).toEqual({ checkInterval: "1h", slowedFrom: undefined });
  });

  it("after a trial moves from Pro to Max", async () => {
    const t = harness();
    const { userId } = await signUp(t, "trial@example.com");
    await seedTier(t, userId, { tier: "pro", grantUntil: NOW + DAY, grantSource: "admin" });
    const id = await seedMonitor(t, userId, "15m", { slowedFrom: "5m" });
    vi.spyOn(authComponent, "safeGetAuthUser").mockResolvedValue({ email: "admin@example.com" } as never);
    await t.mutation(api.admin.updateTrial, { userId, tier: "max", grantUntil: NOW + DAY });
    expect(await paceOf(t, id)).toEqual({ checkInterval: "5m", slowedFrom: undefined });
  });

  // A subscription replacing a lapsed grant the sweep never reached.
  it("after a subscription replaces a lapsed grant", async () => {
    const t = harness();
    const { userId: u } = await signUp(t, "u@example.test");
    await seedTier(t, u, { tier: "sprint", grantUntil: NOW - 1, grantSource: "pass" });
    const id = await seedMonitor(t, u, "6h", { slowedFrom: "1h" });
    await t.mutation(internal.tiers.update, { userId: u, tier: "pro", polarSubscriptionId: "sub_1" });
    expect(await paceOf(t, id)).toEqual({ checkInterval: "1h", slowedFrom: undefined });
  });
});

describe("an owner's own interval change", () => {
  it("clears what the monitor was slowed from, so a plan rise leaves their choice alone", async () => {
    const t = harness();
    const { as, userId } = await signUp(t, "a@example.test");
    const id = await seedMonitor(t, userId, "6h", { slowedFrom: "1h" });

    // A rename, or asking for a pace Free can't have, is not a new choice of interval.
    await as.mutation(api.monitors.update, { id, name: "Renamed" });
    await as.mutation(api.monitors.update, { id, checkInterval: "1h" });
    expect(await paceOf(t, id)).toEqual({ checkInterval: "6h", slowedFrom: "1h" });

    await as.mutation(api.monitors.update, { id, checkInterval: "24h" });
    expect(await paceOf(t, id)).toEqual({ checkInterval: "24h", slowedFrom: undefined });

    await t.mutation(internal.tiers.update, { userId, tier: "pro", polarSubscriptionId: "sub_1" });
    expect(await paceOf(t, id)).toEqual({ checkInterval: "24h", slowedFrom: undefined });
  });

  it("on a product clears it on the product and its monitors", async () => {
    const t = harness();
    const { as, userId } = await signUp(t, "a@example.test");
    const groupId = await seedProduct(t, userId, "6h", { slowedFrom: "1h" });
    const id = await seedMonitor(t, userId, "6h", { slowedFrom: "1h", groupId });
    const criteria = { id: groupId, alertOn: { backInStock: true }, notificationChannels: ["email" as const] };

    await as.mutation(api.monitorGroups.updateCriteria, { ...criteria, checkInterval: "6h" });
    expect(await paceOf(t, groupId)).toEqual({ checkInterval: "6h", slowedFrom: "1h" });
    expect(await paceOf(t, id)).toEqual({ checkInterval: "6h", slowedFrom: "1h" });

    await as.mutation(api.monitorGroups.updateCriteria, { ...criteria, checkInterval: "24h" });
    expect(await paceOf(t, groupId)).toEqual({ checkInterval: "24h", slowedFrom: undefined });
    expect(await paceOf(t, id)).toEqual({ checkInterval: "24h", slowedFrom: undefined });
  });
});

// A listing added to a slowed product must speed up with it, or the product
// page says hourly over a listing that checks every 6 hours.
describe("a slowed product", () => {
  it("passes what it was slowed from to a listing watched later", async () => {
    const t = harness();
    const { as, userId } = await signUp(t, "a@example.test");
    const url = "https://shop.test/xm5-other";
    const groupId = await seedProduct(t, userId, "6h", {
      slowedFrom: "1h",
      listings: [{ site: "shop.test", url, title: "XM5", label: "same", state: "suggested" }],
    });

    const { monitorId } = await as.mutation(api.monitorGroups.watchListing, { id: groupId, url });
    expect(await paceOf(t, monitorId)).toEqual({ checkInterval: "6h", slowedFrom: "1h" });

    await t.mutation(internal.tiers.update, { userId, tier: "pro", polarSubscriptionId: "sub_1" });
    expect(await paceOf(t, monitorId)).toEqual({ checkInterval: "1h", slowedFrom: undefined });
    expect(await paceOf(t, groupId)).toEqual({ checkInterval: "1h", slowedFrom: undefined });
  });

  it("is made from a slowed monitor and keeps what it was slowed from", async () => {
    const t = harness();
    const { as, userId } = await signUp(t, "a@example.test");
    const page = "https://www.argos.co.uk/product/123";
    const id = await seedMonitor(t, userId, "6h", {
      slowedFrom: "1h",
      url: page,
      schema: { items: [{ title: "Sony WH-1000XM5 Headphones", url: page }] },
      lastSeen: { inStock: false, price: 27999, currency: "GBP" },
    });

    const groupId = await as.mutation(api.monitorGroups.convertMonitor, { monitorId: id });
    expect(await paceOf(t, groupId)).toEqual({ checkInterval: "6h", slowedFrom: "1h" });
  });
});

// Free moved from hourly to 6-hourly before slowedFrom existed. Those monitors
// were all hourly: before the move Free offered 1h, 6h and 24h, and plans that
// had lapsed were already clamped to Free's fastest.
describe("backfillSlowedFrom", () => {
  // The move ran in a few seconds starting at FROM.
  const FROM = NOW - 3 * HOUR;
  const TO = FROM + 10_000;
  const window = { from: FROM, to: TO };

  /** Successful checks of a monitor, `every` apart, the latest `latest` before the move. */
  async function seedChecks(t: T, monitorId: Id<"monitors">, userId: string, count: number, every = HOUR, latest = HOUR - 60_000) {
    await t.run(async (ctx) => {
      for (let i = 0; i < count; i++) {
        await ctx.db.insert("scrapeLogs", {
          userId, monitorId, url: "https://shop.test/xm5", prompt: "x", status: "success", durationMs: 1, createdAt: FROM - latest - i * every,
        });
      }
    });
  }

  /** An hourly free monitor the move slowed, since checked at its new pace. */
  async function seedMoved(t: T, userId: string, fields: Partial<Doc<"monitors">> = {}) {
    const id = await seedMonitor(t, userId, "6h", { updatedAt: NOW - HOUR, ...fields });
    await seedChecks(t, id, userId, 6);
    return id;
  }

  it("is a dry run by default: it counts what it would mark and changes nothing", async () => {
    const t = harness();
    const a = await seedMoved(t, "free_1");
    await seedMoved(t, "free_1");
    await seedMoved(t, "free_2");

    expect(await t.action(internal.admin.backfillSlowedFrom, window)).toEqual({ dryRun: true, users: 2, monitors: 3 });
    expect(await paceOf(t, a)).toEqual({ checkInterval: "6h", slowedFrom: undefined });
  });

  it("marks monitors the move slowed, and their products, and nothing else", async () => {
    const t = harness();
    const groupId = await seedProduct(t, "free_1", "6h", { updatedAt: NOW - HOUR });
    const checkedHourly = await seedMoved(t, "free_1", { groupId });
    // Paused, so no checks: still stamped with the move's time.
    const pausedInWindow = await seedMonitor(t, "free_1", "6h", { status: "paused", updatedAt: FROM + 2_000 });
    // Chosen 6h: one check in the 6 hours before the move.
    const chosen6h = await seedMonitor(t, "free_1", "6h", { updatedAt: NOW - HOUR });
    await seedChecks(t, chosen6h, "free_1", 1, 6 * HOUR);
    const pausedBefore = await seedMonitor(t, "free_1", "6h", { status: "paused", updatedAt: FROM - 1 });
    const daily = await seedMonitor(t, "free_1", "24h", { updatedAt: FROM + 2_000 });
    // A paying owner who moved an hourly monitor to 6h themselves, untouched by
    // the move. A text since then rewrote their tier row, but not their plan.
    await seedTier(t, "payer", { tier: "pro", polarSubscriptionId: "sub_1", subscriptionModifiedAt: FROM - DAY, updatedAt: NOW });
    const payerEdit = await seedMoved(t, "payer");
    // The same for a Sprint pass bought before the move.
    await seedTier(t, "passHolder", { tier: "sprint", grantSource: "pass", grantUntil: FROM + 20 * DAY, updatedAt: NOW });
    const passEdit = await seedMoved(t, "passHolder");

    expect(await t.action(internal.admin.backfillSlowedFrom, { ...window, dryRun: false })).toEqual({
      dryRun: false, users: 1, monitors: 2,
    });
    expect(await paceOf(t, checkedHourly)).toEqual({ checkInterval: "6h", slowedFrom: "1h" });
    expect(await paceOf(t, pausedInWindow)).toEqual({ checkInterval: "6h", slowedFrom: "1h" });
    expect(await paceOf(t, groupId)).toEqual({ checkInterval: "6h", slowedFrom: "1h" });
    for (const id of [chosen6h, pausedBefore, payerEdit, passEdit]) {
      expect(await paceOf(t, id)).toEqual({ checkInterval: "6h", slowedFrom: undefined });
    }
    expect(await paceOf(t, daily)).toEqual({ checkInterval: "24h", slowedFrom: undefined });
  });

  // The email pointed at Sprint and Pro. Someone who bought after the move
  // and before this runs is the case the backfill exists for.
  it.each([
    { bought: "a Sprint pass", buy: (t: T, userId: string) => t.mutation(internal.tiers.grantPass, { userId, tier: "sprint", days: 30, orderId: "order_1" }) },
    {
      bought: "a Pro subscription",
      buy: (t: T, userId: string) => t.mutation(internal.tiers.update, { userId, tier: "pro", polarSubscriptionId: "sub_1", subscriptionModifiedAt: NOW }),
    },
  ])("restores a customer who has bought $bought since the move", async ({ buy }) => {
    const t = harness();
    const { userId } = await signUp(t, "buyer@example.test");
    await buy(t, userId);
    // The pass's own restore ran then, and found nothing to restore.
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const id = await seedMoved(t, userId);

    await t.action(internal.admin.backfillSlowedFrom, { ...window, dryRun: false });
    expect(await paceOf(t, id)).toEqual({ checkInterval: "1h", slowedFrom: undefined });
  });

  // Pins the threshold and the lookback: 3 successful checks inside the 6
  // hours before the move mark a monitor hourly, fewer do not.
  it.each([
    { checks: 3, latest: 60_000, marked: true },
    { checks: 2, latest: 60_000, marked: false },
    { checks: 3, latest: 4 * HOUR, marked: true },
    { checks: 3, latest: 4 * HOUR + 1, marked: false },
  ])("$checks hourly checks, the latest $latest ms before the move, mark it: $marked", async ({ checks, latest, marked }) => {
    const t = harness();
    const id = await seedMonitor(t, "free_1", "6h", { updatedAt: NOW - HOUR });
    await seedChecks(t, id, "free_1", checks, HOUR, latest);

    await t.action(internal.admin.backfillSlowedFrom, { ...window, dryRun: false });
    expect((await paceOf(t, id)).slowedFrom).toBe(marked ? "1h" : undefined);
  });

  it("finds nothing to do on a second run", async () => {
    const t = harness();
    const id = await seedMoved(t, "free_1");

    await t.action(internal.admin.backfillSlowedFrom, { ...window, dryRun: false });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const after = await t.run((ctx) => ctx.db.query("monitors").collect());

    expect(await t.action(internal.admin.backfillSlowedFrom, { ...window, dryRun: false })).toEqual({
      dryRun: false, users: 0, monitors: 0,
    });
    expect(await t.run((ctx) => ctx.db.query("monitors").collect())).toEqual(after);
    expect(await paceOf(t, id)).toEqual({ checkInterval: "6h", slowedFrom: "1h" });
  });
});
