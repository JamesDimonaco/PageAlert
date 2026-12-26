/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import schema from "./schema";
import type { CheckInterval } from "./schema";
import { api, components, internal } from "./_generated/api";
import betterAuthSchema from "./betterAuth/schema";
import { SPRINT_DAYS } from "./betterAuth/auth";
import { DAILY_SCAN_LIMITS, SCAN_BURST_LIMIT, SCRAPE_COVER_MS } from "./tiers";

// convex-test returns null for an id the real database refuses to decode.
const UNDECODABLE_ID = "typed-by-hand";
vi.mock("./account", async (original) => {
  const actual = await original<typeof import("./account")>();
  const isLiveAccount: typeof actual.isLiveAccount = async (ctx, userId) => {
    if (userId === "typed-by-hand") throw new Error("Unable to decode ID");
    return actual.isLiveAccount(ctx, userId);
  };
  return { ...actual, isLiveAccount };
});

const modules = import.meta.glob("./**/*.*s");
const betterAuthModules = import.meta.glob("./betterAuth/**/*.*s");

function harness() {
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  return t;
}
type T = ReturnType<typeof harness>;

const NOW = 1_700_000_000_000;
const DAY = 86_400_000;

/** The customer each test bills. A real account, because a tier row is only ever written for one. */
let USER: string;

async function setup() {
  const t = harness();
  const user = (await t.mutation(components.betterAuth.adapter.create, {
    input: { model: "user", data: { name: "A Customer", email: "customer@example.com", emailVerified: true, createdAt: NOW, updatedAt: NOW } },
  })) as { _id: string };
  USER = user._id;
  return t;
}

// A fixed clock, so grant windows can be asserted to the millisecond.
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

async function seedMonitor(t: T, userId: string, checkInterval: CheckInterval, schema?: string) {
  await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId,
      name: checkInterval,
      url: "https://shop.test/laptops",
      prompt: "MacBook under £1000",
      status: "active",
      checkInterval,
      schema,
      matchCount: 0,
      createdAt: NOW,
      updatedAt: NOW,
    }),
  );
}

/** Rounds of slowing queued so far. Each is its own transaction, after the tier change. */
async function slowingRounds(t: T) {
  const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  return jobs.filter((j) => j.name === "admin:slowMonitors").length;
}

/** Each monitor's interval, once any slowing queued by a tier change has run. */
async function intervalsOf(t: T, userId: string) {
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const monitors = await t.run((ctx) =>
    ctx.db.query("monitors").withIndex("by_userId", (q) => q.eq("userId", userId)).collect(),
  );
  return monitors.map((m) => m.checkInterval);
}

async function tierOf(t: T, userId: string) {
  return await t.run((ctx) => ctx.db.query("userTiers").withIndex("by_userId", (q) => q.eq("userId", userId)).unique());
}

/** The Telegram lines this test has scheduled for the operator. */
async function operatorAlerts(t: T) {
  const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  return jobs.filter((j) => j.name.includes("notify")).map((j) => (j.args[0] as { text: string }).text);
}

/** The checkout_completed events this test has scheduled, as their properties. */
async function sales(t: T) {
  const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  return jobs
    .filter((j) => j.name.includes("analytics") && (j.args[0] as { event: string }).event === "checkout_completed")
    .map((j) => (j.args[0] as { properties: Record<string, string> }).properties);
}

// The browser often never comes back from Polar's checkout, so a sale is only
// counted reliably here, on the webhook path. Without it PostHog never sees one.
test("a bought Sprint pass counts as one completed checkout, even if Polar redelivers it", async () => {
  const t = await setup();
  const order = { userId: USER, tier: "sprint" as const, days: 30, orderId: "order_1" };
  await t.mutation(internal.tiers.grantPass, order);
  await t.mutation(internal.tiers.grantPass, order);
  expect(await sales(t)).toEqual([{ plan: "sprint", from: "free" }]);
});

test("a new subscription counts as one completed checkout, even if Polar redelivers it", async () => {
  const t = await setup();
  const sub = { userId: USER, tier: "pro" as const, polarSubscriptionId: "sub_1" };
  await t.mutation(internal.tiers.update, sub);
  await t.mutation(internal.tiers.update, sub);
  expect(await sales(t)).toEqual([{ plan: "pro", from: "free" }]);
});

// Reconcile mutes the Telegram line because it sends its own summary. A sale
// it finds is still a sale whose webhook went missing, so it still counts.
test("a sale found by reconcile still counts", async () => {
  const t = await setup();
  await t.mutation(internal.tiers.update, { userId: USER, tier: "max", polarSubscriptionId: "sub_1", silent: true });
  expect(await sales(t)).toEqual([{ plan: "max", from: "free" }]);
});

