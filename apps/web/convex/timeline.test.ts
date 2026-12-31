/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { applyMatchConditions, currentItems, type ExtractedItem, type MatchConditions } from "@prowl/shared";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import betterAuthSchema from "./betterAuth/schema";
import { MAX_RETRIES } from "./shared";

const modules = import.meta.glob("./**/*.*s");
const betterAuthModules = import.meta.glob("./betterAuth/**/*.*s");

const DAY = 24 * 60 * 60 * 1000;
const HUT = "https://huts.test/book";
const night = (n: number) => ({ title: `Tuesday ${n} January`, url: `${HUT}?night=${n}` });
const key = (n: number) => `huts.test/book?night=${n}`;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-01T09:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** A monitor on a page of hut nights, matching on whatever the AI has passed. */
async function hut(seed: Partial<Doc<"monitors">> = {}) {
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const id = await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "user_1", name: "Hut", url: HUT, prompt: "a Tuesday in January", status: "active", checkInterval: "1h",
      schema: { items: [], matchConditions: { booking: true } }, matchCount: 0, candidateKeys: [], matchedKeys: [], passedKeys: [],
      checkCount: 5, pageEntries: 30, lastAiExtractAt: Date.now(), createdAt: Date.now(), updatedAt: Date.now(), ...seed,
    })
  );
  const owner = t.withIdentity({ subject: "user_1" });
  const monitor = async () => (await t.run((ctx) => ctx.db.get(id)))!;
  type Result = (typeof internal.scheduler.recordCheckResult)["_args"];
  const record = async (args: Partial<Result>) => {
    vi.advanceTimersByTime(60 * 60 * 1000);
    return t.mutation(internal.scheduler.recordCheckResult, {
      monitorId: id, hasNewMatches: false, matchCount: 0, totalItems: 30, matches: [], ...args,
    });
  };
  /** A quick check that sees these nights. The AI passes each one it has not seen. */
  const check = async (nights: number[], extra: Partial<Result> = {}) => {
    const seen = new Set((await monitor()).candidateKeys);
    const matches = nights.filter((n) => !seen.has(key(n))).map((n) => ({ ...night(n), price: null, snippet: "", matchScore: 92, matchReason: "" }));
    return record({
      candidateKeys: nights.map(key), matches, scoredCandidates: matches, hasNewMatches: matches.length > 0, matchCount: nights.length, ...extra,
    });
  };
  const fail = (error = "The page did not load") => record({ error });
  const events = async () => (await owner.query(api.timeline.forMonitor, { monitorId: id }))!.events;
  /** Oldest first, for reading. */
  const story = async () =>
    (await events()).reverse().map((e) => [e.kind, ...(e.items ?? []).map((i) => i.title)].join(" "));
  const shown = async () => {
    const m = await monitor();
    return applyMatchConditions(currentItems(m), (m.schema as { matchConditions: MatchConditions }).matchConditions).map((i: ExtractedItem) => i.title);
  };
  return { t, id, owner, monitor, record, check, fail, events, story, shown };
}

