/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import schema from "./schema";
import type { CheckInterval } from "./schema";
import { internal } from "./_generated/api";
import betterAuthSchema from "./betterAuth/schema";

const modules = import.meta.glob("./**/*.*s");
const betterAuthModules = import.meta.glob("./betterAuth/**/*.*s");

function setup() {
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  return t;
}

const NOW = 1_700_000_000_000;
const DAY = 86_400_000;

// A fixed clock, so grant windows can be asserted to the millisecond.
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

async function seedMonitor(t: ReturnType<typeof setup>, userId: string, checkInterval: CheckInterval) {
  await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId,
      name: checkInterval,
      url: "https://shop.test/laptops",
      prompt: "MacBook under £1000",
      status: "active",
      checkInterval,
      matchCount: 0,
      createdAt: NOW,
      updatedAt: NOW,
    }),
  );
}

async function intervalsOf(t: ReturnType<typeof setup>, userId: string) {
  const monitors = await t.run((ctx) =>
    ctx.db.query("monitors").withIndex("by_userId", (q) => q.eq("userId", userId)).collect(),
  );
  return monitors.map((m) => m.checkInterval);
}

async function tierOf(t: ReturnType<typeof setup>, userId: string) {
  return await t.run((ctx) => ctx.db.query("userTiers").withIndex("by_userId", (q) => q.eq("userId", userId)).unique());
}

/** The checkout_completed events this test has scheduled, as their properties. */
async function sales(t: ReturnType<typeof setup>) {
  const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  return jobs
    .filter((j) => j.name.includes("analytics") && (j.args[0] as { event: string }).event === "checkout_completed")
    .map((j) => (j.args[0] as { properties: Record<string, string> }).properties);
}

// The browser often never comes back from Polar's checkout, so a sale is only
// counted reliably here, on the webhook path. Without it PostHog never sees one.
test("a bought Sprint pass counts as one completed checkout, even if Polar redelivers it", async () => {
  const t = setup();
  const order = { userId: "user_1", tier: "sprint" as const, days: 30, orderId: "order_1" };
  await t.mutation(internal.tiers.grantPass, order);
  await t.mutation(internal.tiers.grantPass, order);
  expect(await sales(t)).toEqual([{ plan: "sprint", from: "free" }]);
});

test("a new subscription counts as one completed checkout, even if Polar redelivers it", async () => {
  const t = setup();
  const sub = { userId: "user_1", tier: "pro" as const, polarSubscriptionId: "sub_1" };
  await t.mutation(internal.tiers.update, sub);
  await t.mutation(internal.tiers.update, sub);
  expect(await sales(t)).toEqual([{ plan: "pro", from: "free" }]);
});

// Reconcile mutes the Telegram line because it sends its own summary. A sale
// it finds is still a sale whose webhook went missing, so it still counts.
test("a sale found by reconcile still counts", async () => {
  const t = setup();
  await t.mutation(internal.tiers.update, { userId: "user_1", tier: "max", polarSubscriptionId: "sub_1", silent: true });
  expect(await sales(t)).toEqual([{ plan: "max", from: "free" }]);
});

test("a subscription ending is not a sale", async () => {
  const t = setup();
  await t.mutation(internal.tiers.update, { userId: "user_1", tier: "pro", polarSubscriptionId: "sub_1" });
  await t.mutation(internal.tiers.update, { userId: "user_1", tier: "free", polarSubscriptionId: "sub_1" });
  expect(await sales(t)).toEqual([{ plan: "pro", from: "free" }]);
});

test("a downgrade is not a sale", async () => {
  const t = setup();
  await t.mutation(internal.tiers.update, { userId: "user_1", tier: "max", polarSubscriptionId: "sub_1" });
  await t.mutation(internal.tiers.update, { userId: "user_1", tier: "pro", polarSubscriptionId: "sub_1" });
  expect(await sales(t)).toEqual([{ plan: "max", from: "free" }]);
});

// Interval limits are checked when a monitor is written, never when it is
// checked. A plan that drops without slowing its monitors leaves them on the
// paid pace for ever: one month of Max bought 5-minute checks for life.
test.each([
  { from: "max", to: "free", fast: "5m", slowed: "1h" },
  { from: "max", to: "pro", fast: "5m", slowed: "15m" },
  { from: "pro", to: "free", fast: "15m", slowed: "1h" },
] as const)("a subscription dropping from $from to $to slows a $fast monitor to $slowed", async ({ from, to, fast, slowed }) => {
  const t = setup();
  await t.mutation(internal.tiers.update, { userId: "user_1", tier: from, polarSubscriptionId: "sub_1" });
  await seedMonitor(t, "user_1", fast);
  await seedMonitor(t, "user_1", "24h");
  // What Polar's subscription.revoked, or a plan change, sends.
  await t.mutation(internal.tiers.update, { userId: "user_1", tier: to, polarSubscriptionId: "sub_1" });
  expect(await intervalsOf(t, "user_1")).toEqual([slowed, "24h"]);
});