test("a subscription ending is not a sale", async () => {
  const t = await setup();
  await t.mutation(internal.tiers.update, { userId: USER, tier: "pro", polarSubscriptionId: "sub_1" });
  await t.mutation(internal.tiers.update, { userId: USER, tier: "free", polarSubscriptionId: "sub_1" });
  expect(await sales(t)).toEqual([{ plan: "pro", from: "free" }]);
});

test("a downgrade is not a sale", async () => {
  const t = await setup();
  await t.mutation(internal.tiers.update, { userId: USER, tier: "max", polarSubscriptionId: "sub_1" });
  await t.mutation(internal.tiers.update, { userId: USER, tier: "pro", polarSubscriptionId: "sub_1" });
  expect(await sales(t)).toEqual([{ plan: "max", from: "free" }]);
});

// Interval limits are checked when a monitor is written, never when it is
// checked. A plan that drops without slowing its monitors leaves them on the
// paid pace for ever: one month of Max bought 5-minute checks for life.
test.each([
  { from: "max", to: "free", fast: "5m", slowed: "6h" },
  { from: "max", to: "pro", fast: "5m", slowed: "15m" },
  { from: "pro", to: "free", fast: "15m", slowed: "6h" },
] as const)("a subscription dropping from $from to $to slows a $fast monitor to $slowed", async ({ from, to, fast, slowed }) => {
  const t = await setup();
  await t.mutation(internal.tiers.update, { userId: USER, tier: from, polarSubscriptionId: "sub_1" });
  await seedMonitor(t, USER, fast);
  await seedMonitor(t, USER, "24h");
  // What Polar's subscription.revoked sends. A plan change in the portal sends
  // only `updated`, which never lowers a plan, so Max to Pro gets here from a
  // later grant event for the same subscription.
  await t.mutation(internal.tiers.update, { userId: USER, tier: to, polarSubscriptionId: "sub_1" });
  expect(await intervalsOf(t, USER)).toEqual([slowed, "24h"]);
});

// A revoke used to read one row. Slowed inside it, an account with more
// monitors than one transaction may read would fail the revoke itself. Polar's
// retries would fail the same way, and the plan would never end.
test.each([
  { account: "six heavy monitors", count: 6, schema: "x".repeat(900_000) },
  { account: "1,001 monitors", count: 1001, schema: undefined },
])("a plan ending on an account with $account lands at once, and the slowing follows in two rounds", async ({ count, schema }) => {
  const t = await setup();
  await t.mutation(internal.tiers.update, { userId: USER, tier: "max", polarSubscriptionId: "sub_1" });
  for (let i = 0; i < count; i++) await seedMonitor(t, USER, "5m", schema);

  await t.mutation(internal.tiers.update, { userId: USER, tier: "free", polarSubscriptionId: "sub_1" });

  expect(await tierOf(t, USER)).toMatchObject({ tier: "free" });
  expect(await slowingRounds(t)).toBe(1);
  const stillFast = await t.run((ctx) => ctx.db.query("monitors").collect());
  expect(stillFast.filter((m) => m.checkInterval === "5m")).toHaveLength(count);

  expect(new Set(await intervalsOf(t, USER))).toEqual(new Set(["6h"]));
  expect(await slowingRounds(t)).toBe(2);
});

// Polar's events land in any order. A customer who has bought again before a
// queued round runs must keep the pace they now pay for.
test("slowing queued by a revoke does not touch a customer who has since bought Max", async () => {
  const t = await setup();
  await t.mutation(internal.tiers.update, { userId: USER, tier: "max", polarSubscriptionId: "sub_1" });
  await seedMonitor(t, USER, "5m");
  await t.mutation(internal.tiers.update, { userId: USER, tier: "free", polarSubscriptionId: "sub_1" });
  await t.mutation(internal.tiers.update, { userId: USER, tier: "max", polarSubscriptionId: "sub_2" });

  expect(await slowingRounds(t)).toBe(1);
  expect(await intervalsOf(t, USER)).toEqual(["5m"]);
});

// The trial's daily sweep only slows rows whose grant it ends. A subscription
// that replaces the trial first clears the grant, so the sweep never sees it.
test.each([
  { trial: "live", grantUntil: NOW + 7 * DAY },
  { trial: "lapsed but not yet swept", grantUntil: NOW - 1 },
])("a Pro subscription replacing a $trial Max trial slows monitors to the Pro pace", async ({ grantUntil }) => {
  const t = await setup();
  await t.run((ctx) =>
    ctx.db.insert("userTiers", { userId: USER, tier: "max", grantUntil, grantSource: "admin", updatedAt: NOW }),
  );
  await seedMonitor(t, USER, "5m");
  await t.mutation(internal.tiers.update, { userId: USER, tier: "pro", polarSubscriptionId: "sub_1" });
  expect(await intervalsOf(t, USER)).toEqual(["15m"]);
});

