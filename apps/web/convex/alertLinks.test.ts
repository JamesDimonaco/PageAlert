/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import schema from "./schema";
import { api, components, internal } from "./_generated/api";
import betterAuthSchema from "./betterAuth/schema";
import type { Doc } from "./_generated/dataModel";

const modules = import.meta.glob("./**/*.*s");
const betterAuthModules = import.meta.glob("./betterAuth/**/*.*s");

const NOW = Date.UTC(2026, 11, 26, 12);
const DAY = 24 * 60 * 60 * 1000;
const PAGE = "https://shop.test/ram";

/** Every request the alert channels made, by the service it went to. */
let sent: { url: string; body: Record<string, unknown> }[];
const to = (host: string) => sent.filter((s) => s.url.includes(host)).map((s) => JSON.stringify(s.body));
const emails = () => sent.filter((s) => s.url.includes("resend.com")).map((s) => s.body as { html: string; text: string });

let candidates: Record<string, unknown>[];

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "bot");
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  sent = [];
  candidates = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/api/quick-check")) {
      return Response.json({ accessible: true, contentHash: "page-1", candidates, totalEntries: candidates.length });
    }
    if (url.endsWith("/api/score")) {
      return Response.json({ scored: candidates.map((c) => ({ ...c, matchScore: 95, matchReason: "" })) });
    }
    sent.push({ url, body: init?.body ? JSON.parse(String(init.body)) : {} });
    return Response.json({ id: "re_1" });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function setup() {
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const user = (await t.mutation(components.betterAuth.adapter.create, {
    input: { model: "user", data: { name: "A", email: "a@example.com", emailVerified: true, createdAt: 0, updatedAt: 0 } },
  })) as { _id: string };
  return { t, userId: user._id };
}
type T = Awaited<ReturnType<typeof setup>>["t"];

const addMonitor = (t: T, userId: string, extra: Partial<Doc<"monitors">> = {}) =>
  t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId, userEmail: "a@example.com", name: "RAM", url: PAGE, prompt: "ddr5", status: "active", checkInterval: "6h",
      matchCount: 0, lastAiExtractAt: NOW, nextCheckAt: 0, checkCount: 1, createdAt: NOW - 60 * DAY, updatedAt: NOW,
      candidateKeys: ["https://shop.test/seen-before"], schema: { items: [], matchConditions: { mustInclude: ["ddr5"] } }, ...extra,
    })
  );

const stockAlert = (t: T, monitorId: Doc<"monitors">["_id"]) =>
  t.action(internal.scheduler.sendProductAlert, { monitorId, alert: { kind: "stock" } });

const storedAlert = async (t: T) => (await t.run((ctx) => ctx.db.query("sentAlerts").collect()))[0]!;

async function jobs(t: T, name: string): Promise<Record<string, unknown>[]> {
  const all = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  return all.filter((j) => j.name === name).map((j) => (j.args as [Record<string, unknown>])[0]!);
}
const clicked = async (t: T) =>
  (await jobs(t, "analytics:capture")).filter((a) => a.event === "alert_clicked").map((a) => a.properties);

// Links that skip us are why someone who buys from every alert looks the same
// as someone who never opens one.
const firstScan = (t: T, monitorId: Doc<"monitors">["_id"]) =>
  t.action(internal.monitors.sendInitialScanNotifications, { monitorId, matchCount: 2, totalItems: 9 });

test.each([["a stock", stockAlert], ["a first scan", firstScan]])("%s alert links through PageAlert on every channel that linked to the shop", async (_name, alert) => {
  const { t, userId } = await setup();
  const monitorId = await addMonitor(t, userId);
  await t.run(async (ctx) => {
    await ctx.db.insert("notificationSettings", { userId, channel: "telegram", enabled: true, target: "1" });
    await ctx.db.insert("notificationSettings", { userId, channel: "discord", enabled: true, target: "https://discord.com/api/webhooks/1/a" });
  });
  await alert(t, monitorId);

  const { token } = await storedAlert(t);
  expect(token).toMatch(/^[0-9a-f]{32,}$/);
  const link = (via: string) => `https://pagealert.io/go/${token}?via=${via}`;
  expect(to("resend.com")[0]).toContain(link("email"));
  expect(to("telegram.org")[0]).toContain(link("telegram"));
  expect(to("discord.com")[0]).toContain(link("discord"));
  for (const { body } of sent) expect(JSON.stringify(body)).not.toContain(PAGE);
});