// The trial's daily sweep only slows rows whose grant it ends. A subscription
// that replaces the trial first clears the grant, so the sweep never sees it.
test.each([
  { trial: "live", grantUntil: NOW + 7 * DAY },
  { trial: "lapsed but not yet swept", grantUntil: NOW - 1 },
])("a Pro subscription replacing a $trial Max trial slows monitors to the Pro pace", async ({ grantUntil }) => {
  const t = setup();
  await t.run((ctx) =>
    ctx.db.insert("userTiers", { userId: "user_1", tier: "max", grantUntil, grantSource: "admin", updatedAt: NOW }),
  );
  await seedMonitor(t, "user_1", "5m");
  await t.mutation(internal.tiers.update, { userId: "user_1", tier: "pro", polarSubscriptionId: "sub_1" });
  expect(await intervalsOf(t, "user_1")).toEqual(["15m"]);
});

// The other side of the same rule: a customer must never lose pace they pay for.
test("an upgrade, or a redelivered event for the same plan, slows nothing", async () => {
  const t = setup();
  await t.mutation(internal.tiers.update, { userId: "user_1", tier: "pro", polarSubscriptionId: "sub_1" });
  await seedMonitor(t, "user_1", "15m");
  await t.mutation(internal.tiers.update, { userId: "user_1", tier: "max", polarSubscriptionId: "sub_1" });
  await seedMonitor(t, "user_1", "5m");
  await t.mutation(internal.tiers.update, { userId: "user_1", tier: "max", polarSubscriptionId: "sub_1" });
  expect(await intervalsOf(t, "user_1")).toEqual(["15m", "5m"]);
});

// Polar retries a revoke for days. One landing after the customer has bought a
// pass must not take away the pass, or the pace it paid for.
test("a late revoke leaves a pass bought since, and its pace, in place", async () => {
  const t = setup();
  const revoke = { userId: "user_1", tier: "free" as const, polarSubscriptionId: "sub_1" };
  await t.mutation(internal.tiers.update, { ...revoke, tier: "pro" });
  await t.mutation(internal.tiers.update, revoke);
  await t.mutation(internal.tiers.grantPass, { userId: "user_1", tier: "sprint", days: 30, orderId: "order_1" });
  await seedMonitor(t, "user_1", "15m");

  expect(await t.mutation(internal.tiers.update, revoke)).toBe(true);

  expect(await tierOf(t, "user_1")).toMatchObject({ tier: "sprint", grantUntil: NOW + 30 * DAY, grantSource: "pass" });
  expect(await intervalsOf(t, "user_1")).toEqual(["15m"]);
});

// A lapsed pass at 15 minutes on ten monitors is 960 checks a day, bought once.
test("a Sprint pass that runs out drops to free and to the free pace", async () => {
  const t = setup();
  await t.mutation(internal.tiers.grantPass, { userId: "user_1", tier: "sprint", days: 30, orderId: "order_1" });
  await seedMonitor(t, "user_1", "15m");

  vi.setSystemTime(NOW + 30 * DAY - 1);
  expect(await t.mutation(internal.admin.expireGrants, {})).toEqual({ expired: 0, slowed: 0 });
  expect(await intervalsOf(t, "user_1")).toEqual(["15m"]);

  vi.setSystemTime(NOW + 30 * DAY);
  expect(await t.mutation(internal.admin.expireGrants, {})).toEqual({ expired: 1, slowed: 1 });
  expect(await tierOf(t, "user_1")).toMatchObject({ tier: "free" });
  expect(await intervalsOf(t, "user_1")).toEqual(["1h"]);
});

// A Max trial that lapsed today is still unswept. A pass bought now makes the
// grant live again, so the sweep skips the row and 5-minute checks run on Sprint.
test("a pass bought on a lapsed Max trial slows monitors to the Sprint pace", async () => {
  const t = setup();
  await t.run((ctx) =>
    ctx.db.insert("userTiers", { userId: "user_1", tier: "max", grantUntil: NOW - 1, grantSource: "admin", updatedAt: NOW }),
  );
  await seedMonitor(t, "user_1", "5m");
  await t.mutation(internal.tiers.grantPass, { userId: "user_1", tier: "sprint", days: 30, orderId: "order_1" });
  expect(await tierOf(t, "user_1")).toMatchObject({ tier: "sprint", grantUntil: NOW + 30 * DAY });
  expect(await intervalsOf(t, "user_1")).toEqual(["15m"]);
});