// The other side of the same rule: a customer must never lose pace they pay for.
test("an upgrade, or a redelivered event for the same plan, slows nothing", async () => {
  const t = await setup();
  await t.mutation(internal.tiers.update, { userId: USER, tier: "pro", polarSubscriptionId: "sub_1" });
  await seedMonitor(t, USER, "15m");
  await t.mutation(internal.tiers.update, { userId: USER, tier: "max", polarSubscriptionId: "sub_1" });
  await seedMonitor(t, USER, "5m");
  await t.mutation(internal.tiers.update, { userId: USER, tier: "max", polarSubscriptionId: "sub_1" });
  expect(await intervalsOf(t, USER)).toEqual(["15m", "5m"]);
});

// Polar retries a revoke for days. One landing after the customer has bought a
// pass must not take away the pass, or the pace it paid for.
test("a late revoke leaves a pass bought since, and its pace, in place", async () => {
  const t = await setup();
  const revoke = { userId: USER, tier: "free" as const, polarSubscriptionId: "sub_1" };
  await t.mutation(internal.tiers.update, { ...revoke, tier: "pro" });
  await t.mutation(internal.tiers.update, revoke);
  await t.mutation(internal.tiers.grantPass, { userId: USER, tier: "sprint", days: 30, orderId: "order_1" });
  await seedMonitor(t, USER, "15m");

  expect(await t.mutation(internal.tiers.update, revoke)).toBe(true);

  expect(await tierOf(t, USER)).toMatchObject({ tier: "sprint", grantUntil: NOW + 30 * DAY, grantSource: "pass" });
  expect(await intervalsOf(t, USER)).toEqual(["15m"]);
});

// A lapsed pass at 15 minutes on ten monitors is 960 checks a day, bought once.
test("a Sprint pass that runs out drops to free and to the free pace", async () => {
  const t = await setup();
  await t.mutation(internal.tiers.grantPass, { userId: USER, tier: "sprint", days: 30, orderId: "order_1" });
  await seedMonitor(t, USER, "15m");

  vi.setSystemTime(NOW + 30 * DAY - 1);
  expect(await t.mutation(internal.admin.expireGrants, {})).toEqual({ expired: 0, slowed: 0 });
  expect(await intervalsOf(t, USER)).toEqual(["15m"]);

  vi.setSystemTime(NOW + 30 * DAY);
  expect(await t.mutation(internal.admin.expireGrants, {})).toEqual({ expired: 1, slowed: 1 });
  expect(await tierOf(t, USER)).toMatchObject({ tier: "free" });
  expect(await intervalsOf(t, USER)).toEqual(["6h"]);
});

// A Max trial that lapsed today is still unswept. A pass bought now makes the
// grant live again, so the sweep skips the row and 5-minute checks run on Sprint.
test("a pass bought on a lapsed Max trial slows monitors to the Sprint pace", async () => {
  const t = await setup();
  await t.run((ctx) =>
    ctx.db.insert("userTiers", { userId: USER, tier: "max", grantUntil: NOW - 1, grantSource: "admin", updatedAt: NOW }),
  );
  await seedMonitor(t, USER, "5m");
  await t.mutation(internal.tiers.grantPass, { userId: USER, tier: "sprint", days: 30, orderId: "order_1" });
  expect(await tierOf(t, USER)).toMatchObject({ tier: "sprint", grantUntil: NOW + 30 * DAY });
  expect(await intervalsOf(t, USER)).toEqual(["15m"]);
});

// ---- Out-of-order and redelivered Polar events ----
//
// Polar retries a failed delivery up to ten times with backoff, so events land
// late and out of order. subscriptionModifiedAt is Polar's own clock.

const SUB = { get userId() { return USER; }, polarSubscriptionId: "sub_1" };
const PERIOD_END = NOW + 20 * DAY;

// A replayed `active` landing after the revoke would hand a churned customer
// their plan back for nothing.
test("an older subscription event cannot undo a newer revoke", async () => {
  const t = await setup();
  await t.mutation(internal.tiers.update, { ...SUB, tier: "pro", subscriptionModifiedAt: 100 });
  await t.mutation(internal.tiers.update, { ...SUB, tier: "free", subscriptionModifiedAt: 300 });

  expect(await t.mutation(internal.tiers.update, { ...SUB, tier: "pro", subscriptionModifiedAt: 200 })).toBe(false);

  expect(await tierOf(t, USER)).toMatchObject({ tier: "free", subscriptionModifiedAt: 300 });
});