test("each match in the email and the Telegram alert opens its own page", async () => {
  const { t, userId } = await setup();
  await addMonitor(t, userId);
  await t.run((ctx) => ctx.db.insert("notificationSettings", { userId, channel: "telegram", enabled: true, target: "1" }));
  candidates = [
    { title: "DDR5 32GB", url: "https://shop.test/ddr5-32", price: 90, snippet: "" },
    { title: "DDR5 64GB", url: "https://shop.test/ddr5-64", price: 190, snippet: "" },
  ];
  await t.action(internal.scheduler.runScheduledChecks, {});

  const alert = await storedAlert(t);
  expect(alert.type).toBe("match");
  expect(alert.items.map((i) => i.url)).toEqual(["https://shop.test/ddr5-32", "https://shop.test/ddr5-64"]);
  for (const i of [0, 1]) {
    expect(emails()[0]!.html).toContain(`/go/${alert.token}?via=email&amp;item=${i}`);
    expect(to("telegram.org")[0]).toContain(`/go/${alert.token}?via=telegram&item=${i}`);
    expect(await t.query(api.alertLinks.destination, { token: alert.token, item: i })).toBe(alert.items[i]!.url);
  }
  // The token is in the fragment, so it stays out of request logs, and is not
  // the one in the shop links that other channels carry.
  expect(alert.rateToken).toMatch(/^[0-9a-f]{32,}$/);
  expect(alert.rateToken).not.toBe(alert.token);
  expect([...to("telegram.org"), ...to("discord.com")].join()).not.toContain(alert.rateToken);
  expect(emails()[0]!.html).toContain(`/rate#${alert.rateToken}.good`);
  expect(emails()[0]!.html).toContain(`/rate#${alert.rateToken}.bad`);
  expect(emails()[0]!.text).toContain(`/rate#${alert.rateToken}`);
  expect(alert.items.map((i) => i.matchScore)).toEqual([95, 95]);
  // Named, not linked: a link that shows one domain and opens another reads as phishing.
  expect(emails()[0]!.html).toContain("on shop.test.");
});

// A page's links are read off a shop, so they can hold anything.
test("an item whose link is not a web page opens the monitored page instead", async () => {
  const { t, userId } = await setup();
  await addMonitor(t, userId);
  candidates = [{ title: "DDR5 32GB", url: "javascript:alert(1)", price: 90, snippet: "" }];
  await t.action(internal.scheduler.runScheduledChecks, {});
  const { token } = await storedAlert(t);
  expect(JSON.stringify(emails())).not.toContain("javascript:");
  expect(await t.query(api.alertLinks.destination, { token, item: 0 })).toBe(PAGE);
});

test("an unknown token opens nothing", async () => {
  const { t } = await setup();
  expect(await t.query(api.alertLinks.destination, { token: "nope" })).toBeNull();
  await t.mutation(api.alertLinks.recordClick, { token: "nope", via: "email" });
  expect(await clicked(t)).toEqual([]);
});

// Losing a link's click is a shame. Losing the alert is the product failing.
test("an alert still goes out, straight to the shop, if its links cannot be stored", async () => {
  const { t, userId } = await setup();
  const monitorId = await addMonitor(t, userId);
  vi.stubGlobal("crypto", { ...crypto, getRandomValues: () => { throw new Error("no randomness"); } });
  await stockAlert(t, monitorId);
  expect(emails()[0]!.html).toContain(PAGE);
});

async function alerted() {
  const { t, userId } = await setup();
  const monitorId = await addMonitor(t, userId, { lastMatchAt: NOW });
  await stockAlert(t, monitorId);
  return { t, userId, monitorId, token: (await storedAlert(t)).token };
}

test("a click is counted once in PostHog, with its channel", async () => {
  const { t, monitorId, token } = await alerted();
  vi.setSystemTime(NOW + 60_000);
  await t.mutation(api.alertLinks.recordClick, { token, via: "telegram" });
  await t.mutation(api.alertLinks.recordClick, { token, via: "email" });
  expect(await clicked(t)).toEqual([{ type: "stock", channel: "telegram", monitor_id: monitorId }]);
});

