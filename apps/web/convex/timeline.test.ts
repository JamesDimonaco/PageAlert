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
    const { t, id, check, record, story } = await hut();
    const groupId = await t.run((ctx) =>
      ctx.db.insert("monitorGroups", {
        userId: "user_1", name: "Hut", region: "NZ", alertOn: { priceDrop: true }, checkInterval: "1h", listings: [], createdAt: 0, updatedAt: 0,
      })
    );
    await check([12]);
    await t.run((ctx) => ctx.db.patch(id, { groupId }));
    await check([]);
    expect(await story()).toEqual(["found Tuesday 12 January"]);
    // Nor at a full read, which still lists the night it shows.
    await t.run((ctx) => ctx.db.patch(id, { schema: { items: [night(12)], matchConditions: {} }, freshReads: [] }));
    await record({ schema: { items: [night(26)], matchConditions: {} }, items: [night(26)], totalItems: 1, trackMatchKeys: true, aiExtracted: true });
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

  // A quick check cannot list a match with no link, or one only the AI saw.
  test("a match only a full read has seen is not called gone by the quick checks after it", async () => {
    const { record, check, story, shown } = await hut();
    const items = [night(12), { title: "Tuesday 19 January" }];
    await record({ schema: { items, matchConditions: { booking: true } }, items, matches: items, trackMatchKeys: true, aiExtracted: true, hasNewMatches: true, matchCount: 2 });
    await check([12]);
    await check([12]);
    expect(await story()).toEqual(["found Tuesday 12 January Tuesday 19 January"]);
    // One a quick check has listed since can go.
    await check([]);
    expect(await story()).toEqual(["found Tuesday 12 January Tuesday 19 January", "gone Tuesday 12 January"]);
    expect(await shown()).toEqual(["Tuesday 19 January"]);
  });

  const full = (nights: number[]) => {
    const items = nights.map(night);
    return { schema: { items, matchConditions: { booking: true } }, items, matches: items, totalItems: items.length, trackMatchKeys: true, aiExtracted: true, hasNewMatches: items.length > 0, matchCount: items.length };
  };
  const showing = { schema: { items: [night(12), night(19)], matchConditions: { booking: true } }, matchedKeys: [key(12), key(19)] };

  test("a match that is gone at a full read or a rescan is recorded", async () => {
    const { t, id, owner, record, story } = await hut(showing);
    await record(full([12, 26]));
    expect(await story()).toEqual(["found Tuesday 26 January", "gone Tuesday 19 January"]);
    await t.run((ctx) => ctx.db.patch(id, { status: "scanning" }));
    await owner.mutation(api.monitors.saveScanResult, { id, schema: full([26]).schema, matchCount: 1, matches: [night(26)] });
    expect((await story()).at(-1)).toBe("gone Tuesday 12 January");
  });

  // An empty read is a page that did not render. A full one was cut at 50.
  test("a full read that may have missed it does not call a match gone", async () => {
    for (const nights of [[], Array.from({ length: 50 }, (_, i) => i + 100)]) {
      const { record, story } = await hut(showing);
      await record(full(nights));
      expect((await story()).filter((line) => line.startsWith("gone"))).toEqual([]);
    }
  });

  test("a match still listed under another link or with no link is not gone", async () => {
    const { record, story } = await hut(showing);
    const items = [night(12), { title: night(19).title }];
    await record({ ...full([]), schema: { items, matchConditions: { booking: true } }, items, matches: [night(12)], totalItems: 2 });
    expect(await story()).toEqual([]);
  });

  test("a match that comes back at a full read is found again", async () => {
    const { check, record, story } = await hut(showing);
    await check([12]);
    await check([]);
    await record(full([12, 19]));
    expect((await story()).slice(-2)).toEqual(["gone Tuesday 12 January", "found Tuesday 12 January"]);
  });

  // Two items with no title are not the same item.
  test("a match with no title goes, whatever else has no title", async () => {
    const item = (n: number) => ({ description: `Night ${n}`, url: night(n).url });
    const { record, events } = await hut({ schema: { items: [item(12)], matchConditions: {} }, matchedKeys: [key(12)] });
    const items = [item(19)];
    await record({ ...full([]), schema: { items, matchConditions: {} }, items, matches: items, totalItems: 1, hasNewMatches: true });
    expect((await events()).map((e) => [e.kind, e.items![0]!.key]).sort()).toEqual([["found", key(19)], ["gone", key(12)]]);
  });

  test("a hidden match is not found again by every rescan", async () => {
    const { t, id, owner, story } = await hut({ ...showing, blacklistedItems: [night(12).url] });
    await t.run((ctx) => ctx.db.patch(id, { status: "scanning" }));
    await owner.mutation(api.monitors.saveScanResult, { id, schema: showing.schema, matchCount: 2, matches: [night(12), night(19)] });
    expect(await story()).toEqual([]);
  });

  // The page changed nothing: the owner did.
  test("a match the owner's new words leave out is not gone", async () => {
    const { t, id, owner, story } = await hut(showing);
    vi.advanceTimersByTime(1000);
    await owner.mutation(api.monitors.update, { id, prompt: "a Wednesday in January" });
    await t.run((ctx) => ctx.db.patch(id, { status: "scanning" }));
    await owner.mutation(api.monitors.saveScanResult, { id, schema: full([13]).schema, matchCount: 1, matches: [night(13)] });
    expect(await story()).toEqual(["edited", "found Tuesday 13 January"]);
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

  test("an item that shares a match's name does not lend it a price change", async () => {
    const twin = { ...card, url: "https://shop.test/p/5080-b", price: 2000 };
    const { record, events } = await hut({ ...listing, schema: { ...listing.schema, items: [card, twin] }, candidateKeys: ["shop.test/p/5080"] });
    await record({ candidateKeys: ["shop.test/p/5080"], entryPrices: [{ url: twin.url, prices: [2100] }] });
    expect(await events()).toEqual([]);
  });

  test("a match's new price is recorded from a full read and a rescan too", async () => {
    const { t, id, owner, record, events } = await hut({ ...listing, matchedKeys: ["shop.test/p/5080"] });
    const at = (price: number) => ({ ...listing.schema, items: [{ ...card, price }, { ...listing.schema.items[1]!, price: price + 1500 }] });
    await record({ schema: at(1399), items: at(1399).items, matches: [at(1399).items[0]], totalItems: 2, trackMatchKeys: true, aiExtracted: true, hasNewMatches: true, matchCount: 1 });
    await t.run((ctx) => ctx.db.patch(id, { status: "scanning" }));
    await owner.mutation(api.monitors.saveScanResult, { id, schema: at(1349), matchCount: 1, matches: [at(1349).items[0]] });
    expect((await events()).map((e) => [e.kind, e.prices?.map((c) => [c.oldPrice, c.newPrice])])).toEqual([["price", [[1399, 1349]]], ["price", [[1449, 1399]]]]);
  });

  // The product's own read records its price. A full read's is a second opinion on the same page.
  test("a full read does not record a product's price that its own read already does", async () => {
    const page = { url: card.url, schema: { items: [card] }, alertOn: { priceDrop: true }, lastSeen: { price: 144900, currency: "GBP" } };
    const { record, events } = await hut(page);
    const items = [{ ...card, price: 1399 }];
    await record({ schema: { items }, items, matches: items, totalItems: 1, trackMatchKeys: true, aiExtracted: true });
    expect(await events()).toEqual([]);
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

// One check can record the product's own price and a related item's.
test("a price alert is noted on the product's own change, not the item beside it", async () => {
  const { t, id, events } = await hut({ productTitle: "RTX 5080" });
  const change = (title: string) => ({ title, oldPrice: 1449, newPrice: 1399, change: -50, changePercent: -3.5 });
  await t.run(async (ctx) => {
    await ctx.db.insert("monitorEvents", { monitorId: id, at: Date.now(), kind: "price", prices: [change("RTX 5080")] });
    await ctx.db.insert("monitorEvents", { monitorId: id, at: Date.now() + 1, kind: "price", prices: [change("RTX 5080 White")] });
  });
  await t.mutation(internal.timeline.noteTold, { monitorId: id, type: "price", channels: ["email"] });
  expect((await events()).map((e) => [e.prices![0]!.title, e.told])).toEqual([["RTX 5080 White", undefined], ["RTX 5080", ["email"]]]);
});

// A rescan that finds nothing new still sends its alert.
test("a second alert about one find adds its channels", async () => {
  const { t, id, check, events } = await hut();
  await check([12]);
  await t.mutation(internal.timeline.noteTold, { monitorId: id, type: "match", channels: ["email"] });
  await t.mutation(internal.timeline.noteTold, { monitorId: id, type: "match", channels: ["telegram"] });
  expect((await events())[0]!.told).toEqual(["email", "telegram"]);
});

test("the checks a monitor made before the timeline was kept are marked off", async () => {
  const { check, monitor } = await hut();
  await check([]);
  await check([]);
  expect((await monitor()).timelineFrom).toBe(5);
});

describe("reading the timeline", () => {
  test("a list cut at 200 says so", async () => {
    const { t, id, owner } = await hut();
    const add = (n: number) => t.run(async (ctx) => {
      for (let i = 0; i < n; i++) await ctx.db.insert("monitorEvents", { monitorId: id, at: Date.now() - i, kind: "edited" });
    });
    const read = async () => {
      const { events, cut } = (await owner.query(api.timeline.forMonitor, { monitorId: id }))!;
      return [events.length, cut];
    };
    await add(200);
    expect(await read()).toEqual([200, false]);
    await add(1);
    expect(await read()).toEqual([200, true]);
  });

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

  // An old browser saved every item on the page as a match.
  test("leaves out what the monitor's rules rule out", async () => {
    const { t, id, story } = await hut({ schema: { items: [], matchConditions: { titleContains: ["12"], mustInclude: ["12"] } } });
    await t.run((ctx) => ctx.db.insert("scrapeResults", row(id, 1, [night(12), night(19)])));
    await t.mutation(internal.backfill.seedTimeline, { dryRun: false });
    expect(await story()).toEqual(["found Tuesday 12 January"]);
  });

  // A run reads the newest rows first and stops at a limit, so a second one would reach older rows.
  test("a second run adds nothing on a history longer than one run reads", async () => {
    const { t, id, story } = await hut();
    await t.run(async (ctx) => {
      for (let i = 0; i < 510; i++) await ctx.db.insert("scrapeResults", row(id, 1 + i / 100, i % 100 === 0 || i > 505 ? [night(12)] : []));
    });
    await t.mutation(internal.backfill.seedTimeline, { dryRun: false });
    await t.mutation(internal.backfill.seedTimeline, { dryRun: false });
    expect(await story()).toEqual(["found Tuesday 12 January"]);
  });

  // One read over Convex's limit would stop the run, and every monitor after it.
  test("stops reading a heavy history before it is too much", async () => {
    const { t, id, story } = await hut();
    const heavy = (n: number) => [{ ...night(n), snippet: "x".repeat(900_000) }];
    await t.run(async (ctx) => {
      for (let i = 1; i <= 12; i++) await ctx.db.insert("scrapeResults", row(id, i, heavy(i)));
    });
    await t.mutation(internal.backfill.seedTimeline, { dryRun: false });
    const stored = await t.run((ctx) => ctx.db.query("monitorEvents").collect());
    expect(stored.length).toBeGreaterThan(3);
    expect(stored.length).toBeLessThan(9);
    expect((await story()).at(-1)).toBe("found Tuesday 1 January");
  });
});