// A replayed `created` predates the cancellation and says "not cancelling".
// Applied, the customer is never told when their access stops.
test("an older event cannot clear a newer cancellation", async () => {
  const t = await setup();
  await t.mutation(internal.tiers.update, { ...SUB, tier: "pro", subscriptionModifiedAt: 100 });
  await t.mutation(internal.tiers.markCancelled, { ...SUB, periodEnd: PERIOD_END, subscriptionModifiedAt: 300 });

  expect(await t.mutation(internal.tiers.clearCancellation, { ...SUB, subscriptionModifiedAt: 200 })).toBe(false);

  expect(await tierOf(t, USER)).toMatchObject({ tier: "pro", cancelledAt: NOW, periodEnd: PERIOD_END });
});

// The reverse: a replayed cancel after the customer chose to stay would tell a
// paying customer their plan is ending.
test("an older cancel cannot re-cancel a subscription the customer has kept", async () => {
  const t = await setup();
  await t.mutation(internal.tiers.update, { ...SUB, tier: "pro", subscriptionModifiedAt: 100 });
  const cancel = { ...SUB, periodEnd: PERIOD_END, subscriptionModifiedAt: 200 };
  await t.mutation(internal.tiers.markCancelled, cancel);
  await t.mutation(internal.tiers.clearCancellation, { ...SUB, subscriptionModifiedAt: 300 });

  expect(await t.mutation(internal.tiers.markCancelled, cancel)).toBe(false);

  const row = await tierOf(t, USER);
  expect(row?.cancelledAt).toBeUndefined();
  expect(row?.periodEnd).toBeUndefined();
});

// Cancel, uncancel, cancel again. The second cancel changes nothing on the
// row, but it is the newest event, so the delayed uncancel must lose to it.
test("a repeated cancel still outranks an uncancel sent before it", async () => {
  const t = await setup();
  await t.mutation(internal.tiers.update, { ...SUB, tier: "pro", subscriptionModifiedAt: 100 });
  await t.mutation(internal.tiers.markCancelled, { ...SUB, periodEnd: PERIOD_END, subscriptionModifiedAt: 200 });
  expect(
    await t.mutation(internal.tiers.markCancelled, { ...SUB, periodEnd: PERIOD_END, subscriptionModifiedAt: 400 }),
  ).toBe("unchanged");

  expect(await t.mutation(internal.tiers.clearCancellation, { ...SUB, subscriptionModifiedAt: 300 })).toBe(false);

  expect(await tierOf(t, USER)).toMatchObject({ cancelledAt: NOW, periodEnd: PERIOD_END });
});

// Polar sends `updated` and `active` for a subscription that is already
// cancelling. Each one used to wipe the end date the customer was shown.
test("a grant event for a cancelling subscription keeps its end date", async () => {
  const t = await setup();
  await t.mutation(internal.tiers.update, { ...SUB, tier: "pro", subscriptionModifiedAt: 100 });
  await t.mutation(internal.tiers.markCancelled, { ...SUB, periodEnd: PERIOD_END, subscriptionModifiedAt: 200 });

  expect(await t.mutation(internal.tiers.update, { ...SUB, tier: "pro", subscriptionModifiedAt: 200 })).toBe(true);

  expect(await tierOf(t, USER)).toMatchObject({ tier: "pro", cancelledAt: NOW, periodEnd: PERIOD_END });
});

// A customer who cancels and subscribes again holds a new subscription id.
// Polar's retried revoke for the old one must not drop them while they pay.
test("a revoke for a subscription the customer has replaced is refused", async () => {
  const t = await setup();
  await t.mutation(internal.tiers.update, { userId: USER, tier: "pro", polarSubscriptionId: "sub_old" });
  await t.mutation(internal.tiers.update, { userId: USER, tier: "pro", polarSubscriptionId: "sub_live" });

  expect(await t.mutation(internal.tiers.update, { userId: USER, tier: "free", polarSubscriptionId: "sub_old" })).toBe(false);
  expect(await tierOf(t, USER)).toMatchObject({ tier: "pro", polarSubscriptionId: "sub_live" });

  // The live subscription's own revoke still lands.
  expect(await t.mutation(internal.tiers.update, { userId: USER, tier: "free", polarSubscriptionId: "sub_live" })).toBe(true);
  expect(await tierOf(t, USER)).toMatchObject({ tier: "free" });
});