describe("what a check found or lost", () => {
  test("a match is recorded when found and when it goes, and stops showing as a match", async () => {
    const { check, story, shown } = await hut();
    await check([12]);
    expect(await shown()).toEqual(["Tuesday 12 January"]);
    await check([12]);
    await check([]);
    expect(await story()).toEqual(["found Tuesday 12 January", "gone Tuesday 12 January"]);
    expect(await shown()).toEqual([]);
    await check([12]);
    expect(await story()).toEqual(["found Tuesday 12 January", "gone Tuesday 12 January", "found Tuesday 12 January"]);
    expect(await shown()).toEqual(["Tuesday 12 January"]);
  });

  // The page folds "14 checks, nothing new" out of these.
  test("each event says how many checks had been made by then", async () => {
    const { check, events } = await hut();
    await check([12]);
    await check([12]);
    await check([12]);
    await check([]);
    expect((await events()).map((e) => e.checkCount)).toEqual([9, 6]);
  });

  // A consent wall in place of the page has none of the nights on it.
  test("a wrong page does not call every match gone", async () => {
    const { check, story, shown } = await hut();
    await check([12]);
    await check([], { totalItems: 2 });
    expect(await story()).toEqual(["found Tuesday 12 January"]);
    expect(await shown()).toEqual(["Tuesday 12 January"]);
  });

  // The scraper sends at most 100 entries, so a missing one may just be cut off.
  test("a list cut short does not call what it left out gone", async () => {
    const { check, story } = await hut();
    await check([12]);
    await check([], { candidatesCut: true });
    expect(await story()).toEqual(["found Tuesday 12 January"]);
  });

  test("an item the owner hid is not reported gone", async () => {
    const { t, id, check, story } = await hut();
    await check([12, 19]);
    await t.run((ctx) => ctx.db.patch(id, { blacklistedItems: [night(12).url] }));
    await check([19]);
    expect(await story()).toEqual(["found Tuesday 12 January Tuesday 19 January"]);
  });

  // It never alerts on its page's entries, so its owner was never told of one.
  test("a product's listing does not report its page's entries", async () => {
    const { t, id, check, story } = await hut();
    const groupId = await t.run((ctx) =>
      ctx.db.insert("monitorGroups", {
        userId: "user_1", name: "Hut", region: "NZ", alertOn: { priceDrop: true }, checkInterval: "1h", listings: [], createdAt: 0, updatedAt: 0,
      })
    );
    await check([12]);
    await t.run((ctx) => ctx.db.patch(id, { groupId }));
    await check([]);
    expect(await story()).toEqual(["found Tuesday 12 January"]);
  });

  test("a full read reports only what is new, not every match on the page", async () => {
    const { record, story } = await hut({ matchedKeys: [key(12)] });
    const items = [night(12), night(19)];
    await record({
      schema: { items, matchConditions: { booking: true } }, items, matches: items, trackMatchKeys: true, aiExtracted: true, hasNewMatches: true, matchCount: 2,
    });
    expect(await story()).toEqual(["found Tuesday 19 January"]);
  });

  // A scan leaves no list of what the owner was told, so the read after it has none to go by.
  test("the first full read after a scan does not report the scan's finds again", async () => {
    const items = [night(12), night(19)];
    const { record, story } = await hut({ matchedKeys: undefined, schema: { items: [night(12)], matchConditions: {} } });
    await record({ schema: { items, matchConditions: {} }, items, matches: items, trackMatchKeys: true, aiExtracted: true, hasNewMatches: true, matchCount: 2 });
    expect(await story()).toEqual(["found Tuesday 19 January"]);
  });

  test("a scan reports what it found, and a rescan only what was not already showing", async () => {
    const { t, id, owner, story } = await hut({ status: "scanning", schema: undefined, matchedKeys: undefined, candidateKeys: undefined, checkCount: 0 });
    const scan = async (nights: number[]) => {
      await t.run((ctx) => ctx.db.patch(id, { status: "scanning" }));
      const items = nights.map(night);
      await owner.mutation(api.monitors.saveScanResult, { id, schema: { items, matchConditions: {} }, matchCount: items.length, matches: items });
    };
    await scan([12]);
    await scan([12, 19]);
    await scan([12, 19]);
    expect(await story()).toEqual(["found Tuesday 12 January", "found Tuesday 19 January"]);
  });

  // Each holds a row; a page of hundreds of matches must not fill it.
  test("a long list keeps the first 20 and the full count", async () => {
    const { check, events } = await hut();
    await check(Array.from({ length: 25 }, (_, i) => i + 1));
    const [event] = await events();
    expect(event!.items).toHaveLength(20);
    expect(event!.total).toBe(25);
  });
});