// Mail scanners open every link as the email lands. Counted, they would keep
// a gone user's monitors running for good.
test("an email link opened within a minute of sending is not a click, and a chat link is", async () => {
  const { t, token } = await alerted();
  vi.setSystemTime(NOW + 59_999);
  await t.mutation(api.alertLinks.recordClick, { token, via: "email" });
  expect((await storedAlert(t)).clickedAt).toBeUndefined();
  await t.mutation(api.alertLinks.recordClick, { token, via: "telegram" });
  expect((await storedAlert(t)).clickedAt).toBe(NOW + 59_999);
  vi.setSystemTime(NOW + 60_000);
  await t.mutation(api.alertLinks.recordClick, { token, via: "email" });
  expect((await storedAlert(t)).clickedAt).toBe(NOW + 60_000);
});

const pause = (t: T, userId: string, id: Doc<"monitors">["_id"]) =>
  t.mutation(internal.inactivity.pauseForOwner, { userId, lastSeenAt: NOW - 60 * DAY, monitors: [{ id, token: "r" }] });

// The harm this whole feature is for: someone acts on every alert, never
// opens our dashboard, and we stop their monitor for "ignoring" it.
test("an owner who used an alert in the last 30 days is not paused", async () => {
  const { t, userId, monitorId, token } = await alerted();
  const other = await addMonitor(t, userId, { name: "SSD" });
  // A newer alert they have not opened must not hide the click.
  await stockAlert(t, monitorId);
  vi.setSystemTime(NOW + 60_000);
  await t.mutation(api.alertLinks.recordClick, { token, via: "email" });

  const facts = await t.query(internal.inactivity.ownerFacts, { userIds: [userId] });
  expect(facts[0]!.lastClickAt).toBe(NOW + 60_000);

  vi.setSystemTime(NOW + 60_000 + 30 * DAY - 1);
  expect(await pause(t, userId, monitorId)).toBe(0);
  expect(await pause(t, userId, other)).toBe(0);
  vi.setSystemTime(NOW + 60_000 + 30 * DAY);
  expect(await pause(t, userId, monitorId)).toBe(1);
});

// 40 days after the click there is no newer match, so nothing was ignored.
test.each([[true, "active"], [false, "paused"]])("the daily run: clicked the last match (%s) leaves the monitor %s", async (click, status) => {
  vi.stubEnv("INACTIVITY_PAUSE_ENABLED", "true");
  const { t, monitorId, token } = await alerted();
  await t.run((ctx) => ctx.db.patch(monitorId, { nextCheckAt: NOW }));
  vi.setSystemTime(NOW + 60_000);
  if (click) await t.mutation(api.alertLinks.recordClick, { token, via: "email" });
  vi.setSystemTime(NOW + 40 * DAY);
  await t.action(internal.inactivity.pauseDormant, {});
  expect((await t.run((ctx) => ctx.db.get(monitorId)))!.status).toBe(status);
});

test("an owner who never clicked is still paused", async () => {
  const { t, userId, monitorId } = await alerted();
  expect((await t.query(internal.inactivity.ownerFacts, { userIds: [userId] }))[0]!.lastClickAt).toBeNull();
  expect(await pause(t, userId, monitorId)).toBe(1);
});

// The first scan's email names no items, so there is nothing to vote on.
test("an email that names no match does not ask if it was good", async () => {
  const { t, userId } = await setup();
  await firstScan(t, await addMonitor(t, userId));
  expect(emails()[0]!.html).not.toContain("/rate");
});

test("deleting a monitor deletes the alerts it sent", async () => {
  const { t, userId, monitorId } = await alerted();
  await t.withIdentity({ subject: userId }).mutation(api.monitors.remove, { id: monitorId });
  expect(await t.run((ctx) => ctx.db.query("sentAlerts").collect())).toEqual([]);
});

// Someone who answers first and then buys is the click we most want to see.
test("a vote does not hide a later click from the counts", async () => {
  const { t, monitorId } = await alerted();
  await t.run(async (ctx) => {
    const alert = (await ctx.db.query("sentAlerts").first())!;
    await ctx.db.patch(alert._id, { items: [{ key: "a", title: "A" }] });
  });
  const { token, rateToken } = await storedAlert(t);
  vi.setSystemTime(NOW + 5 * 60_000);
  await t.mutation(api.feedback.submitForAlert, { token: rateToken!, item: 0, verdict: "good" });
  await t.mutation(api.alertLinks.recordClick, { token, via: "email" });
  await t.mutation(api.alertLinks.recordClick, { token, via: "email" });
  expect(await clicked(t)).toMatchObject([{ channel: "email", monitor_id: monitorId }]);
});