// Left on the row, the old subscription's stamp would call every event of the
// new one stale: its revoke is dropped and a churned customer keeps Max.
test("a new subscription is not judged by the old one's clock", async () => {
  const t = await setup();
  await t.mutation(internal.tiers.update, { userId: USER, tier: "pro", polarSubscriptionId: "sub_old", subscriptionModifiedAt: 500 });
  await t.mutation(internal.tiers.update, { userId: USER, tier: "max", polarSubscriptionId: "sub_new" });
  expect((await tierOf(t, USER))?.subscriptionModifiedAt).toBeUndefined();

  expect(
    await t.mutation(internal.tiers.update, { userId: USER, tier: "free", polarSubscriptionId: "sub_new", subscriptionModifiedAt: 200 }),
  ).toBe(true);
  expect(await tierOf(t, USER)).toMatchObject({ tier: "free" });
});

// A cancellation belongs to the subscription that raised it. Crossed over, a
// paying customer is told they are leaving, or a leaving one that they stay.
test("a cancel or uncancel for another subscription leaves this one alone", async () => {
  const t = await setup();
  await t.mutation(internal.tiers.update, { userId: USER, tier: "pro", polarSubscriptionId: "sub_live" });

  expect(
    await t.mutation(internal.tiers.markCancelled, { userId: USER, polarSubscriptionId: "sub_old", periodEnd: PERIOD_END }),
  ).toBe(false);
  expect((await tierOf(t, USER))?.cancelledAt).toBeUndefined();

  await t.mutation(internal.tiers.markCancelled, { userId: USER, polarSubscriptionId: "sub_live", periodEnd: PERIOD_END });
  expect(await t.mutation(internal.tiers.clearCancellation, { userId: USER, polarSubscriptionId: "sub_old" })).toBe(false);
  expect(await tierOf(t, USER)).toMatchObject({ cancelledAt: NOW, periodEnd: PERIOD_END });
});

// ---- The Sprint pass ----

const PASS = { get userId() { return USER; }, tier: "sprint" as const, days: SPRINT_DAYS };

// grantUntil on a subscriber's row would drop them to free 30 days later while
// they still pay. The pass money is taken, so a person has to refund it.
test("a pass bought on top of a live subscription is refused and flagged for a refund", async () => {
  const t = await setup();
  await t.mutation(internal.tiers.update, { ...SUB, tier: "pro" });

  await t.mutation(internal.tiers.grantPass, { ...PASS, orderId: "order_1" });

  const row = await tierOf(t, USER);
  expect(row).toMatchObject({ tier: "pro", polarSubscriptionId: "sub_1" });
  expect(row?.grantUntil).toBeUndefined();
  expect(row?.grantSource).toBeUndefined();
  expect(await operatorAlerts(t)).toContainEqual(expect.stringMatching(/REFUND NEEDED.*order_1/));
  expect(await sales(t)).toEqual([{ plan: "pro", from: "free" }]);
});

// The pass is sold as 30 days. Two in a month must buy two months, and Polar
// redelivering one order must not buy a second.
test("a pass lasts 30 days, a second adds 30 more, and a redelivered order adds none", async () => {
  const t = await setup();
  await t.mutation(internal.tiers.grantPass, { ...PASS, orderId: "order_1" });
  expect(await tierOf(t, USER)).toMatchObject({ tier: "sprint", grantUntil: NOW + 30 * DAY, grantSource: "pass" });

  await t.mutation(internal.tiers.grantPass, { ...PASS, orderId: "order_1" });
  expect((await tierOf(t, USER))?.grantUntil).toBe(NOW + 30 * DAY);

  await t.mutation(internal.tiers.grantPass, { ...PASS, orderId: "order_2" });
  expect((await tierOf(t, USER))?.grantUntil).toBe(NOW + 60 * DAY);
});

// Extending from the old end date would sell 30 days and deliver 20.
test("a pass bought after the last one ran out starts today", async () => {
  const t = await setup();
  await t.mutation(internal.tiers.grantPass, { ...PASS, orderId: "order_1" });
  vi.setSystemTime(NOW + 40 * DAY);

  await t.mutation(internal.tiers.grantPass, { ...PASS, orderId: "order_2" });

  expect(await tierOf(t, USER)).toMatchObject({ tier: "sprint", grantUntil: NOW + 70 * DAY });
});

// ---- Scans ----

const TODAY = new Date(NOW).toISOString().slice(0, 10);

async function seedUser(t: T) {
  const user = (await t.mutation(components.betterAuth.adapter.create, {
    input: { model: "user", data: { name: "A Person", email: "a@example.com", emailVerified: true, createdAt: NOW, updatedAt: NOW } },
  })) as { _id: string };
  return { userId: user._id, as: t.withIdentity({ subject: user._id }) };
}