describe("prices and stock", () => {
  const card = { title: "RTX 5080", url: "https://shop.test/p/5080", price: 1449, currency: "GBP" };
  const listing = { url: "https://shop.test/gpus", schema: { items: [card, { ...card, title: "RTX 5090", url: "https://shop.test/p/5090", price: 2999 }], matchConditions: { priceMax: 1500 } } };

  test("a match's new price is recorded, another item's is not", async () => {
    const { record, events } = await hut({ ...listing, candidateKeys: ["shop.test/p/5080"], matchedKeys: ["shop.test/p/5080"] });
    await record({
      candidateKeys: ["shop.test/p/5080"],
      entryPrices: [{ url: card.url, prices: [1399] }, { url: "https://shop.test/p/5090", prices: [2899] }],
    });
    expect(await events()).toMatchObject([{ kind: "price", prices: [{ title: "RTX 5080", oldPrice: 1449, newPrice: 1399, currency: "GBP" }] }]);
  });

  test("a match found at a new price is one event, not two", async () => {
    const { record, events } = await hut({ ...listing, schema: { ...listing.schema, items: [{ ...card, price: 1679 }] } });
    const match = { ...card, snippet: "£1,449", matchScore: 92, matchReason: "" };
    await record({ candidateKeys: ["shop.test/p/5080"], matches: [match], scoredCandidates: [match], hasNewMatches: true, matchCount: 1 });
    expect(await events()).toMatchObject([{ kind: "found", items: [{ title: "RTX 5080", price: 1449, currency: "GBP" }] }]);
  });

  test("a product's own price and stock are recorded when they change", async () => {
    const { t, id, story, events } = await hut({
      url: card.url, schema: { items: [card] }, alertOn: { priceDrop: true, backInStock: true }, lastSeen: { inStock: false, price: 144900, currency: "GBP" },
    });
    const read = (inStock: boolean, price: number) =>
      t.mutation(internal.scheduler.recordProductRead, {
        monitorId: id, url: card.url, productFingerprint: `${inStock}-${price}`, inStock, price, currency: "GBP",
      });
    await read(true, 144900);
    await read(true, 139900);
    await read(false, 139900);
    expect(await story()).toEqual(["in_stock", "price", "out_of_stock"]);
    expect((await events())[1]!.prices).toMatchObject([{ oldPrice: 1449, newPrice: 1399 }]);
  });
});

describe("a page we could not read", () => {
  test("a failure is recorded once, when the retries run out, and so is the recovery", async () => {
    const { check, fail, events, story } = await hut();
    for (let i = 1; i < MAX_RETRIES; i++) await fail();
    expect(await story()).toEqual([]);
    await fail();
    await fail();
    expect(await events()).toMatchObject([{ kind: "failed", note: "The page did not load" }]);
    await check([]);
    await check([]);
    expect(await story()).toEqual(["failed", "recovered"]);
  });

  test("a check that failed once and then worked says nothing", async () => {
    const { check, fail, story } = await hut();
    await fail();
    await check([]);
    expect(await story()).toEqual([]);
  });

  test("a scan that fails is recorded, and a second failed scan is not", async () => {
    const { t, id, owner, story } = await hut({ status: "scanning" });
    await owner.mutation(api.monitors.saveScanError, { id, error: "The page did not load" });
    await t.run((ctx) => ctx.db.patch(id, { status: "scanning" }));
    await owner.mutation(api.monitors.saveScanError, { id, error: "The page did not load" });
    expect(await story()).toEqual(["failed"]);
  });

  test("checks that stop for good say so", async () => {
    const { fail, events } = await hut({ status: "error", retryCount: MAX_RETRIES + 1, lastError: "Page not found (HTTP 404)" });
    await fail("Page not found (HTTP 404)");
    expect((await events()).map((e) => e.kind)).toEqual(["stopped"]);
  });
});

test("an edit to what it looks for is recorded, other settings are not", async () => {
  const { owner, id, story } = await hut();
  await owner.mutation(api.monitors.update, { id, name: "Mueller Hut", prompt: "a Tuesday in January" });
  expect(await story()).toEqual([]);
  await owner.mutation(api.monitors.update, { id, prompt: "a Wednesday in January" });
  expect(await story()).toEqual(["edited"]);
});