// Every scan is a paid scrape and model call. These are the daily budgets the plans are sold with.
test.each([
  ["free", 10],
  ["sprint", 40],
  ["pro", 100],
  ["max", 1000],
] as const)("the %s plan allows %i scans a day and refuses the next", async (tier, limit) => {
  const t = await setup();
  const { userId, as } = await seedUser(t);
  await t.run((ctx) =>
    ctx.db.insert("userTiers", { userId, tier, dailyScans: limit - 1, dailyScansDate: TODAY, updatedAt: NOW }),
  );

  expect(DAILY_SCAN_LIMITS[tier]).toBe(limit);
  expect(await as.mutation(api.tiers.startScan, {})).toEqual({ success: true, remaining: 0, limit });
  expect(await as.mutation(api.tiers.startScan, {})).toEqual({
    success: false,
    remaining: 0,
    limit,
    error: `You have used all ${limit} of today's scans. Try again after midnight UTC. Automatic checks keep running.`,
  });
  expect((await tierOf(t, userId))?.dailyScans).toBe(limit);
});

// No cron resets the count. A stale date must read as zero, or a user who
// spends one day's budget is locked out for good.
test("yesterday's scans do not count against today", async () => {
  const t = await setup();
  const { userId, as } = await seedUser(t);
  const yesterday = new Date(NOW - DAY).toISOString().slice(0, 10);
  await t.run((ctx) =>
    ctx.db.insert("userTiers", { userId, tier: "free", dailyScans: 10, dailyScansDate: yesterday, updatedAt: NOW }),
  );

  expect(await as.mutation(api.tiers.startScan, {})).toEqual({ success: true, remaining: 9, limit: 10 });
  expect(await tierOf(t, userId)).toMatchObject({ dailyScans: 1, dailyScansDate: TODAY });
});

// The row still says max until the daily sweep. The budget must not.
test("a lapsed grant gets the free scan budget", async () => {
  const t = await setup();
  const { userId, as } = await seedUser(t);
  await t.run((ctx) =>
    ctx.db.insert("userTiers", {
      userId, tier: "max", grantUntil: NOW - 1, grantSource: "pass", dailyScans: 10, dailyScansDate: TODAY, updatedAt: NOW,
    }),
  );

  expect(await as.mutation(api.tiers.startScan, {})).toMatchObject({ success: false, remaining: 0, limit: 10 });
});

const MINUTE = 60_000;

async function scansUsed(t: T, userId: string) {
  const row = await tierOf(t, userId);
  return row?.dailyScansDate === TODAY ? (row.dailyScans ?? 0) : 0;
}

// The count starts with no row at all, which is every new signup.
test("a free user's 11th scan of the day is refused", async () => {
  const t = await setup();
  const { userId, as } = await seedUser(t);

  for (let scan = 1; scan <= DAILY_SCAN_LIMITS.free; scan++) {
    expect(await as.mutation(api.tiers.startScan, {})).toMatchObject({ success: true, remaining: 10 - scan });
    vi.setSystemTime(Date.now() + MINUTE);
  }

  expect(await as.mutation(api.tiers.startScan, {})).toMatchObject({ success: false, remaining: 0 });
  expect(await scansUsed(t, userId)).toBe(10);
  expect(await as.query(api.tiers.canScan, {})).toEqual({ canScan: false, remaining: 0, limit: 10 });
});

// Both requests read "one left". Only one may take it.
test("two scans started at once on the last scan of the day cannot both pass", async () => {
  const t = await setup();
  const { userId, as } = await seedUser(t);
  await t.run((ctx) => ctx.db.insert("userTiers", { userId, tier: "free", dailyScans: 9, dailyScansDate: TODAY, updatedAt: NOW }));

  const results = await Promise.all([as.mutation(api.tiers.startScan, {}), as.mutation(api.tiers.startScan, {})]);

  expect(results.map((r) => r.success).sort()).toEqual([false, true]);
  expect(await scansUsed(t, userId)).toBe(10);
});

// A suspended account must cost nothing, and its count must not move.
test("a banned user is refused a scan and nothing is spent", async () => {
  const t = await setup();
  const { userId, as } = await seedUser(t);
  await t.run((ctx) => ctx.db.insert("bannedUsers", { userId, email: "a@example.com", bannedBy: "admin@example.com", bannedAt: NOW }));

  for (const step of [undefined, "scrape", "extractScraped"] as const) {
    await expect(as.mutation(api.tiers.startScan, { step })).rejects.toThrow(/suspended/);
  }
  expect(await tierOf(t, userId)).toBeNull();
});

// The first scan is two requests: fetch the page, then read its text.
test("a first scan's scrape and the extract of its text cost one scan between them", async () => {
  const t = await setup();
  const { userId, as } = await seedUser(t);

  expect(await as.mutation(api.tiers.startScan, { step: "scrape" })).toMatchObject({ success: true, remaining: 9 });
  expect(await as.mutation(api.tiers.startScan, { step: "extractScraped" })).toMatchObject({ success: true, remaining: 9 });

  expect(await scansUsed(t, userId)).toBe(1);
});

// Text the caller supplies skips the scrape and goes straight to the model,
// so with no paid scrape behind it, it is a scan like any other.
test("text sent with no scrape behind it is charged, and refused once the budget is spent", async () => {
  const t = await setup();
  const { userId, as } = await seedUser(t);
  await t.run((ctx) => ctx.db.insert("userTiers", { userId, tier: "free", dailyScans: 9, dailyScansDate: TODAY, updatedAt: NOW }));

  expect(await as.mutation(api.tiers.startScan, { step: "extractScraped" })).toMatchObject({ success: true, remaining: 0 });
  expect(await as.mutation(api.tiers.startScan, { step: "extractScraped" })).toMatchObject({ success: false });
  expect(await scansUsed(t, userId)).toBe(10);
});

test("one scrape covers one extract, not every extract after it", async () => {
  const t = await setup();
  const { userId, as } = await seedUser(t);

  await as.mutation(api.tiers.startScan, { step: "scrape" });
  await as.mutation(api.tiers.startScan, { step: "extractScraped" });
  await as.mutation(api.tiers.startScan, { step: "extractScraped" });

  expect(await scansUsed(t, userId)).toBe(2);
});

test("a scrape covers the extract of its text for five minutes", async () => {
  const t = await setup();
  const { userId, as } = await seedUser(t);

  await as.mutation(api.tiers.startScan, { step: "scrape" });
  vi.setSystemTime(NOW + SCRAPE_COVER_MS - 1);
  await as.mutation(api.tiers.startScan, { step: "extractScraped" });
  expect(await scansUsed(t, userId)).toBe(1);

  await as.mutation(api.tiers.startScan, { step: "scrape" });
  vi.setSystemTime(Date.now() + SCRAPE_COVER_MS);
  await as.mutation(api.tiers.startScan, { step: "extractScraped" });
  expect(await scansUsed(t, userId)).toBe(3);
  expect(SCRAPE_COVER_MS).toBe(5 * MINUTE);
});

// A first scan started on the day's last scan, or the minute's, must still finish.
test("the extract a scrape paid for passes with the day's budget and the minute's both spent", async () => {
  const t = await setup();
  const { userId, as } = await seedUser(t);
  await t.run((ctx) => ctx.db.insert("userTiers", { userId, tier: "free", dailyScans: 0, dailyScansDate: TODAY, updatedAt: NOW }));

  for (let i = 0; i < SCAN_BURST_LIMIT - 1; i++) await as.mutation(api.tiers.startScan, {});
  expect(await as.mutation(api.tiers.startScan, { step: "scrape" })).toMatchObject({ success: true, remaining: 0 });
  expect(await as.mutation(api.tiers.startScan, {})).toMatchObject({ success: false });

  expect(await as.mutation(api.tiers.startScan, { step: "extractScraped" })).toMatchObject({ success: true, remaining: 0 });
  expect(await scansUsed(t, userId)).toBe(10);
});

// Max has 1,000 scans a day. Without this they could all start in one minute.
test("one account can start 10 scans in a minute, and the 11th waits for the next", async () => {
  const t = await setup();
  const { userId, as } = await seedUser(t);
  await t.run((ctx) => ctx.db.insert("userTiers", { userId, tier: "max", updatedAt: NOW }));
  // The top of a minute, so the whole minute is ahead.
  const minuteStart = Math.ceil(NOW / MINUTE) * MINUTE;
  vi.setSystemTime(minuteStart);

  for (let i = 0; i < 10; i++) expect((await as.mutation(api.tiers.startScan, {})).success).toBe(true);
  vi.setSystemTime(minuteStart + MINUTE - 1);
  expect(await as.mutation(api.tiers.startScan, {})).toEqual({
    success: false,
    remaining: 990,
    limit: 1000,
    error: "Scan limit reached: 10 a minute. Try again in a minute.",
  });
  expect(await scansUsed(t, userId)).toBe(10);
  expect(SCAN_BURST_LIMIT).toBe(10);

  vi.setSystemTime(minuteStart + MINUTE);
  expect(await as.mutation(api.tiers.startScan, {})).toMatchObject({ success: true, remaining: 989 });
});

// ---- After the account is gone ----
//
// Deleting an account revokes its subscription, and Polar answers with
// `subscription.revoked` after the rows are swept. A late `order.paid` or
// `active` can follow. None of them may write a tier row for a user who no
// longer exists: nothing would ever delete it again.

async function deleteTheAccount(t: T) {
  await t.withIdentity({ subject: USER, email: "customer@example.com" }).mutation(api.account.deleteAccount, {});
}

async function tierRows(t: T) {
  return await t.run((ctx) => ctx.db.query("userTiers").collect());
}