// "We emailed you" about an email that never left would be worse than silence.
test("an event names the channels that took its alert, and no others", async () => {
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "token");
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  vi.stubEnv("RESEND_API_KEY", "");
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/api/quick-check")) {
      return Response.json({ accessible: true, contentHash: "page-1", totalEntries: 30, candidates: [{ ...night(12), price: null, snippet: "" }] });
    }
    if (url.endsWith("/api/score")) return Response.json({ scored: [{ ...night(12), price: null, snippet: "", matchScore: 92, matchReason: "" }] });
    if (url.includes("api.telegram.org")) return Response.json({ ok: true, result: { message_id: 1 } });
    return new Response("not mocked", { status: 500 });
  });
  const { t, events } = await hut({ nextCheckAt: 0, userEmail: "lucy@example.com", notificationChannels: ["email", "telegram", "push"] });
  await t.run((ctx) => ctx.db.insert("notificationSettings", { userId: "user_1", channel: "telegram", target: "1", enabled: true }));
  await t.action(internal.scheduler.runScheduledChecks, {});
  expect(await events()).toMatchObject([{ kind: "found", told: ["telegram"] }]);
});

describe("reading the timeline", () => {
  test("only the owner can", async () => {
    const { t, id, check } = await hut();
    await check([12]);
    expect(await t.query(api.timeline.forMonitor, { monitorId: id })).toBeNull();
    expect(await t.withIdentity({ subject: "user_2" }).query(api.timeline.forMonitor, { monitorId: id })).toBeNull();
  });

  // The plans sell 7, 30, 60 and 90 days of history.
  test("goes back as far as the plan does", async () => {
    const { t, id, owner } = await hut();
    const at = Date.now() - 8 * DAY;
    await t.run((ctx) => ctx.db.insert("monitorEvents", { monitorId: id, at, kind: "edited" }));
    const read = async () => {
      const { events, windowDays } = (await owner.query(api.timeline.forMonitor, { monitorId: id }))!;
      return [events.length, windowDays];
    };
    expect(await read()).toEqual([0, 7]);
    await t.run((ctx) => ctx.db.insert("userTiers", { userId: "user_1", tier: "max", updatedAt: Date.now() }));
    expect(await read()).toEqual([1, 90]);
  });

  test("goes when the monitor is deleted", async () => {
    const { t, id, owner, check } = await hut();
    await check([12]);
    await owner.mutation(api.monitors.remove, { id });
    expect(await t.run((ctx) => ctx.db.query("monitorEvents").collect())).toEqual([]);
  });
});

describe("filling in the timeline from before it existed", () => {
  const row = (monitorId: Doc<"monitors">["_id"], daysAgo: number, matches: object[], extra: object = {}) => ({
    monitorId, matches, totalItems: 30, hasNewMatches: matches.length > 0, scrapedAt: Date.now() - daysAgo * DAY, ...extra,
  });

  test("adds each find once, leaves out what is already recorded, and is a dry run unless told otherwise", async () => {
    const { t, id, check, story } = await hut();
    await t.run(async (ctx) => {
      await ctx.db.insert("scrapeResults", row(id, 3, [night(12)]));
      await ctx.db.insert("scrapeResults", row(id, 2, []));
      // A rescan lists what the first scan did.
      await ctx.db.insert("scrapeResults", row(id, 1.5, [night(12)]));
      // A full read lists every current match; one is new.
      await ctx.db.insert("scrapeResults", row(id, 1, [night(12), night(19)], { newMatchKeys: [key(19)] }));
    });
    await check([26]);
    await t.mutation(internal.backfill.seedTimeline, {});
    expect(await story()).toEqual(["found Tuesday 26 January"]);
    const all = ["found Tuesday 12 January", "found Tuesday 19 January", "found Tuesday 26 January"];
    await t.mutation(internal.backfill.seedTimeline, { dryRun: false });
    expect(await story()).toEqual(all);
    await t.mutation(internal.backfill.seedTimeline, { dryRun: false });
    expect(await story()).toEqual(all);
  });
});