test("a late revoke or cancel for a deleted account writes no tier row and no alert", async () => {
  const t = await setup();
  await deleteTheAccount(t);

  await t.mutation(internal.tiers.update, { ...SUB, tier: "free" });
  await t.mutation(internal.tiers.markCancelled, { ...SUB, periodEnd: PERIOD_END });
  await t.mutation(internal.tiers.clearCancellation, { ...SUB });

  expect(await tierRows(t)).toEqual([]);
  // Polar sends the revoke after every deletion that worked, so it is not news.
  expect((await operatorAlerts(t)).filter((text) => text.includes("no account"))).toEqual([]);
});

test("a late paid subscription event for a deleted account writes no row and tells the operator", async () => {
  const t = await setup();
  await deleteTheAccount(t);

  expect(await t.mutation(internal.tiers.update, { ...SUB, tier: "pro" })).toBe(false);

  expect(await tierRows(t)).toEqual([]);
  expect(await operatorAlerts(t)).toContainEqual(expect.stringMatching(new RegExp(`no account.*${USER}.*sub_1`)));
});

test("a pass paid for after the account was deleted writes no row and is flagged for a refund", async () => {
  const t = await setup();
  await deleteTheAccount(t);

  await t.mutation(internal.tiers.grantPass, { ...PASS, orderId: "order_late" });

  expect(await tierRows(t)).toEqual([]);
  expect(await operatorAlerts(t)).toContainEqual(expect.stringMatching(/REFUND NEEDED.*no account.*order_late/));
});

// A big account is swept over several rounds, so its tier row can outlive it
// by a few seconds. Money that lands then must not vanish with the row.
test("a pass or a subscription that lands while the tier row waits to be swept is not applied, and the operator is told", async () => {
  const t = await setup();
  await deleteTheAccount(t);
  await t.run((ctx) => ctx.db.insert("userTiers", { userId: USER, tier: "free", updatedAt: NOW }));

  await t.mutation(internal.tiers.grantPass, { ...PASS, orderId: "order_late" });
  expect(await t.mutation(internal.tiers.update, { ...SUB, tier: "pro" })).toBe(false);

  expect(await tierRows(t)).toMatchObject([{ tier: "free" }]);
  const alerts = await operatorAlerts(t);
  expect(alerts).toContainEqual(expect.stringMatching(/REFUND NEEDED.*no account.*order_late/));
  expect(alerts).toContainEqual(expect.stringMatching(new RegExp(`Polar says pro for no account ${USER}`)));
});

/** Runs a live reconcile against a Polar that bills a Pro subscription to each user, and returns what it told the operator. */
async function reconcilePros(t: T, userIds: string[]) {
  vi.stubEnv("POLAR_ACCESS_TOKEN", "polar_test");
  vi.stubEnv("POLAR_PRO_PRODUCT_ID", "prod_pro");
  vi.stubEnv("POLAR_MAX_PRODUCT_ID", "prod_max");
  vi.stubEnv("BILLING_RECONCILE_ENABLED", "true");
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "tg");
  vi.stubEnv("ADMIN_TELEGRAM_CHAT_ID", "1");
  const telegram: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("api.telegram.org")) {
      telegram.push((JSON.parse(String(init?.body)) as { text: string }).text);
      return Response.json({ ok: true });
    }
    return Response.json({
      items: userIds.map((id, i) => ({
        id: `sub_${i + 1}`, status: "active", product_id: "prod_pro", customer_id: `cus_${i + 1}`, customer: { external_id: id },
      })),
      pagination: { max_page: 1 },
    });
  }));
  try {
    await t.action(internal.tiers.reconcile, {});
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
  return telegram.join("\n");
}

// Reconcile grants what Polar bills. For a user who is gone, that grant would
// recreate the row the deletion removed; what the operator needs is to hear
// that Polar is still billing someone with no account.
test("reconcile writes no row for a Polar subscriber with no account, and reports them", async () => {
  const t = await setup();
  await deleteTheAccount(t);

  const report = await reconcilePros(t, [USER]);

  expect(await tierRows(t)).toEqual([]);
  expect(report).toMatch(new RegExp(`no account ${USER}: Polar bills pro \\(sub sub_1, customer cus_1\\)`));
});

// Convex throws when it looks up an id it cannot decode, such as one typed
// into Polar by hand. That one customer must not stop everyone else's repair.
test("reconcile still repairs the other customers when one has an id that is not ours", async () => {
  const t = await setup();

  const report = await reconcilePros(t, [UNDECODABLE_ID, USER]);

  expect(await tierRows(t)).toMatchObject([{ userId: USER, tier: "pro" }]);
  expect(report).toMatch(new RegExp(`no account ${UNDECODABLE_ID}`));
});
