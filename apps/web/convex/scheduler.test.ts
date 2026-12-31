/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import schema from "./schema";
import { updateMonitorForUser } from "./monitors";
import { api, internal } from "./_generated/api";
import betterAuthSchema from "./betterAuth/schema";
import type { Doc } from "./_generated/dataModel";
import { applyMatchConditions, canonicalUrl, currentItems, stockNotShownNote, type ExtractedItem, type MatchConditions } from "@prowl/shared";

const modules = import.meta.glob("./**/*.*s");
const betterAuthModules = import.meta.glob("./betterAuth/**/*.*s");

async function seedProductMonitor(
  lastSeen?: Doc<"monitors">["lastSeen"],
  alertOn: Doc<"monitors">["alertOn"] = { backInStock: true }
) {
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const id = await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "user_1",
      name: "XM5",
      url: "https://shop.test/xm5",
      prompt: "tell me when it is in stock",
      status: "active",
      checkInterval: "1h",
      schema: { items: [{ title: "Sony WH-1000XM5" }] },
      matchCount: 0,
      alertOn,
      lastSeen,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
  );
  const read = async (
    inStock: boolean | null,
    { price = null, currency = price === null ? null : "GBP", url = "https://shop.test/xm5" }: {
      price?: number | null;
      currency?: string | null;
      url?: string;
    } = {}
  ) => {
    const { alerts } = await t.mutation(internal.scheduler.recordProductRead, {
      monitorId: id,
      url,
      productFingerprint: `hash-${String(inStock)}-${String(price)}`,
      inStock,
      price,
      currency,
    });
    return alerts.map((a) => (a.kind === "stock" ? "stock" : a.reason));
  };
  const alertsScheduled = async () =>
    (await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter((job) =>
      job.name.includes("sendProductAlert")
    ).length;
  return { t, id, read, alertsScheduled };
}

// A back-in-stock alert is only worth anything if it means the product just
// came back. Firing on every in-stock read would spam the user on each page
// change; missing the out-to-in step loses the one alert they asked for.
describe("back-in-stock fires only on out of stock to in stock", () => {
  test("in stock to in stock is silent", async () => {
    const { read, alertsScheduled } = await seedProductMonitor({ inStock: true });
    expect(await read(true)).toEqual([]);
    expect(await alertsScheduled()).toBe(0);
  });

  test("out of stock to in stock alerts, once", async () => {
    const { read, alertsScheduled } = await seedProductMonitor({ inStock: false });
    expect(await read(true)).toEqual(["stock"]);
    expect(await read(true)).toEqual([]);
    expect(await alertsScheduled()).toBe(1);
  });

  // Switching the option on for a product already in stock must not alert.
  test("no baseline never alerts", async () => {
    const { read, alertsScheduled } = await seedProductMonitor();
    expect(await read(true)).toEqual([]);
    expect(await alertsScheduled()).toBe(0);
  });

  // A read that cannot tell must neither alert nor wipe the last known state,
  // or a glitch between out and in would swallow the restock.
  test("an unknown stock value never alerts and keeps the last known one", async () => {
    const { t, id, read, alertsScheduled } = await seedProductMonitor({ inStock: false });
    expect(await read(null)).toEqual([]);
    expect((await t.run((ctx) => ctx.db.get(id)))?.lastSeen?.inStock).toBe(false);
    expect(await read(true)).toEqual(["stock"]);
    expect(await alertsScheduled()).toBe(1);
  });
});

// The user picked "any drop" to hear about cheaper prices, and nothing else.
// A rise or a repeat of the same price would teach them to ignore the alert.
describe("any price drop", () => {
  const drop = { priceDrop: true };

  test("a lower price alerts", async () => {
    const { read } = await seedProductMonitor({ price: 29900, currency: "GBP" }, drop);
    expect(await read(true, { price: 27900 })).toEqual(["drop"]);
  });

  test("the same price is silent", async () => {
    const { read } = await seedProductMonitor({ price: 29900, currency: "GBP" }, drop);
    expect(await read(true, { price: 29900 })).toEqual([]);
  });

  test("a higher price is silent", async () => {
    const { read } = await seedProductMonitor({ price: 29900, currency: "GBP" }, drop);
    expect(await read(true, { price: 31900 })).toEqual([]);
  });

  // An unreadable price is not a price of zero; reading it as one would
  // announce a drop that never happened, then a rise, then a drop again.
  test("a missing price never alerts and keeps the last known one", async () => {
    const { read } = await seedProductMonitor({ price: 29900, currency: "GBP" }, drop);
    expect(await read(true)).toEqual([]);
    expect(await read(true, { price: 27900 })).toEqual(["drop"]);
  });

  // 2999 yen is not cheaper than 2999 pence; comparing across currencies
  // would alert on a site switching region, not on a price change.
  test("a price in another currency is not compared", async () => {
    const { read } = await seedProductMonitor({ price: 29900, currency: "GBP" }, drop);
    expect(await read(true, { price: 2999, currency: "JPY" })).toEqual([]);
  });

  // A misread (a monthly payment, an accessory's price) would announce a
  // sale that is not there. A fall of more than half waits for a second read.
  test("a single wild drop is silent and does not replace the price", async () => {
    const { t, id, read } = await seedProductMonitor({ price: 29900, currency: "GBP" }, drop);
    expect(await read(true, { price: 2500 })).toEqual([]);
    expect(await read(true, { price: 29900 })).toEqual([]);
    expect((await t.run((ctx) => ctx.db.get(id)))?.lastSeen).toEqual({ inStock: true, price: 29900, currency: "GBP" });
  });

  test("a big drop seen twice alerts once", async () => {
    const { read } = await seedProductMonitor({ price: 29900, currency: "GBP" }, drop);
    expect(await read(true, { price: 9900 })).toEqual([]);
    expect(await read(true, { price: 9900 })).toEqual(["drop"]);
    expect(await read(true, { price: 9900 })).toEqual([]);
  });
});

// "Below £250" means "tell me when I can buy it for £250". Once said, saying
// it again on every check while it stays cheap is noise.
describe("below a target price", () => {
  const below = { priceBelow: { amount: 25000, currency: "GBP" } };

  test("crossing from above to at or below the target alerts", async () => {
    const { read } = await seedProductMonitor({ price: 29900, currency: "GBP" }, below);
    expect(await read(true, { price: 25000 })).toEqual(["below"]);
  });

  test("staying below the target does not alert again", async () => {
    const { read } = await seedProductMonitor({ price: 29900, currency: "GBP" }, below);
    expect(await read(true, { price: 24000 })).toEqual(["below"]);
    expect(await read(true, { price: 23000 })).toEqual([]);
  });

  test("a drop that stays above the target is silent", async () => {
    const { read } = await seedProductMonitor({ price: 29900, currency: "GBP" }, below);
    expect(await read(true, { price: 27900 })).toEqual([]);
  });

  // A user setting a target the product already meets wants to hear now,
  // not after the price has gone up and come back down.
  test("a target already met on the first read alerts once", async () => {
    const { read } = await seedProductMonitor({}, below);
    expect(await read(true, { price: 24000 })).toEqual(["below"]);
    expect(await read(true, { price: 23000 })).toEqual([]);
  });

  // 24,000 yen is not below £250. Comparing across currencies would alert
  // on numbers that mean different money.
  test("a price in another currency is never compared with the target", async () => {
    const { read } = await seedProductMonitor({}, below);
    expect(await read(true, { price: 24000, currency: "JPY" })).toEqual([]);
  });

  // A page that shows another currency on one read must not reset the
  // baseline, or the next normal read looks like a first read and repeats an
  // alert the user already had.
  test("a read in another currency does not reset the price, so the next read does not alert again", async () => {
    const { t, id, read } = await seedProductMonitor({}, { priceBelow: { amount: 10000, currency: "USD" } });
    expect(await read(true, { price: 9000, currency: "USD" })).toEqual(["below"]);
    expect(await read(true, { price: 12000, currency: "CAD" })).toEqual([]);
    expect((await t.run((ctx) => ctx.db.get(id)))?.lastSeen).toMatchObject({ price: 9000, currency: "USD" });
    expect(await read(true, { price: 9000, currency: "USD" })).toEqual([]);
    expect((await t.run((ctx) => ctx.db.get(id)))?.lastSeen).toEqual({ inStock: true, price: 9000, currency: "USD" });
  });
});

// A site that really moves to another currency would otherwise keep the old
// price forever, and price alerts would never fire again.
test("two reads in a new currency make it the baseline, with no alert for the switch", async () => {
  const { t, id, read } = await seedProductMonitor({ price: 29900, currency: "GBP" }, { priceDrop: true });
  expect(await read(true, { price: 35000, currency: "USD" })).toEqual([]);
  expect(await read(true, { price: 35000, currency: "USD" })).toEqual([]);
  expect((await t.run((ctx) => ctx.db.get(id)))?.lastSeen).toEqual({ inStock: true, price: 35000, currency: "USD" });
  expect(await read(true, { price: 34000, currency: "USD" })).toEqual(["drop"]);
});

// Nothing is read while the option is off, so the stored "out of stock" goes
// stale. A restock during that time must not alert the moment the user turns
// the option back on.
test("turning the option back on takes a fresh baseline", async () => {
  const { t, id, read, alertsScheduled } = await seedProductMonitor({ inStock: false });
  const owner = t.withIdentity({ subject: "user_1" });

  await owner.mutation(api.monitors.update, { id, alertOn: { backInStock: false } });
  await owner.mutation(api.monitors.update, { id, alertOn: { backInStock: true } });
  expect(await read(true)).toEqual([]);
  expect(await alertsScheduled()).toBe(0);
});

// A target set under today's price waits for the price to cross it.
test("a target set under today's price waits for a crossing", async () => {
  const { t, id, read } = await seedProductMonitor({ price: 29900, currency: "GBP" }, {});
  await t.withIdentity({ subject: "user_1" }).mutation(api.monitors.update, {
    id,
    alertOn: { priceBelow: { amount: 25000, currency: "GBP" } },
  });
  expect(await read(true, { price: 27900 })).toEqual([]);
  expect(await read(true, { price: 24000 })).toEqual(["below"]);
});

// Each option resets only its own baseline. Editing the price choice must
// not lose a known "out of stock", or the restock it was waiting for would
// arrive as a silent baseline. The same goes the other way for a known price.
test("a new price choice keeps the stock history", async () => {
  const { t, id, read } = await seedProductMonitor({ inStock: false, price: 29900, currency: "GBP" });
  await t.withIdentity({ subject: "user_1" }).mutation(api.monitors.update, {
    id,
    alertOn: { backInStock: true, priceDrop: true },
  });
  const monitor = await t.run((ctx) => ctx.db.get(id));
  expect(monitor?.lastSeen).toEqual({ inStock: false });
  expect(monitor?.productFingerprint).toBeUndefined();
  expect(await read(true, { price: 27900 })).toEqual(["stock"]);
});

test("turning stock alerts on keeps the price history", async () => {
  const { t, id, read } = await seedProductMonitor({ inStock: true, price: 29900, currency: "GBP" }, { priceDrop: true });
  await t.withIdentity({ subject: "user_1" }).mutation(api.monitors.update, {
    id,
    alertOn: { backInStock: true, priceDrop: true },
  });
  expect((await t.run((ctx) => ctx.db.get(id)))?.lastSeen).toEqual({ price: 29900, currency: "GBP" });
  expect(await read(true, { price: 27900 })).toEqual(["drop"]);
});

// A read that started before the URL was edited describes the old product.
// Stored, it would become the new product's baseline, or alert for it.
test("a read taken from a URL the monitor no longer has is dropped", async () => {
  const { t, id, read, alertsScheduled } = await seedProductMonitor({ inStock: false });
  await t.withIdentity({ subject: "user_1" }).mutation(api.monitors.update, { id, url: "https://shop.test/other" });

  expect(await read(true, { url: "https://shop.test/xm5" })).toEqual([]);
  const monitor = await t.run((ctx) => ctx.db.get(id));
  expect(monitor?.lastSeen).toBeUndefined();
  expect(monitor?.productFingerprint).toBeUndefined();
  // Makes the drift refresh due, which holds product reads until the new page is re-read.
  expect(monitor?.lastAiExtractAt).toBe(0);
  expect(await alertsScheduled()).toBe(0);
});

// Mute is the user's "stop telling me about this" switch. A stock alert that
// ignored it would break that promise.
test("a muted monitor sends no product alert", async () => {
  const { t, id } = await seedProductMonitor({ inStock: false });
  const notifications = () => t.run((ctx) => ctx.db.query("notifications").collect());

  await t.run((ctx) => ctx.db.patch(id, { muted: true }));
  await t.action(internal.scheduler.sendProductAlert, { monitorId: id, alert: { kind: "stock" } });
  expect(await notifications()).toHaveLength(0);

  await t.run((ctx) => ctx.db.patch(id, { muted: false }));
  await t.action(internal.scheduler.sendProductAlert, { monitorId: id, alert: { kind: "stock" } });
  expect((await notifications()).map((n) => n.message)).toEqual(["Sony WH-1000XM5 is back in stock on shop.test."]);
});

// The price alert must quote prices in the product's own currency, never "$".
test("a price alert names the old and new price in the product's currency", async () => {
  const { t, id } = await seedProductMonitor({}, { priceDrop: true });
  await t.action(internal.scheduler.sendProductAlert, {
    monitorId: id,
    alert: { kind: "price", reason: "drop", oldPrice: 29900, newPrice: 27900, currency: "GBP" },
  });
  const [notification] = await t.run((ctx) => ctx.db.query("notifications").collect());
  expect(notification?.message).toBe("Sony WH-1000XM5 is now £279.00 on shop.test, down from £299.00.");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

type Stock = { inStock: boolean | null; price: number | null; currency: string | null };

/**
 * A product monitor on a page that never changes, whose product reads return
 * `reads` in turn (the last one repeats). Returns how many reads were paid for.
 */
async function onUnchangedPage(reads: Stock[]) {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  let scoreCalls = 0;
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/api/quick-check")) {
      return Response.json({
        accessible: true,
        contentHash: "page-2",
        candidates: [],
        totalEntries: 1,
        product: { excerpt: "Sony WH-1000XM5 £99.00 In stock", hash: "product-2", matched: true },
      });
    }
    if (url.endsWith("/api/score")) {
      const stock = reads[Math.min(scoreCalls, reads.length - 1)];
      scoreCalls++;
      return Response.json({
        scored: [{ title: "Sony WH-1000XM5", url: null, price: null, snippet: "", matchScore: 90, matchReason: "", stock }],
      });
    }
    return new Response("not mocked", { status: 500 });
  });

  const seeded = await seedProductMonitor({ price: 29900, currency: "GBP" }, { priceDrop: true });
  const { t, id } = seeded;
  await t.run((ctx) =>
    ctx.db.patch(id, { lastAiExtractAt: Date.now(), checkCount: 5, contentFingerprint: "page-1", productFingerprint: "product-1" })
  );
  const check = async () => {
    await t.run((ctx) => ctx.db.patch(id, { nextCheckAt: 0 }));
    await t.action(internal.scheduler.runScheduledChecks, {});
  };
  return { ...seeded, check, scoreCalls: () => scoreCalls };
}

// The scraper may wait 75s for the proxy, then has 30s to load the page. Giving
// up sooner throws away a read that is already paid for, and pays for another.
test.each([[true, 135_000], [false, 90_000]])("a check through the proxy (%s) is given %i ms", async (proxyPreferred, limit) => {
  const timeout = vi.spyOn(AbortSignal, "timeout");
  const { t, id, check } = await onUnchangedPage([{ inStock: true, price: 29900, currency: "GBP" }]);
  await t.run((ctx) => ctx.db.patch(id, { proxyPreferred }));
  await check();
  expect(timeout.mock.calls[0]).toEqual([limit]);
});

// The second read that confirms a big drop has to happen even when the page
// has not changed since. If the held read advanced the fingerprint, the
// unchanged-page gate would skip every later read and the drop would never
// be confirmed.
test("a held big drop is confirmed on the next check of an unchanged page", async () => {
  const { check, alertsScheduled, scoreCalls } = await onUnchangedPage([{ inStock: true, price: 9900, currency: "GBP" }]);

  await check();
  expect(await alertsScheduled()).toBe(0);
  await check();
  expect(await alertsScheduled()).toBe(1);
  await check();
  expect(await alertsScheduled()).toBe(1);
  expect(scoreCalls()).toBe(2);
});

const HELD = { inStock: true, price: 9900, currency: "GBP" };
const NO_PRICE = { inStock: true, price: null, currency: null };

// A held price that stayed held for good would keep the old fingerprint, and
// force a paid read on every check, forever.
test("a held big drop whose confirming read shows another price is dropped at once", async () => {
  const { t, id, check, alertsScheduled, scoreCalls } = await onUnchangedPage([HELD, { ...HELD, price: 5000 }]);

  for (let i = 0; i < 4; i++) await check();

  expect(scoreCalls()).toBe(2);
  expect(await alertsScheduled()).toBe(0);
  const monitor = await t.run((ctx) => ctx.db.get(id));
  expect(monitor?.lastSeen).toEqual({ inStock: true, price: 29900, currency: "GBP" });
  expect(monitor?.productFingerprint).toBe("product-2");
});

test("a held big drop gives up after three confirming reads with no price", async () => {
  const { t, id, check, alertsScheduled, scoreCalls } = await onUnchangedPage([HELD, NO_PRICE]);

  for (let i = 0; i < 6; i++) await check();

  expect(scoreCalls()).toBe(4);
  expect(await alertsScheduled()).toBe(0);
  const monitor = await t.run((ctx) => ctx.db.get(id));
  expect(monitor?.lastSeen).toEqual({ inStock: true, price: 29900, currency: "GBP" });
  expect(monitor?.productFingerprint).toBe("product-2");
});

// One read that misses the price is a glitch, not a reason to lose a real sale.
test("a held big drop survives a confirming read with no price, and is confirmed by the next", async () => {
  const { check, alertsScheduled, scoreCalls } = await onUnchangedPage([HELD, NO_PRICE, HELD]);

  for (let i = 0; i < 4; i++) await check();

  expect(scoreCalls()).toBe(3);
  expect(await alertsScheduled()).toBe(1);
});

// A page that moves to a new currency and then stops changing would leave
// the switch unconfirmed, and the old price frozen, until the page next moved.
test("a read in a new currency is confirmed on the next check of an unchanged page", async () => {
  const { t, id, check, alertsScheduled, scoreCalls } = await onUnchangedPage([{ inStock: true, price: 35000, currency: "USD" }]);

  for (let i = 0; i < 3; i++) await check();

  expect(scoreCalls()).toBe(2);
  expect(await alertsScheduled()).toBe(0);
  const monitor = await t.run((ctx) => ctx.db.get(id));
  expect(monitor?.lastSeen).toEqual({ inStock: true, price: 35000, currency: "USD" });
  expect(monitor?.productFingerprint).toBe("product-2");
});

test("a read in a new currency gives up after three confirming reads with no price", async () => {
  const { t, id, check, scoreCalls } = await onUnchangedPage([{ inStock: true, price: 35000, currency: "USD" }, NO_PRICE]);

  for (let i = 0; i < 6; i++) await check();

  expect(scoreCalls()).toBe(4);
  const monitor = await t.run((ctx) => ctx.db.get(id));
  expect(monitor?.lastSeen).toEqual({ inStock: true, price: 29900, currency: "GBP" });
  expect(monitor?.productFingerprint).toBe("product-2");
});

/**
 * A product monitor whose page shows `pages` in turn, over and over. Every
 * read answers from the page's own words, unless `misread` says otherwise.
 * Returns the texts that were paid for.
 */
async function onChangingPage(pages: string[], misread: (text: string) => Partial<Stock> | null = () => ({})) {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  let checkNo = 0;
  const paid: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/api/quick-check")) {
      const text = pages[checkNo++ % pages.length]!;
      return Response.json({
        accessible: true, contentHash: `page-${checkNo}`, candidates: [], totalEntries: 1,
        product: { excerpt: text, hash: `hash of ${text}`, matched: true },
      });
    }
    if (url.endsWith("/api/score")) {
      const text: string = JSON.parse(String(init?.body)).candidates[0].snippet;
      paid.push(text);
      const wrong = misread(text);
      if (!wrong) return new Response("no credit", { status: 500 });
      const stock = { inStock: !text.includes("Sold out"), price: Number(/£(\d+)/.exec(text)![1]) * 100, currency: "GBP", ...wrong };
      return Response.json({
        scored: [{ title: "Sony WH-1000XM5", url: null, price: null, snippet: "", matchScore: 90, matchReason: "", stock }],
      });
    }
    return new Response("not mocked", { status: 500 });
  });
  const seeded = await seedProductMonitor(undefined, { priceDrop: true, backInStock: true });
  const { t, id } = seeded;
  await t.run((ctx) => ctx.db.patch(id, { lastAiExtractAt: Date.now(), checkCount: 5, contentFingerprint: "page-0" }));
  const checkAll = async () => {
    for (let i = 0; i < pages.length; i++) {
      await t.run((ctx) => ctx.db.patch(id, { nextCheckAt: 0 }));
      await t.action(internal.scheduler.runScheduledChecks, {});
    }
  };
  return { ...seeded, checkAll, paid };
}

// Prod, 24/12/2026: Coolblue shows one of about 12 layouts at random, so the
// product's text differed on every check. One monitor paid for 96 reads a day
// that all said the same price and stock.
describe("a product's text that was read before", () => {
  const A = "Rated 4,0/5 £300 In stock";
  const B = "Rated 8,0/10 £300 In stock";

  test("is not paid for again while it says what is already known", async () => {
    const { checkAll, paid, alertsScheduled } = await onChangingPage([A, B, A, B, B, A]);
    await checkAll();
    expect(paid).toEqual([A, B]);
    expect(await alertsScheduled()).toBe(0);
  });

  // The alert the owner is waiting for: the page goes back to the very words
  // it had before it sold out.
  test("is read again, and alerts, when the product had sold out since", async () => {
    const out = "Rated 4,0/5 £300 Sold out";
    const { checkAll, paid, alertsScheduled } = await onChangingPage([A, out, A]);
    await checkAll();
    expect(paid).toEqual([A, out, A]);
    expect(await alertsScheduled()).toBe(1);
  });

  test("is read again, and alerts, when the price had risen since", async () => {
    const dearer = "Rated 4,0/5 £350 In stock";
    const { checkAll, paid, alertsScheduled } = await onChangingPage([A, dearer, A]);
    await checkAll();
    expect(paid).toEqual([A, dearer, A]);
    expect(await alertsScheduled()).toBe(1);
  });

  // A failed read learned nothing. Remembered, it would silence the text for good.
  test("is read again when the first reads failed", async () => {
    let failures = 2;
    const { checkAll, paid } = await onChangingPage([A, B, A], () => (failures-- > 0 ? null : {}));
    await checkAll();
    expect(paid).toEqual([A, B, A]);
  });

  // A held price is settled by the next read, whatever text that is. Skipped,
  // the hold would outlive a page that had already gone back to normal.
  test("is read again while a big drop waits to be confirmed", async () => {
    const drop = "Rated 4,0/5 £100 In stock";
    const { t, id, checkAll, paid, alertsScheduled } = await onChangingPage([A, B, drop, A]);
    await checkAll();
    expect(paid).toEqual([A, B, drop, A]);
    expect(await alertsScheduled()).toBe(0);
    expect((await t.run((ctx) => ctx.db.get(id)))?.lastSeen?.pendingPrice).toBeUndefined();
  });

  // The page going back to the very text read before the drop settles it too.
  // Left held, the same misread days later would count as its confirmation.
  test("settles a held drop when the page returns to the last text read", async () => {
    const drop = "Rated 4,0/5 £100 In stock";
    const { checkAll, paid, alertsScheduled } = await onChangingPage([A, drop, A, drop]);
    await checkAll();
    expect(paid).toEqual([A, drop, A, drop]);
    expect(await alertsScheduled()).toBe(0);
  });

  // A failed read leaves its text as the last one seen. A known text shown
  // after it has to take that place, or the unread text never gets its read.
  test("does not hide a failed text that comes back after it", async () => {
    const cheaper = "Rated 4,0/5 £200 In stock";
    let fail = true;
    const { checkAll, paid, alertsScheduled } = await onChangingPage([A, cheaper, A, cheaper], (text) => {
      if (text !== cheaper || !fail) return {};
      fail = false;
      return null;
    });
    await checkAll();
    expect(paid).toEqual([A, cheaper, cheaper]);
    expect(await alertsScheduled()).toBe(1);
  });

  // The AI could not tell the stock once. Taken as "nothing new", a restocked
  // page would stay unread every time it came round.
  test("is read again when the AI could not make out what is known", async () => {
    let blind = true;
    const { checkAll, paid } = await onChangingPage([A, B, A, B], (text) => {
      if (text !== B || !blind) return {};
      blind = false;
      return { inStock: null };
    });
    await checkAll();
    expect(paid).toEqual([A, B, B]);
  });

  // A full read clears what checks had learned. With no paid read to put the
  // price back, the monitor page would show the full read's guess for 14 days.
  test("still puts the known price back on the monitor page after a full read", async () => {
    const { t, id, checkAll, paid } = await onChangingPage([A, B]);
    await checkAll();
    await t.run((ctx) => ctx.db.patch(id, { freshReads: [], productFingerprint: "other" }));
    await checkAll();
    expect(paid).toEqual([A, B]);
    expect((await t.run((ctx) => ctx.db.get(id)))?.freshReads).toMatchObject([{ price: 300, currency: "GBP", inStock: true }]);
  });

  // The AI reads stock and price in the light of the prompt: "the black one".
  // Turning an alert on clears the baseline, and needs a read to set a new one.
  test("is read again after the owner changes the prompt or the alerts", async () => {
    for (const edit of [{ prompt: "tell me when the white one is in stock" }, { alertOn: { priceDrop: true, backInStock: true } }]) {
      const { t, id, checkAll, paid } = await onChangingPage([A, B]);
      if (edit.alertOn) await t.run((ctx) => ctx.db.patch(id, { alertOn: { priceDrop: true } }));
      await checkAll();
      await t.run((ctx) => updateMonitorForUser(ctx, "user_1", id, edit));
      await checkAll();
      expect(paid).toEqual([A, B, A, B]);
    }
  });

  // A page with a countdown never repeats itself. Unbounded, the row would
  // grow on every check.
  test("is remembered for the last 30 texts only", async () => {
    const { t, id, checkAll } = await onChangingPage(Array.from({ length: 33 }, (_, i) => `Ends in ${i}s £300 In stock`));
    await checkAll();
    const readings = (await t.run((ctx) => ctx.db.get(id)))?.productReadings;
    expect(readings).toHaveLength(30);
    expect(readings?.at(-1)?.hash).toBe("hash of Ends in 32s £300 In stock");
  });
});

// The first change after a new monitor's scan was only ever used to learn what
// was on the page, so the cancellation it was waiting for never alerted.
test("a new monitor alerts on the first new entry, even if the page sat unchanged since its scan", async () => {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  const night = (date: string) => ({ title: `Hut, ${date}: space for 2 people`, url: `https://huts.test/?night=${date}`, price: null, snippet: "" });
  let page = { contentHash: "as scanned", candidates: [night("2027-04-05")] };
  const judged: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/api/quick-check")) return Response.json({ accessible: true, totalEntries: page.candidates.length, ...page });
    if (url.endsWith("/api/score")) {
      const { candidates } = JSON.parse(String(init?.body)) as { candidates: { title: string }[] };
      judged.push(...candidates.map((c) => c.title));
      return Response.json({ scored: candidates.map((c) => ({ ...c, matchScore: 95, matchReason: "" })) });
    }
    return new Response("not mocked", { status: 500 });
  });
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const id = await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "user_1", name: "Hut", url: "https://huts.test/", prompt: "any night", status: "active", checkInterval: "1h",
      schema: { items: [], matchConditions: {} }, matchCount: 1, passedKeys: ["an entry with no link"], checkCount: 1, contentFingerprint: "as scanned",
      lastAiExtractAt: Date.now(), createdAt: Date.now(), updatedAt: Date.now(),
    })
  );
  const check = async () => {
    await t.run((ctx) => ctx.db.patch(id, { nextCheckAt: 0 }));
    await t.action(internal.scheduler.runScheduledChecks, {});
    return (await t.run((ctx) => ctx.db.get(id)))!;
  };

  // What the scan already showed is learned in silence.
  const learned = await check();
  expect(learned.lastMatchAt).toBeUndefined();
  expect(judged).toEqual([]);
  // The page is as scanned, so its match is still there. The badge fell to 0.
  expect(learned.matchCount).toBe(1);

  page = { contentHash: "changed", candidates: [night("2027-04-05"), night("2027-02-09")] };
  expect((await check()).lastMatchAt).toBeDefined();
  expect(judged).toEqual(["Hut, 2027-02-09: space for 2 people"]);
});

// Its first read came from a retry, not the user's scan, and is just as blind
// to what appears before the next check. Later full reads keep the interval.
test("a listing first read by a retry is checked again soon, once", async () => {
  const { t, id } = await seedProductMonitor(undefined, undefined);
  const items = [{ title: "a", url: "https://shop.test/a" }, { title: "b", url: "https://shop.test/b" }];
  const fullRead = async () => {
    await t.mutation(internal.scheduler.recordCheckResult, {
      monitorId: id, hasNewMatches: false, matchCount: 0, totalItems: 2, matches: [], schema: { items }, aiExtracted: true, trackMatchKeys: true,
    });
    const m = (await t.run((ctx) => ctx.db.get(id)))!;
    return m.nextCheckAt! - m.lastCheckedAt!;
  };
  expect(await fullRead()).toBe(60_000);
  expect(await fullRead()).toBeGreaterThan(60_000);
});

/**
 * A listing monitor whose prompt asks for stock, on a page whose one matching
 * entry reads `stocks` in turn across checks. The page changes every check.
 */
// The real scorer marks a sold-out entry down when the prompt wants stock.
async function stockListing(stocks: boolean[], soldOutScore = 20) {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  let checkNo = 0;
  const readStockSent: boolean[] = [];
  const stockAt = () => stocks[Math.min(checkNo - 1, stocks.length - 1)]!;
  // The entry's own text says whether it is in stock, as on a real page.
  const entry = () => ({
    title: "Kingston FURY Beast 16GB DDR5-6000",
    url: "https://shop.test/kingston",
    price: 199,
    snippet: stockAt() ? "In stock" : "Sold out",
  });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/api/quick-check")) {
      checkNo++;
      return Response.json({ accessible: true, contentHash: `page-${checkNo}`, candidates: [entry()], totalEntries: 9 });
    }
    if (url.endsWith("/api/score")) {
      readStockSent.push(JSON.parse(String(init?.body)).readStock === true);
      const inStock = stockAt();
      return Response.json({
        scored: [{ ...entry(), matchScore: inStock ? 95 : soldOutScore, matchReason: "", stock: { inStock, price: 19900, currency: "NZD" } }],
      });
    }
    return new Response("not mocked", { status: 500 });
  });

  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const id = await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "user_1",
      name: "PC build: RAM",
      url: "https://shop.test/ram",
      prompt: "in stock at NZ$220 or less",
      status: "active",
      checkInterval: "1h",
      schema: { items: [], matchConditions: { mustInclude: ["Kingston"], priceMax: 220, inStockOnly: true } },
      matchCount: 0,
      candidateKeys: [],
      checkCount: 5,
      contentFingerprint: "page-0",
      lastAiExtractAt: Date.now(),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
  );
  const check = async () => {
    await t.run((ctx) => ctx.db.patch(id, { nextCheckAt: 0 }));
    await t.action(internal.scheduler.runScheduledChecks, {});
    return t.run((ctx) => ctx.db.get(id));
  };
  return { t, id, check, readStockSent };
}

// Story 2: a sold-out item the user asked for must alert when it comes back.
// Marking it seen while sold out meant it was never judged again.
test("a sold-out entry is judged again, and alerts when it comes back in stock", async () => {
  const { check, readStockSent } = await stockListing([false, false, true]);

  const first = await check();
  expect(first?.lastMatchAt).toBeUndefined();
  expect(first?.soldOutKeys).toEqual(["shop.test/kingston"]);
  expect((await check())?.lastMatchAt).toBeUndefined();
  expect((await check())?.lastMatchAt).toBeDefined();
  // Judged when new, then again only when its own text changed.
  expect(readStockSent).toEqual([true, true]);
});

// Each recheck is a paid scoring call. A sold-out entry whose own text has
// not changed cannot have come back, so it costs nothing, however often the
// rest of the page changes.
test("a sold-out entry is not rechecked while its own text is unchanged", async () => {
  const { check, readStockSent } = await stockListing([false]);
  for (let i = 0; i < 3; i++) await check();
  expect(readStockSent).toEqual([true]);
});

// A product's listing cannot alert on a restock of something beside the product.
test("a product's listing does not recheck a sold-out entry", async () => {
  const { t, id, check, readStockSent } = await stockListing([true]);
  await t.run(async (ctx) => {
    const groupId = await ctx.db.insert("monitorGroups", {
      userId: "user_1", name: "RAM", region: "NZ", alertOn: { priceDrop: true }, checkInterval: "1h", listings: [], createdAt: 0, updatedAt: 0,
    });
    await ctx.db.patch(id, { groupId, candidateKeys: ["shop.test/kingston"], soldOutKeys: ["shop.test/kingston"] });
  });
  await check();
  expect(readStockSent).toEqual([]);
});

// Once it alerted, the entry is seen like any other: no repeat every check.
test("an in-stock entry is judged once", async () => {
  const { check, readStockSent } = await stockListing([true]);
  await check();
  await check();
  expect(readStockSent).toEqual([true]);
});

// The score is the model's judgement; the stock read is a fact. A high score
// on a sold-out entry must not send an alert.
test("a sold-out entry never alerts, whatever it scored", async () => {
  const { check } = await stockListing([false], 95);
  expect((await check())?.lastMatchAt).toBeUndefined();
});

// The Computer Lounge pages list the product after a related item. The read
// must find the product by its own link, not take the first item on the page.
test("a product page with related items reads the product's stock, by its own title", async () => {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  const sent: { productTitle?: string }[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/api/quick-check")) {
      sent.push(JSON.parse(String(init?.body)));
      return Response.json({ accessible: true, contentHash: "page-1", candidates: [], totalEntries: 9 });
    }
    return new Response("not mocked", { status: 500 });
  });
  const page = "https://computerlounge.co.nz/products/noctua-nh-l9a-am5-cpu-cooler";
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "user_1",
      name: "PC build: Noctua",
      url: page,
      prompt: "back in stock up to NZ$95",
      status: "active",
      checkInterval: "1h",
      schema: {
        items: [
          { title: "Noctua NH-L9a-AM5 Chromax Black", url: "https://computerlounge.co.nz/products/noctua-nh-l9a-am5-chromax-black-cpu-cooler" },
          { title: "Noctua NH-L9a-AM5 Low Profile CPU Cooler", url: page },
        ],
      },
      matchCount: 0,
      alertOn: { backInStock: true },
      checkCount: 5,
      lastAiExtractAt: Date.now(),
      nextCheckAt: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
  );
  await t.action(internal.scheduler.runScheduledChecks, {});
  expect(sent[0]?.productTitle).toBe("Noctua NH-L9a-AM5 Low Profile CPU Cooler");
});

// A page full of sold-out matches must not starve a new arrival of its turn
// to be judged, and must not grow the per-check scoring bill without limit.
test("re-judging sold-out entries is capped, and new entries go first", async () => {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  const soldOut = Array.from({ length: 30 }, (_, i) => ({
    title: `Kingston kit ${i}`,
    url: `https://shop.test/kingston-${i}`,
    price: 199,
    snippet: "",
  }));
  const fresh = { title: "Kingston kit new", url: "https://shop.test/kingston-new", price: 199, snippet: "" };
  const judged: string[][] = [];
  let checkNo = 0;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/api/quick-check")) {
      checkNo++;
      return Response.json({ accessible: true, contentHash: `page-${checkNo}`, candidates: [...soldOut, fresh], totalEntries: 31 });
    }
    if (url.endsWith("/api/score")) {
      const { candidates } = JSON.parse(String(init?.body)) as { candidates: { url: string }[] };
      judged.push(candidates.map((c) => c.url));
      return Response.json({
        scored: candidates.map((c) => ({ ...c, matchScore: 20, matchReason: "", stock: { inStock: false, price: 19900, currency: "NZD" } })),
      });
    }
    return new Response("not mocked", { status: 500 });
  });
  const keys = soldOut.map((c) => c.url.replace("https://", ""));
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const id = await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "user_1",
      name: "RAM",
      url: "https://shop.test/ram",
      prompt: "in stock",
      status: "active",
      checkInterval: "1h",
      schema: { items: [], matchConditions: { mustInclude: ["Kingston"], inStockOnly: true } },
      matchCount: 0,
      candidateKeys: keys,
      soldOutKeys: keys,
      checkCount: 5,
      contentFingerprint: "page-0",
      lastAiExtractAt: Date.now(),
      nextCheckAt: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
  );
  await t.action(internal.scheduler.runScheduledChecks, {});
  expect(judged[0]).toEqual([fresh.url, ...soldOut.slice(0, 5).map((c) => c.url)]);

  // The next check moves on to the next five, so every sold-out entry gets a turn.
  await t.run((ctx) => ctx.db.patch(id, { nextCheckAt: 0 }));
  await t.action(internal.scheduler.runScheduledChecks, {});
  expect(judged[1]).toEqual(soldOut.slice(5, 10).map((c) => c.url));
});

// A recheck exists to catch a restock. When the scorer fails or reads no stock,
// nothing says it came back, so it must stay sold out: no alert, still queued.
test("a sold-out entry whose recheck reads no stock stays sold out", async () => {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  const entry = { title: "Kingston FURY Beast 16GB DDR5-6000", url: "https://shop.test/kingston", price: 199, snippet: "" };
  const answers = [
    () => new Response("down", { status: 500 }),
    () => Response.json({ scored: [{ ...entry, matchScore: 95, matchReason: "", stock: { inStock: null, price: 19900, currency: "NZD" } }] }),
  ];
  let checkNo = 0;
  let scoreCalls = 0;
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/api/quick-check")) {
      checkNo++;
      return Response.json({ accessible: true, contentHash: `page-${checkNo}`, candidates: [entry], totalEntries: 9 });
    }
    if (url.endsWith("/api/score")) {
      scoreCalls++;
      return answers[checkNo - 1]!();
    }
    return new Response("not mocked", { status: 500 });
  });
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const id = await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "user_1",
      name: "PC build: RAM",
      url: "https://shop.test/ram",
      prompt: "in stock at NZ$220 or less",
      status: "active",
      checkInterval: "1h",
      schema: { items: [], matchConditions: { mustInclude: ["Kingston"], inStockOnly: true } },
      matchCount: 0,
      candidateKeys: ["shop.test/kingston"],
      soldOutKeys: ["shop.test/kingston"],
      checkCount: 5,
      contentFingerprint: "page-0",
      lastAiExtractAt: Date.now(),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
  );
  for (let i = 0; i < answers.length; i++) {
    await t.run((ctx) => ctx.db.patch(id, { nextCheckAt: 0 }));
    await t.action(internal.scheduler.runScheduledChecks, {});
    const monitor = await t.run((ctx) => ctx.db.get(id));
    expect(monitor?.lastMatchAt).toBeUndefined();
    expect(monitor?.soldOutKeys).toEqual(["shop.test/kingston"]);
  }
  // The failed read is tried again; the blank one waits for the entry's own
  // text to change, or every page change would pay for it again.
  await t.run((ctx) => ctx.db.patch(id, { nextCheckAt: 0 }));
  await t.action(internal.scheduler.runScheduledChecks, {});
  expect(scoreCalls).toBe(2);
});

// The quick check alerted on it, so the next full read must not announce it again.
test("an entry a quick check alerted on is not announced again by the next full read", async () => {
  const { t, id, check } = await stockListing([true]);
  await t.run((ctx) => ctx.db.patch(id, { matchedKeys: [] }));
  expect((await check())?.matchedKeys).toEqual(["shop.test/kingston"]);
});

/** A monitor on a page with Kingston sold out per quick checks, due a full read that returns `items`. */
async function fullReadAfterQuickChecks(items: Record<string, unknown>[]) {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/api/quick-check")) return Response.json({ accessible: true, contentHash: "page-2", candidates: [], totalEntries: 1 });
    if (url.endsWith("/api/extract")) {
      return Response.json({ schema: { items, matchConditions: { inStockOnly: true } }, matches: [], totalItems: items.length, contentHash: "page-2" });
    }
    return new Response("not mocked", { status: 500 });
  });
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const id = await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "user_1", name: "RAM", url: "https://shop.test/ram", prompt: "in stock", status: "active", checkInterval: "1h",
      schema: { items: [], matchConditions: { inStockOnly: true } }, matchCount: 0, matchedKeys: [],
      candidateKeys: ["shop.test/kingston"], soldOutKeys: ["shop.test/kingston"],
      checkCount: 5, contentFingerprint: "page-1", lastAiExtractAt: 0, nextCheckAt: 0, createdAt: Date.now(), updatedAt: Date.now(),
    })
  );
  await t.action(internal.scheduler.runScheduledChecks, {});
  return (await t.run((ctx) => ctx.db.get(id)))?.soldOutKeys;
}

// A full read that does not say the entry is back must not drop it from the
// rechecks: it is already seen, so nothing else would ever judge it again.
test("a full read keeps a sold-out entry it did not read as back in stock", async () => {
  expect(await fullReadAfterQuickChecks([{ title: "Kingston", url: "https://shop.test/kingston", inStock: null }])).toEqual(["shop.test/kingston"]);
  expect(await fullReadAfterQuickChecks([])).toEqual(["shop.test/kingston"]);
});

test("a full read drops a sold-out entry it reads as back in stock", async () => {
  expect(await fullReadAfterQuickChecks([{ title: "Kingston", url: "https://shop.test/kingston", inStock: true }])).toEqual([]);
});

/**
 * The scraper calls one check makes, against a quick check that sends `text`
 * back, or no text like a scraper from before. The drift refresh is due
 * unless `lastAiExtractAt` says the AI has just read the page.
 */
async function checkCalls(text?: string, lastAiExtractAt = 0) {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    calls.push({ path, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    if (path === "/api/quick-check") return Response.json({ accessible: true, contentHash: "page-2", candidates: [], totalEntries: 1, ...(text === undefined ? {} : { text }) });
    if (path === "/api/extract") return Response.json({ schema: { items: [], matchConditions: {} }, matches: [], totalItems: 0, contentHash: "page-2" });
    return new Response("not mocked", { status: 500 });
  });
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "user_1", name: "RAM", url: "https://shop.test/ram", prompt: "16GB RAM", status: "active", checkInterval: "1h",
      schema: { items: [], matchConditions: {} }, matchCount: 0, checkCount: 5, contentFingerprint: "page-1",
      lastAiExtractAt, nextCheckAt: 0, createdAt: Date.now(), updatedAt: Date.now(),
    })
  );
  await t.action(internal.scheduler.runScheduledChecks, {});
  return calls;
}

// The quick check has just fetched the page. Fetching it again for the AI
// read cost a second Scrapfly call on a proxy monitor, with one counted.
test("a drift refresh hands the quick check's text to the AI read instead of fetching the page again", async () => {
  const calls = await checkCalls("Kingston FURY 16GB £199");
  expect(calls.map((c) => c.path)).toEqual(["/api/quick-check", "/api/extract"]);
  expect(calls[0]?.body.includeText).toBe(true);
  expect(calls[1]?.body.scrapedText).toBe("Kingston FURY 16GB £199");
});

// A Great Walk's link does not say which walk, and its name is often the only place that does.
test("both calls carry the monitor's name and prompt", async () => {
  const calls = await checkCalls();
  expect(calls.map((c) => c.body.about)).toEqual(["RAM 16GB RAM", "RAM 16GB RAM"]);
});

// The scraper and Convex deploy in no fixed order. A scraper that sends no
// text back must still get a full read, which then fetches the page itself.
test("a drift refresh against a scraper that sends no text still runs the AI read", async () => {
  const calls = await checkCalls();
  expect(calls.map((c) => c.path)).toEqual(["/api/quick-check", "/api/extract"]);
  expect(calls[1]?.body).not.toHaveProperty("scrapedText");
});

// Only the drift refresh reads the text. Asked for on every check, each one
// would pull the whole page into the Convex action for nothing.
test("a check with no drift refresh due does not ask for the page text", async () => {
  const calls = await checkCalls(undefined, Date.now());
  expect(calls.map((c) => c.path)).toEqual(["/api/quick-check"]);
  expect(calls[0]?.body).not.toHaveProperty("includeText");
});

// The stock alert already reports a product page's restock. A recheck would
// send a second alert for the same event.
test("a product page with a stock alert gets no sold-out rechecks", async () => {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  const page = "https://shop.test/kingston";
  const entry = { title: "Kingston FURY Beast", url: page, price: 199, snippet: "" };
  // A related item new to the page, so the check scores and writes.
  const related = { title: "Kingston FURY Renegade", url: "https://shop.test/renegade", price: 249, snippet: "" };
  const judged: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/api/quick-check")) return Response.json({ accessible: true, contentHash: "page-2", candidates: [entry, related], totalEntries: 2 });
    if (url.endsWith("/api/score")) {
      const { candidates } = JSON.parse(String(init?.body)) as { candidates: { url: string }[] };
      judged.push(...candidates.map((c) => c.url));
      return Response.json({
        scored: candidates.map((c) => ({ ...c, matchScore: 20, matchReason: "", stock: { inStock: true, price: 24900, currency: "NZD" } })),
      });
    }
    return new Response("not mocked", { status: 500 });
  });
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const id = await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "user_1", name: "RAM", url: page, prompt: "in stock", status: "active", checkInterval: "1h",
      schema: { items: [{ title: "Kingston FURY Beast", url: page }], matchConditions: { inStockOnly: true } },
      matchCount: 0, alertOn: { backInStock: true }, candidateKeys: ["shop.test/kingston"], soldOutKeys: ["shop.test/kingston"],
      productFingerprint: "same", checkCount: 5, contentFingerprint: "page-1", lastAiExtractAt: Date.now(), nextCheckAt: 0,
      createdAt: Date.now(), updatedAt: Date.now(),
    })
  );
  await t.action(internal.scheduler.runScheduledChecks, {});
  expect(judged).toEqual([related.url]);
  // The queue is kept, for if the stock alert is turned off later.
  expect((await t.run((ctx) => ctx.db.get(id)))?.soldOutKeys).toEqual(["shop.test/kingston"]);
});

// The prompt asked for stock, and the scorer could not read it. The alert
// must say so, or it reads as an in-stock match.
test("a quick-check alert with no stock read says stock was not shown", async () => {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  const entry = { title: "Kingston FURY Beast 16GB DDR5-6000", url: "https://shop.test/kingston", price: 199, snippet: "NZ$199" };
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/api/quick-check")) return Response.json({ accessible: true, contentHash: "page-2", candidates: [entry], totalEntries: 9 });
    if (url.endsWith("/api/score")) {
      return Response.json({ scored: [{ ...entry, matchScore: 90, matchReason: "", stock: { inStock: null, price: 19900, currency: "NZD" } }] });
    }
    return new Response("not mocked", { status: 500 });
  });
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const id = await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "user_1", name: "PC build: RAM", url: "https://shop.test/ram", prompt: "in stock", status: "active", checkInterval: "1h",
      schema: { items: [], matchConditions: { mustInclude: ["Kingston"], inStockOnly: true } }, matchCount: 0, candidateKeys: [],
      checkCount: 5, contentFingerprint: "page-1", lastAiExtractAt: Date.now(), nextCheckAt: 0, createdAt: Date.now(), updatedAt: Date.now(),
    })
  );
  await t.action(internal.scheduler.runScheduledChecks, {});
  // The alert's note is built from the stored matches.
  const [row] = await t.run((ctx) => ctx.db.query("scrapeResults").withIndex("by_monitorId", (q) => q.eq("monitorId", id)).collect());
  expect(stockNotShownNote(row!.matches, { inStockOnly: true })).toMatch(/Stock not shown/);
});

// The prompt asks for stock and the scorer did not answer. Alerting on every
// new entry would send sold-out ones too. They wait for the next check instead.
test("a stock-aware check whose scoring fails holds new entries for the next check", async () => {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  const entry = { title: "Kingston FURY Beast 16GB DDR5-6000", url: "https://shop.test/kingston", price: 199, snippet: "Sold out" };
  let checkNo = 0;
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/api/quick-check")) {
      checkNo++;
      return Response.json({ accessible: true, contentHash: `page-${checkNo}`, candidates: [entry], totalEntries: 9 });
    }
    if (url.endsWith("/api/score")) {
      if (checkNo === 1) return new Response("down", { status: 500 });
      return Response.json({ scored: [{ ...entry, matchScore: 20, matchReason: "", stock: { inStock: false, price: 19900, currency: "NZD" } }] });
    }
    return new Response("not mocked", { status: 500 });
  });
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const id = await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "user_1", name: "PC build: RAM", url: "https://shop.test/ram", prompt: "in stock", status: "active", checkInterval: "1h",
      schema: { items: [], matchConditions: { mustInclude: ["Kingston"], inStockOnly: true } }, matchCount: 0, candidateKeys: [],
      checkCount: 5, contentFingerprint: "page-0", lastAiExtractAt: Date.now(), createdAt: Date.now(), updatedAt: Date.now(),
    })
  );
  const check = async () => {
    await t.run((ctx) => ctx.db.patch(id, { nextCheckAt: 0 }));
    await t.action(internal.scheduler.runScheduledChecks, {});
    return t.run((ctx) => ctx.db.get(id));
  };
  const failed = await check();
  expect(failed?.lastMatchAt).toBeUndefined();
  expect(failed?.candidateKeys).toEqual([]);
  // Judged on the next check: sold out, so queued, and still no alert.
  const judged = await check();
  expect(judged?.lastMatchAt).toBeUndefined();
  expect(judged?.soldOutKeys).toEqual(["shop.test/kingston"]);
});

// A product page with stock or price alerts reports its product through
// them. Announced as a match as well, one restock or price drop would alert
// twice, whichever read saw it first. Related items still alert as matches.
test("a full read never announces the product itself when its stock or price alerts are on", async () => {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  const page = "https://shop.test/noctua";
  const product = { title: "Noctua NH-L9a-AM5", url: page, price: 89, inStock: true };
  const related = { title: "Noctua NH-L12S", url: "https://shop.test/l12s", price: 109, inStock: true };
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/api/quick-check")) return Response.json({ accessible: true, contentHash: "page-2", candidates: [], totalEntries: 2 });
    if (url.endsWith("/api/extract")) {
      return Response.json({ schema: { items: [product, related], matchConditions: { inStockOnly: true } }, matches: [product, related], totalItems: 2, contentHash: "page-2" });
    }
    return new Response("not mocked", { status: 500 });
  });
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const id = await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "user_1", name: "Noctua", url: page, prompt: "back in stock", status: "active", checkInterval: "1h",
      schema: { items: [{ ...product, inStock: false }, related], matchConditions: { inStockOnly: true } }, matchCount: 0,
      alertOn: { backInStock: true }, matchedKeys: [], checkCount: 5, contentFingerprint: "page-1", lastAiExtractAt: 0, nextCheckAt: 0,
      createdAt: Date.now(), updatedAt: Date.now(),
    })
  );
  await t.action(internal.scheduler.runScheduledChecks, {});
  const [row] = await t.run((ctx) => ctx.db.query("scrapeResults").withIndex("by_monitorId", (q) => q.eq("monitorId", id)).collect());
  expect(row?.newMatchKeys).toEqual(["shop.test/l12s"]);
});

// Only a stock alert reports a restock. With price alerts alone, the full
// read's match is the only alert the restock gets, so it must not be dropped.
test("a full read announces the product's restock when only price alerts are on", async () => {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  const page = "https://shop.test/noctua";
  const product = { title: "Noctua NH-L9a-AM5", url: page, price: 89, inStock: true };
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/api/quick-check")) return Response.json({ accessible: true, contentHash: "page-2", candidates: [], totalEntries: 1 });
    if (url.endsWith("/api/extract")) {
      return Response.json({ schema: { items: [product], matchConditions: { inStockOnly: true } }, matches: [product], totalItems: 1, contentHash: "page-2" });
    }
    return new Response("not mocked", { status: 500 });
  });
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const id = await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "user_1", name: "Noctua", url: page, prompt: "in stock under NZ$95", status: "active", checkInterval: "1h",
      schema: { items: [{ ...product, inStock: false }], matchConditions: { inStockOnly: true } }, matchCount: 0,
      alertOn: { priceBelow: { amount: 9500, currency: "NZD" } }, matchedKeys: [], checkCount: 5, contentFingerprint: "page-1",
      lastAiExtractAt: 0, nextCheckAt: 0, createdAt: Date.now(), updatedAt: Date.now(),
    })
  );
  await t.action(internal.scheduler.runScheduledChecks, {});
  const [row] = await t.run((ctx) => ctx.db.query("scrapeResults").withIndex("by_monitorId", (q) => q.eq("monitorId", id)).collect());
  expect(row?.newMatchKeys).toEqual(["shop.test/noctua"]);
});

// Without "in stock only", a restock makes no new match: the product matched
// while sold out too. So a new match there is a price change, the only alert
// it gets when price alerts are off, and it must not be dropped.
test("a full read announces the product's price crossing when only the stock alert is on", async () => {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  const page = "https://shop.test/noctua";
  const product = { title: "Noctua NH-L9a-AM5", url: page, price: 89, inStock: true };
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/api/quick-check")) return Response.json({ accessible: true, contentHash: "page-2", candidates: [], totalEntries: 1 });
    if (url.endsWith("/api/extract")) {
      return Response.json({ schema: { items: [product], matchConditions: { priceMax: 95 } }, matches: [product], totalItems: 1, contentHash: "page-2" });
    }
    return new Response("not mocked", { status: 500 });
  });
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const id = await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "user_1", name: "Noctua", url: page, prompt: "under NZ$95", status: "active", checkInterval: "1h",
      schema: { items: [{ ...product, price: 99 }], matchConditions: { priceMax: 95 } }, matchCount: 0,
      alertOn: { backInStock: true }, lastSeen: { inStock: true }, matchedKeys: [], checkCount: 5, contentFingerprint: "page-1",
      lastAiExtractAt: 0, nextCheckAt: 0, createdAt: Date.now(), updatedAt: Date.now(),
    })
  );
  await t.action(internal.scheduler.runScheduledChecks, {});
  const [row] = await t.run((ctx) => ctx.db.query("scrapeResults").withIndex("by_monitorId", (q) => q.eq("monitorId", id)).collect());
  expect(row?.newMatchKeys).toEqual(["shop.test/noctua"]);
});

type Offer = { title: string; url: string; price: number | null; snippet: string };

/**
 * A listing monitor with no stock condition, whose page shows `pages[n]` on
 * check n+1 (the last repeats) and changes every check, unless `still`. The scorer
 * gives each entry `score(entry)`. Returns the URLs sent to each scoring call.
 */
async function offerListing(pages: Offer[][], score: (entry: Offer) => number | null, seed: Partial<Doc<"monitors">> = {}, still = false) {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  let checkNo = 0;
  const judged: string[][] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/api/quick-check")) {
      checkNo++;
      const candidates = pages[Math.min(checkNo - 1, pages.length - 1)]!;
      const contentHash = `page-${still ? Math.min(checkNo, pages.length) : checkNo}`;
      return Response.json({ accessible: true, contentHash, candidates, totalEntries: candidates.length });
    }
    if (url.endsWith("/api/score")) {
      const { candidates } = JSON.parse(String(init?.body)) as { candidates: Offer[] };
      judged.push(candidates.map((c) => c.url));
      return Response.json({ scored: candidates.map((c) => ({ ...c, matchScore: score(c), matchReason: "" })) });
    }
    return new Response("not mocked", { status: 500 });
  });
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const id = await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "user_1",
      name: "PC build: motherboard",
      url: "https://pricespy.co.nz/product.php?p=1",
      prompt: "Any shop offers the Gigabyte B650I AX for under NZ$310.",
      status: "active",
      checkInterval: "1h",
      schema: { items: [], matchConditions: { mustInclude: ["B650I"], priceMax: 310 } },
      matchCount: 0,
      candidateKeys: [],
      matchedKeys: [],
      checkCount: 5,
      contentFingerprint: "page-0",
      lastAiExtractAt: Date.now(),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      ...seed,
    })
  );
  const check = async () => {
    await t.run((ctx) => ctx.db.patch(id, { nextCheckAt: 0 }));
    await t.action(internal.scheduler.runScheduledChecks, {});
    return t.run((ctx) => ctx.db.get(id));
  };
  return { t, id, check, judged };
}

const pbtech = (price: number): Offer => ({ title: "PB Tech B650I AX", url: "https://pricespy.co.nz/go/pbtech", price, snippet: "In stock" });
const under310 = (entry: Offer) => (entry.price !== null && entry.price < 310 ? 90 : 20);

// Prod, 14/11/2026: PB Tech dropped the motherboard to $309.35, under the
// user's $310. Its offer had been seen before, and a seen entry was never
// judged again, so the prompt never alerted.
test("a seen entry that has not alerted is judged again when its price changes, and alerts once it qualifies", async () => {
  const { check, judged } = await offerListing([[pbtech(329)], [pbtech(329)], [pbtech(309.35)]], under310, {
    candidateKeys: ["pricespy.co.nz/go/pbtech"],
  });
  // No price on record yet, then the same price: nothing to judge.
  expect((await check())?.lastMatchAt).toBeUndefined();
  expect((await check())?.lastMatchAt).toBeUndefined();
  expect(judged).toEqual([]);

  expect((await check())?.lastMatchAt).toBeDefined();
  expect(judged).toEqual([["https://pricespy.co.nz/go/pbtech"]]);
});

// Each judgement is a paid call, and an entry that already alerted would
// alert again on every price wobble.
test("an entry that already alerted is not judged again when its price changes", async () => {
  const { check, judged } = await offerListing([[pbtech(305)], [pbtech(299)]], under310, {
    candidateKeys: ["pricespy.co.nz/go/pbtech"],
    passedKeys: ["pricespy.co.nz/go/pbtech"],
  });
  await check();
  await check();
  expect(judged).toEqual([]);
});

// A scoring outage lets new entries through unjudged. A seen entry has
// already had its judgement, so an unjudged price change must not alert, and
// must be judged again on the next check.
test("a price change the scorer did not judge does not alert, and is judged next check", async () => {
  let fail = true;
  const { check, judged } = await offerListing([[pbtech(329)], [pbtech(309)]], (e) => (fail ? null : under310(e)), {
    candidateKeys: ["pricespy.co.nz/go/pbtech"],
  });
  await check();
  expect((await check())?.lastMatchAt).toBeUndefined();
  fail = false;
  expect((await check())?.lastMatchAt).toBeDefined();
  expect(judged).toHaveLength(2);
});

// Prod, 31/12/2026: the scorer failed on two free campsite nights. They were
// left for the next check, which found the page unchanged and never looked.
describe("an entry left for the next check is judged there, though the page has not changed", () => {
  const wantsStock = { schema: { items: [], matchConditions: { mustInclude: ["B650I"], inStockOnly: true } } };

  test("a new one the scorer did not judge", async () => {
    let fail = true;
    const { check, judged } = await offerListing([[pbtech(305)]], (e) => (fail ? null : under310(e)), wantsStock, true);
    expect((await check())?.lastMatchAt).toBeUndefined();
    fail = false;
    expect((await check())?.lastMatchAt).toBeDefined();
    // Judged now, so an unchanged page costs nothing again.
    await check();
    expect(judged).toHaveLength(2);
  });

  test("a new one past the most judged in one check", async () => {
    const offers = Array.from({ length: 26 }, (_, i): Offer => ({ ...pbtech(400), url: `https://pricespy.co.nz/go/${i}` }));
    const { check, judged } = await offerListing([offers], under310, {}, true);
    for (let i = 0; i < 3; i++) await check();
    expect(judged.map((urls) => urls.length)).toEqual([25, 1]);
  });

  test("a price change the scorer did not judge", async () => {
    let fail = true;
    const { check } = await offerListing([[pbtech(329)], [pbtech(309)]], (e) => (fail ? null : under310(e)), {
      candidateKeys: ["pricespy.co.nz/go/pbtech"],
    }, true);
    await check();
    expect((await check())?.lastMatchAt).toBeUndefined();
    fail = false;
    expect((await check())?.lastMatchAt).toBeDefined();
  });

  test("a sold-out one past the most rechecked in one check", async () => {
    const offers = Array.from({ length: 11 }, (_, i): Offer => ({ ...pbtech(305), url: `https://pricespy.co.nz/go/${i}` }));
    const keys = offers.map((o) => o.url.replace("https://", ""));
    const { check, judged } = await offerListing([offers], () => 20, { ...wantsStock, candidateKeys: keys, soldOutKeys: keys }, true);
    for (let i = 0; i < 3; i++) await check();
    expect(new Set(judged.flat()).size).toBe(11);
  });
});

// A product's listing alerts on stock and price through its product read, never
// on its page's entries, so judging them again would buy nothing.
test("a product's listing does not judge seen entries again on a price change", async () => {
  const { t, check, judged } = await offerListing([[pbtech(329)], [pbtech(309)]], under310, {
    candidateKeys: ["pricespy.co.nz/go/pbtech"],
  });
  const groupId = await t.run((ctx) =>
    ctx.db.insert("monitorGroups", {
      userId: "user_1", name: "B650I", region: "NZ", alertOn: { priceDrop: true }, checkInterval: "1h", listings: [], createdAt: 0, updatedAt: 0,
    })
  );
  await t.run(async (ctx) => {
    const [monitor] = await ctx.db.query("monitors").collect();
    await ctx.db.patch(monitor!._id, { groupId });
  });
  await check();
  await check();
  expect(judged).toEqual([]);
});

// Nor would judging the new ones: related items and other sellers on the page
// were 10 US dollars a month of one account's reads, and could never alert.
test("a product's listing does not judge new entries on its page", async () => {
  const other: Offer = { title: "Mighty Ape B650I AX", url: "https://pricespy.co.nz/go/mightyape", price: 305, snippet: "In stock" };
  const { t, check, judged } = await offerListing([[pbtech(329)], [pbtech(329), other]], under310, {
    candidateKeys: ["pricespy.co.nz/go/pbtech"],
  });
  const groupId = await t.run((ctx) =>
    ctx.db.insert("monitorGroups", {
      userId: "user_1", name: "B650I", region: "NZ", alertOn: { priceDrop: true }, checkInterval: "1h", listings: [], createdAt: 0, updatedAt: 0,
    })
  );
  await t.run(async (ctx) => {
    const [monitor] = await ctx.db.query("monitors").collect();
    await ctx.db.patch(monitor!._id, { groupId });
  });
  await check();
  const after = await check();
  expect(judged).toEqual([]);
  // Seen, so it is not news if the monitor ever leaves the product.
  expect(after?.candidateKeys).toContain("pricespy.co.nz/go/mightyape");
});

// Prod, 14/11/2026: the motherboard showed 4 matches that were a category
// link, two info pages and one offer, none of which the AI had passed.
test("the match count is the entries on the page that passed the AI, not every keyword hit", async () => {
  const info = (n: number): Offer => ({ title: `B650I info ${n}`, url: `https://pricespy.co.nz/info/${n}`, price: null, snippet: "" });
  const kept: Offer = { title: "Mighty Ape B650I AX", url: "https://pricespy.co.nz/go/mightyape", price: 305, snippet: "In stock" };
  const { check } = await offerListing([[info(1), info(2), pbtech(329), kept], [info(1), info(2), pbtech(329), kept, info(3)]], under310, {
    candidateKeys: ["pricespy.co.nz/go/pbtech"],
  });
  // Two new info pages fail, the new Mighty Ape offer passes, PB Tech is seen.
  expect((await check())?.matchCount).toBe(1);
  // Still on the page, still counted, though not judged again.
  expect((await check())?.matchCount).toBe(1);
  // Nothing new at all: the count still comes from what passed.
  expect((await check())?.matchCount).toBe(1);
});

// A first scan clears matchedKeys, and only a full read 14 days on rebuilds
// it. What the first scan passed has to count, and must not be judged again
// on a price change, all through that time.
test("a first scan's matches count and are not judged again until the next full read", async () => {
  const kept: Offer = { title: "Mighty Ape B650I AX", url: "https://pricespy.co.nz/go/mightyape", price: 305, snippet: "In stock" };
  const { check, judged } = await offerListing([[{ ...kept, price: 299 }]], under310, {
    candidateKeys: ["pricespy.co.nz/go/mightyape"],
    candidatePrices: [{ key: "pricespy.co.nz/go/mightyape", price: 305 }],
    matchedKeys: undefined,
    passedKeys: ["pricespy.co.nz/go/mightyape"],
  });
  expect((await check())?.matchCount).toBe(1);
  expect(judged).toEqual([]);
});

// Monitors from before passedKeys have only matchedKeys to go on.
test("without passedKeys, what matchedKeys holds counts", async () => {
  const kept: Offer = { title: "Mighty Ape B650I AX", url: "https://pricespy.co.nz/go/mightyape", price: 305, snippet: "In stock" };
  const { check } = await offerListing([[kept]], under310, {
    candidateKeys: ["pricespy.co.nz/go/mightyape"],
    matchedKeys: ["pricespy.co.nz/go/mightyape"],
  });
  expect((await check())?.matchCount).toBe(1);
});

test("what a quick check passes is added to passedKeys, and a full read replaces them", async () => {
  const kept: Offer = { title: "Mighty Ape B650I AX", url: "https://pricespy.co.nz/go/mightyape", price: 305, snippet: "In stock" };
  const { t, id, check } = await offerListing([[kept]], under310, { passedKeys: ["shop.test/older"] });
  expect((await check())?.passedKeys).toEqual(["shop.test/older", "pricespy.co.nz/go/mightyape"]);

  await t.mutation(internal.scheduler.recordCheckResult, {
    monitorId: id, hasNewMatches: true, matchCount: 1, totalItems: 3, matches: [{ title: "Only", url: "https://shop.test/only" }], trackMatchKeys: true,
  });
  expect((await t.run((ctx) => ctx.db.get(id)))?.passedKeys).toEqual(["shop.test/only"]);
});

// A price change can only bring an entry into a prompt that bounds the price.
// On pages whose prices move on every load, judging them all would buy a
// scoring call every check.
test("a prompt with no price limit does not judge seen entries again on a price change", async () => {
  const { check, judged } = await offerListing([[pbtech(329)], [pbtech(309)]], under310, {
    candidateKeys: ["pricespy.co.nz/go/pbtech"],
    schema: { items: [], matchConditions: { mustInclude: ["B650I"] } },
  });
  await check();
  await check();
  expect(judged).toEqual([]);
});

// The product read already alerts on its price. Judging the product's own
// entry again would send the same drop a second time, as a match.
test("a product page with a price alert does not judge entries again on a price change", async () => {
  const page = "https://shop.test/b650i";
  const own: Offer = { title: "Gigabyte B650I AX", url: page, price: 329, snippet: "In stock" };
  const { check, judged } = await offerListing([[own], [{ ...own, price: 299 }]], under310, {
    url: page,
    alertOn: { priceDrop: true },
    candidateKeys: ["shop.test/b650i"],
    schema: { items: [{ title: own.title, url: page }], matchConditions: { mustInclude: ["B650I"], priceMax: 310 } },
  });
  await check();
  await check();
  expect(judged).toEqual([]);
});

// A queued sold-out entry is the restock queue's to judge, which needs a read
// that says it is back. Judged as repriced, a blank stock read let it alert.
test("an entry in the sold-out queue is not judged again as repriced", async () => {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  const entries = Array.from({ length: 6 }, (_, i) => ({ title: `Kingston kit ${i}`, url: `https://shop.test/k-${i}`, price: 199, snippet: "" }));
  const judged: string[][] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/api/quick-check")) {
      return Response.json({ accessible: true, contentHash: "page-1", candidates: entries, totalEntries: 6 });
    }
    if (url.endsWith("/api/score")) {
      const { candidates } = JSON.parse(String(init?.body)) as { candidates: Offer[] };
      judged.push(candidates.map((c) => c.url));
      return Response.json({ scored: candidates.map((c) => ({ ...c, matchScore: 90, matchReason: "", stock: { inStock: null, price: null, currency: null } })) });
    }
    return new Response("not mocked", { status: 500 });
  });
  const keys = entries.map((c) => c.url.replace("https://", ""));
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const id = await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "user_1", name: "RAM", url: "https://shop.test/ram", prompt: "in stock under $220", status: "active", checkInterval: "1h",
      schema: { items: [], matchConditions: { mustInclude: ["Kingston"], priceMax: 220, inStockOnly: true } },
      matchCount: 0, candidateKeys: keys, soldOutKeys: keys, matchedKeys: [],
      candidatePrices: keys.map((key) => ({ key, price: 219 })),
      checkCount: 5, contentFingerprint: "page-0", lastAiExtractAt: Date.now(), nextCheckAt: 0, createdAt: Date.now(), updatedAt: Date.now(),
    })
  );
  await t.action(internal.scheduler.runScheduledChecks, {});
  expect(judged[0]).toHaveLength(5);
  expect((await t.run((ctx) => ctx.db.get(id)))?.lastMatchAt).toBeUndefined();
});

// Prod, 14/11/2026: a product's first read is a full read, which records no
// price or stock. Only a quick check's product read does, and on a 24h
// interval that was a day away, so get_product showed nulls all day.
test("a product monitor's first full read brings its first price and stock read forward", async () => {
  const { t, id } = await seedProductMonitor(undefined);
  await t.run((ctx) => ctx.db.patch(id, { checkInterval: "24h" }));
  const now = Date.now();
  await t.mutation(internal.scheduler.recordCheckResult, {
    monitorId: id, hasNewMatches: false, matchCount: 0, totalItems: 1, matches: [], aiExtracted: true, trackMatchKeys: true,
    schema: { items: [{ title: "Sony WH-1000XM5" }] },
  });
  const read = await t.run((ctx) => ctx.db.get(id));
  expect(read?.nextCheckAt).toBeGreaterThanOrEqual(now + 60_000);
  expect(read?.nextCheckAt).toBeLessThan(now + 120_000);

  // Once it has a reading, the interval applies as usual.
  await t.run((ctx) => ctx.db.patch(id, { lastSeen: { inStock: true } }));
  await t.mutation(internal.scheduler.recordCheckResult, {
    monitorId: id, hasNewMatches: false, matchCount: 0, totalItems: 1, matches: [], aiExtracted: true, trackMatchKeys: true,
  });
  expect((await t.run((ctx) => ctx.db.get(id)))?.nextCheckAt).toBeGreaterThan(now + 23 * 3_600_000);
});

// Prod, 15/11/2026: a dead Warehouse listing never got a reading, so every
// forced full read booked another early read. It looped every 14 minutes on
// a 24h interval: 119 checks in 12 hours, each a Scrapfly call and an AI read.
test("only a product monitor's first full read brings a price and stock read forward", async () => {
  const { t, id } = await seedProductMonitor(undefined);
  await t.run((ctx) => ctx.db.patch(id, { checkInterval: "24h", lastAiExtractAt: Date.now() - 3_600_000 }));
  const now = Date.now();
  await t.mutation(internal.scheduler.recordCheckResult, {
    monitorId: id, hasNewMatches: false, matchCount: 0, totalItems: 1, matches: [], aiExtracted: true, trackMatchKeys: true,
  });
  expect((await t.run((ctx) => ctx.db.get(id)))?.nextCheckAt).toBeGreaterThan(now + 23 * 3_600_000);
});

// Prod, 19/11/2026: an agent asked "is this a good price?" and PageAlert kept
// only the latest. Each accepted price change is kept, so get_product can
// give the range over 30 and 90 days.
describe("price history", () => {
  const history = async (t: Awaited<ReturnType<typeof seedProductMonitor>>["t"], id: Doc<"monitors">["_id"]) =>
    (await t.run((ctx) => ctx.db.query("priceReads").withIndex("by_monitorId", (q) => q.eq("monitorId", id)).collect())).map(
      (r) => `${r.price} ${r.currency}`
    );

  test("records the first price read, then each change, never a repeat or a missing price", async () => {
    const { t, id, read } = await seedProductMonitor({ inStock: true, price: 10000, currency: "GBP" });
    await read(true, { price: 10000 });
    await read(true, { price: 10000 });
    await read(true, { price: 9000 });
    await read(true);
    expect(await history(t, id)).toEqual(["10000 GBP", "9000 GBP"]);
  });

  // A held fall of more than half is often a misread. Kept before it is
  // confirmed, it would set the 90-day low.
  test("records a big drop only once a second read confirms it", async () => {
    const { t, id, read } = await seedProductMonitor({ inStock: true, price: 10000, currency: "GBP" });
    await read(true, { price: 4000 });
    expect(await history(t, id)).toEqual(["10000 GBP"]);
    await read(true, { price: 4000 });
    expect(await history(t, id)).toEqual(["10000 GBP", "4000 GBP"]);
  });
});

/**
 * A listing monitor that has already told its owner about two jobs, on a page
 * of 11 entries that reads as each of `pages` in turn. "wall" is the page as a
 * consent wall or soft block leaves it: accessible, with one entry and none
 * of the listings. A number is a page of that many entries, none of them the
 * listings. "wall+junk" is a wall whose one entry gets past the keyword
 * filter. "small+new" is 5 entries, one of them a job not seen before, and
 * "small+known" is 5 with one of the two known jobs. "same" is the previous
 * page again, byte for byte. `wait` moves the clock on.
 */
async function listingAcross(pages: ("full" | "wall" | "wall+junk" | "small+new" | "small+known" | "same" | "full+new" | number)[], pageEntries: number | null = 11) {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  const realNow = Date.now;
  let ahead = 0;
  vi.spyOn(Date, "now").mockImplementation(() => realNow() + ahead);
  const job = (slug: string) => ({ title: `Engineer, ${slug}`, url: `https://jobs.test/${slug}`, price: null, snippet: "London" });
  const known = [job("a"), job("b")];
  let checkNo = 0;
  let last = { contentHash: "", candidates: known, totalEntries: 11 };
  const scoredTitles: string[][] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/api/quick-check")) {
      const page = pages[Math.min(checkNo++, pages.length - 1)]!;
      if (page !== "same") {
        const candidates =
          page === "full" ? known : page === "full+new" ? [...known, job("c")] : page === "wall+junk" ? [job("cookies")] : page === "small+new" ? [job("c")] : page === "small+known" ? [job("a")] : [];
        const totalEntries = typeof page === "number" ? page : page.startsWith("wall") ? 1 : page.startsWith("small") ? 5 : 11;
        last = { contentHash: `${page}-${checkNo}`, candidates, totalEntries };
      }
      return Response.json({ accessible: true, ...last });
    }
    if (url.endsWith("/api/score")) {
      const sent = (JSON.parse(String(init?.body)) as { candidates: { title: string }[] }).candidates;
      scoredTitles.push(sent.map((c) => c.title));
      // The scorer knows a cookie notice is not a job.
      return Response.json({ scored: sent.map((c) => ({ ...c, matchScore: c.title.includes("cookies") ? 5 : 95, matchReason: "" })) });
    }
    return new Response("not mocked", { status: 500 });
  });

  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const keys = ["jobs.test/a", "jobs.test/b"];
  const id = await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "user_1", name: "Meta", url: "https://jobs.test/search", prompt: "engineering jobs in London", status: "active",
      checkInterval: "1h", schema: { items: [], matchConditions: { mustInclude: ["Engineer"] } }, matchCount: 2,
      candidateKeys: keys, passedKeys: keys, matchedKeys: keys, checkCount: 5, contentFingerprint: "page-0", ...(pageEntries === null ? {} : { pageEntries }),
      lastAiExtractAt: Date.now(), createdAt: Date.now(), updatedAt: Date.now(),
    })
  );
  const check = async () => {
    await t.run((ctx) => ctx.db.patch(id, { nextCheckAt: 0 }));
    await t.action(internal.scheduler.runScheduledChecks, {});
    return t.run((ctx) => ctx.db.get(id));
  };
  const wait = (ms: number) => {
    ahead += ms;
  };
  return { t, id, check, wait, scoredTitles };
}

const HOUR = 3_600_000;

// Prod, 7 to 19/11/2026: twelve false alerts in two weeks. A careers page of
// 11 entries read as 1 for a single check and then came back, and its owner
// was told "6 new matches" about six jobs they had known of for days. Four
// times. An Instagram page went from 16 entries to 2 and sent "12 new
// matches" four times in two days. Another went from 245 to 1 fifty times.
describe("a page that comes back as a fraction of itself, with none of its listings", () => {
  test("does not announce its listings again when they come back", async () => {
    const { check, scoredTitles } = await listingAcross(["wall", "full"]);

    const duringWall = await check();
    expect(duringWall?.candidateKeys).toEqual(["jobs.test/a", "jobs.test/b"]);
    // The dashboard must not say "0 matches" on the strength of a bad read.
    expect(duringWall?.matchCount).toBe(2);

    const after = await check();
    expect(after?.lastMatchAt).toBeUndefined();
    expect(scoredTitles).toEqual([]);
  });

  test("still announces a listing that arrived while the page was misread", async () => {
    const { check, scoredTitles } = await listingAcross(["wall", "full+new"]);
    await check();
    expect((await check())?.lastMatchAt).toBeDefined();
    expect(scoredTitles).toEqual([["Engineer, c"]]);
  });

  // Prod, 17/11/2026: the Instagram page was a wall for two hourly checks.
  // The second wall must be measured against the real page, not the first wall.
  test("holds for as long as the wall lasts, the same bytes or not", async () => {
    const { check, scoredTitles } = await listingAcross(["wall", "same", "wall", "wall", "full"]);
    for (let i = 0; i < 5; i++) await check();
    expect(scoredTitles).toEqual([]);
  });

  test("learns how many entries the page holds from reading it", async () => {
    const { check, scoredTitles } = await listingAcross(["full+new", "wall", "full+new"], null);
    await check();
    expect((await check())?.candidateKeys).toHaveLength(3);
    await check();
    expect(scoredTitles).toEqual([["Engineer, c"]]);
  });

  // A page that still holds its other entries has not gone wrong: the
  // listings left it. When one comes back, that is news.
  test("believes a page that kept its size and lost the listings", async () => {
    const { check, scoredTitles } = await listingAcross([11, "full"]);
    const emptied = await check();
    expect(emptied?.candidateKeys).toEqual([]);
    expect(emptied?.matchCount).toBe(0);
    expect((await check())?.lastMatchAt).toBeDefined();
    expect(scoredTitles).toEqual([["Engineer, a", "Engineer, b"]]);
  });

  // With loose conditions the wall's own entry gets past the keyword filter.
  // One stranger on a page a fraction of its size is still the wrong page.
  // It is judged once and remembered, so a second wall does not pay for it
  // again, and knowing it must not make the second wall look like the page.
  test("holds when the wall's one entry reads as a candidate", async () => {
    const { check, scoredTitles } = await listingAcross(["wall+junk", "wall+junk", "full"]);
    await check();
    const secondWall = await check();
    expect(secondWall?.candidateKeys).toEqual(expect.arrayContaining(["jobs.test/a", "jobs.test/b"]));
    expect(secondWall?.pageEntries).toBe(11);
    expect((await check())?.lastMatchAt).toBeUndefined();
    expect(scoredTitles).toEqual([["Engineer, cookies"]]);
  });

  // A small page that still shows a known listing is the page itself.
  test("believes a page that shrank but still shows a listing it knew", async () => {
    const { check } = await listingAcross(["small+known"]);
    const after = await check();
    expect(after?.candidateKeys).toEqual(["jobs.test/a"]);
    expect(after?.pageEntries).toBe(5);
    expect(after?.wrongPageSince).toBeUndefined();
  });

  // A page can shrink for real and gain a listing in the same change.
  test("announces a new listing on a held page once, not on every check", async () => {
    const { check, scoredTitles } = await listingAcross(["small+new", "small+new", "small+new"]);
    expect((await check())?.lastMatchAt).toBeDefined();
    await check();
    await check();
    expect(scoredTitles).toEqual([["Engineer, c"]]);
  });

  // A page can shrink for good: every vacancy filled. Held without end, the
  // dashboard would show the old count for ever and a relisting would never
  // alert. Prod walls ran one to five hours, so a day settles it. The page
  // sits unchanged here, as a "no vacancies" page does.
  test("believes a page that is still small a day later", async () => {
    const { check, wait } = await listingAcross([5, "same", "same"]);
    expect((await check())?.matchCount).toBe(2);
    wait(24 * HOUR - 60_000);
    expect((await check())?.candidateKeys).toEqual(["jobs.test/a", "jobs.test/b"]);
    wait(60_000);
    const settled = await check();
    expect(settled?.candidateKeys).toEqual([]);
    expect(settled?.matchCount).toBe(0);
    expect(settled?.pageEntries).toBe(5);
  });

  // The wall holds none of the sold-out entries waiting for a restock. Dropped
  // from that list they would never be looked at again. Nor would one first
  // seen sold out on the held page, which joins the seen set there.
  test("keeps the sold-out entries waiting for a restock, and adds the held page's", async () => {
    const { t, id } = await listingAcross([]);
    await t.run((ctx) => ctx.db.patch(id, { soldOutKeys: ["jobs.test/b"], soldOutTextHashes: ["h1"] }));
    await t.mutation(internal.scheduler.recordCheckResult, {
      monitorId: id, hasNewMatches: false, matchCount: 0, totalItems: 1, matches: [],
      candidateKeys: ["jobs.test/x"], soldOutKeys: ["jobs.test/x"], soldOutTextHashes: ["h2"],
    });
    const monitor = await t.run((ctx) => ctx.db.get(id));
    expect(monitor?.soldOutKeys).toEqual(["jobs.test/b", "jobs.test/x"]);
    expect(monitor?.soldOutTextHashes).toEqual(["h1", "h2"]);
  });

  // 288 checks a day on a 5-minute monitor: a wall that has not moved is
  // not compared again, or written down again, until the hold has run out.
  test("does not record a result for each look at an unchanged wall", async () => {
    const { t, check } = await listingAcross(["wall", "same", "same"]);
    for (let i = 0; i < 3; i++) await check();
    expect(await t.run((ctx) => ctx.db.query("scrapeResults").collect())).toHaveLength(1);
  });

  test.each([
    [5, "held", ["jobs.test/a", "jobs.test/b"]],
    [6, "believed", []],
  ])("under half the entries is a wrong page: %i of 11 is %s", async (entries, _verdict, expected) => {
    const { check } = await listingAcross([entries]);
    expect((await check())?.candidateKeys).toEqual(expected);
  });
});

// The fortnightly full read announces a new listing by its own list of
// matches. The quick checks keep a separate list of what they have seen, and
// the full read never wrote to it, so the next quick check found the same
// listing "new" and its owner was told about it twice.
test("a listing the full read announced is not announced again by the next quick check", async () => {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  const job = (slug: string) => ({ title: `Engineer, ${slug}`, url: `https://jobs.test/${slug}`, price: null, snippet: "London" });
  let checkNo = 0;
  let scoreCalls = 0;
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/api/quick-check")) {
      return Response.json({ accessible: true, contentHash: `page-${++checkNo}`, candidates: [job("a"), job("new")], totalEntries: 11 });
    }
    if (url.endsWith("/api/extract")) {
      const items = [job("a"), job("new")];
      return Response.json({ schema: { items, matchConditions: { mustInclude: ["Engineer"] } }, matches: items, totalItems: 2, contentHash: `page-${checkNo}` });
    }
    if (url.endsWith("/api/score")) {
      scoreCalls++;
      return Response.json({ scored: [{ ...job("new"), matchScore: 95, matchReason: "" }] });
    }
    return new Response("not mocked", { status: 500 });
  });
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const id = await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "user_1", name: "Meta", url: "https://jobs.test/search", prompt: "engineering jobs", status: "active", checkInterval: "1h",
      schema: { items: [], matchConditions: { mustInclude: ["Engineer"] } }, matchCount: 1,
      candidateKeys: ["jobs.test/a"], passedKeys: ["jobs.test/a"], matchedKeys: ["jobs.test/a"],
      // Due its full read.
      checkCount: 5, contentFingerprint: "page-0", lastAiExtractAt: 0, nextCheckAt: 0, createdAt: Date.now(), updatedAt: Date.now(),
    })
  );

  await t.action(internal.scheduler.runScheduledChecks, {});
  const afterFullRead = await t.run((ctx) => ctx.db.get(id));
  expect(afterFullRead?.lastMatchAt).toBeDefined();
  expect(afterFullRead?.candidateKeys).toEqual(expect.arrayContaining(["jobs.test/a", "jobs.test/new"]));

  await t.run((ctx) => ctx.db.patch(id, { nextCheckAt: 0 }));
  await t.action(internal.scheduler.runScheduledChecks, {});
  expect(scoreCalls).toBe(0);
  expect((await t.run((ctx) => ctx.db.get(id)))?.lastMatchAt).toBe(afterFullRead?.lastMatchAt);
});

/** One due monitor, checked once against a scraper that answers with `reply`. */
async function checkAgainst(reply: () => Promise<Response>, extra: Partial<Doc<"monitors">> = {}) {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  vi.stubGlobal("fetch", reply);
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const id = await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "user_1", name: "GPU", url: "https://shop.test/gpu", prompt: "in stock", status: "active", checkInterval: "1h",
      schema: { items: [], matchConditions: {} }, matchCount: 0, checkCount: 5, retryCount: 2,
      lastAiExtractAt: Date.now(), nextCheckAt: 0, createdAt: Date.now(), updatedAt: Date.now(), ...extra,
    })
  );
  await t.action(internal.scheduler.runScheduledChecks, {});
  const monitor = await t.run((ctx) => ctx.db.get(id));
  const logs = await t.run((ctx) => ctx.db.query("scrapeLogs").collect());
  return { t, id, monitor: monitor!, logs };
}

/** Telegram messages queued for the operator that match `saying`. */
async function operatorAlerts(t: ReturnType<typeof convexTest>, saying: RegExp): Promise<string[]> {
  const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  return jobs
    .filter((job) => job.name === "admin:notify")
    .map((job) => (job.args as [{ text: string }])[0].text)
    .filter((text) => saying.test(text));
}

// The scraper's words for a slow page say "blocking", so the owner's log called
// it a block, and never a timeout.
test("a slow page is logged as a timeout, and a refusal as a block", async () => {
  const slow = await checkAgainst(async () =>
    Response.json({ error: "check_failed", message: "Page took too long to load. The site may be slow or blocking automated access." }, { status: 504 })
  );
  expect(slow.logs).toMatchObject([{ status: "timeout" }]);
  expect(slow.logs[0]!.blocked).toBeUndefined();
  const refused = await checkAgainst(async () => Response.json({ accessible: false, blocked: true, blockReason: "HTTP 403" }));
  expect(refused.logs).toMatchObject([{ status: "error", blocked: true }]);
});

// A redeploy or a Railway outage makes every due check fail at once. Counted
// against the monitors, fifteen minutes of that walked each one up its retry
// ladder into "error", emailed its owner about our fault, and left it waiting
// six hours for the next check. This monitor is one failure from that.
describe("a check that never reached the scraper", () => {
  test.each([
    ["the platform answers 502 while the scraper restarts", async () => new Response("<html>502 Bad Gateway</html>", { status: 502 })],
    ["the platform answers 503", async () => new Response("Service Unavailable", { status: 503 })],
    // Railway's edge answers in JSON with a message of its own.
    ["the platform answers 502 in JSON", async () => Response.json({ status: "error", code: 502, message: "Application failed to respond" }, { status: 502 })],
    ["the connection fails", async () => { throw new TypeError("error sending request for url (https://scraper.test/api/quick-check)"); }],
  ] as const)("is put off for a few minutes and not held against the monitor: %s", async (_name, reply) => {
    const { monitor, logs } = await checkAgainst(reply as () => Promise<Response>);
    expect(monitor.status).toBe("active");
    expect(monitor.retryCount).toBe(2);
    expect(monitor.lastError).toBeUndefined();
    const wait = monitor.nextCheckAt! - Date.now();
    expect(wait).toBeGreaterThan(4 * 60_000);
    expect(wait).toBeLessThanOrEqual(5 * 60_000);
    // Nothing was learned about the owner's page, so their log says nothing.
    expect(logs).toEqual([]);
  });

  // The scraper's own 502 carries a reason in JSON: the proxy provider failed.
  // That check did run, and it failed.
  // Its message can quote a connection failure of the proxy's, further in.
  test.each(["Fallback provider error: no credits", "Fallback provider error: fetch failed"])(
    "a failure the scraper itself reports still counts: %s",
    async (message) => {
      const { monitor } = await checkAgainst(async () => Response.json({ error: "check_failed", message }, { status: 502 }));
      expect(monitor.retryCount).toBe(3);
      expect(monitor.status).toBe("error");
    }
  );

  // One page that crashes the scraper gets this answer every time. Put off
  // without limit it would be fetched every 5 minutes for good, and its
  // owner would see a healthy monitor that never checks.
  const down = async () => new Response("<html>502 Bad Gateway</html>", { status: 502 });
  test("is put off six times running, about half an hour", async () => {
    const { monitor } = await checkAgainst(down, { deferredChecks: 5 });
    expect(monitor.retryCount).toBe(2);
    expect(monitor.deferredChecks).toBe(6);
  });

  // The count stays, so every answer like it counts from here on, as it
  // did before checks were put off at all.
  test("counts as a failure after that, and goes on counting", async () => {
    const { monitor, logs } = await checkAgainst(down, { deferredChecks: 6 });
    expect(monitor.retryCount).toBe(3);
    expect(monitor.status).toBe("error");
    expect(monitor.deferredChecks).toBe(6);
    expect(logs).toHaveLength(1);
  });

  test("a check that works starts the count again", async () => {
    const { monitor } = await checkAgainst(async () => Response.json({ accessible: true, contentHash: "page-1", candidates: [], totalEntries: 3 }), { deferredChecks: 6 });
    expect(monitor.retryCount).toBe(0);
    expect(monitor.deferredChecks).toBeUndefined();
  });
});

// The dashboard shows a cheaper price even when no alert fired. It must only
// ever show a price the misread hold accepted, measured against a real
// baseline, or the badge cries wolf.
describe("lastPriceDrop records the latest accepted fall", () => {
  afterEach(() => vi.useRealTimers());
  const drop = async (t: Awaited<ReturnType<typeof seedProductMonitor>>["t"], id: Doc<"monitors">["_id"]) =>
    (await t.run((ctx) => ctx.db.get(id)))?.lastPriceDrop;

  test("a fall below the baseline is recorded with no alert set", async () => {
    vi.useFakeTimers({ now: 5_000 });
    const { t, id, read } = await seedProductMonitor({ price: 10000, currency: "GBP" }, { backInStock: true });
    expect(await read(true, { price: 8000 })).toEqual([]);
    expect(await drop(t, id)).toEqual({ from: 10000, to: 8000, currency: "GBP", at: 5_000 });
  });

  test("a rise clears it, and an unchanged price keeps it", async () => {
    const { t, id, read } = await seedProductMonitor({ price: 10000, currency: "GBP" });
    await read(true, { price: 8000 });
    await read(true, { price: 8000 });
    expect((await drop(t, id))?.to).toBe(8000);
    await read(true, { price: 9000 });
    expect(await drop(t, id)).toBeUndefined();
  });

  test("a held misread is not a drop", async () => {
    const { t, id, read } = await seedProductMonitor({ price: 10000, currency: "GBP" });
    await read(true, { price: 999 });
    expect(await drop(t, id)).toBeUndefined();
  });

  // Editing alert settings clears the baseline price. The next read has
  // nothing to be held against, so it must not count as a fall either.
  test("a read with no baseline is not a drop", async () => {
    const { t, id, read } = await seedProductMonitor({ currency: "GBP" });
    await read(true, { price: 999 });
    expect(await drop(t, id)).toBeUndefined();
  });

  test("a currency switch clears it", async () => {
    const { t, id, read } = await seedProductMonitor({ price: 10000, currency: "GBP" });
    await read(true, { price: 8000 });
    await read(true, { price: 7000, currency: "USD" });
    await read(true, { price: 7000, currency: "USD" });
    expect(await drop(t, id)).toBeUndefined();
  });
});

/** Checks the monitor again, as the next run of the scheduler would. */
async function checkAgain(t: ReturnType<typeof convexTest>, id: Doc<"monitors">["_id"]) {
  await t.run((ctx) => ctx.db.patch(id, { nextCheckAt: 0 }));
  await t.action(internal.scheduler.runScheduledChecks, {});
  return (await t.run((ctx) => ctx.db.get(id)))!;
}

const errorNotices = (t: ReturnType<typeof convexTest>) =>
  t.run(async (ctx) => (await ctx.db.query("notifications").collect()).filter((n) => n.title.endsWith("Error")));

// Prod, 5/9/2026: a deps bump left the scraper with no browser. It answered
// every check with a 500 of its own, each monitor counted three failures in
// ten minutes, and each owner would have had an error email for our fault.
describe("a fault the scraper reports as its own", () => {
  const serviceFault = async () =>
    Response.json(
      { error: "check_failed", message: "The checker had a fault of its own. Try again in a few minutes.", fault: "service" },
      { status: 503 }
    );

  test("is put off without limit, not counted, and alerts no owner", async () => {
    const { t, monitor, logs } = await checkAgainst(serviceFault, { deferredChecks: 6 });
    expect(monitor.status).toBe("active");
    expect(monitor.retryCount).toBe(2);
    expect(monitor.lastError).toBeUndefined();
    expect(monitor.deferredChecks).toBe(6);
    const wait = monitor.nextCheckAt! - Date.now();
    expect(wait).toBeGreaterThan(4 * 60_000);
    expect(wait).toBeLessThanOrEqual(5 * 60_000);
    expect(logs).toEqual([]);
    expect(await errorNotices(t)).toEqual([]);
  });

  test("tells the operator once an hour", async () => {
    const { t, id } = await checkAgainst(serviceFault);
    await checkAgain(t, id);
    expect(await operatorAlerts(t, /fault of its own/)).toHaveLength(1);
    await t.run(async (ctx) => {
      const slot = await ctx.db.query("counters").withIndex("by_name", (q) => q.eq("name", "admin:scraper-fault")).unique();
      await ctx.db.patch(slot!._id, { value: Date.now() - 60 * 60_000 });
    });
    await checkAgain(t, id);
    expect(await operatorAlerts(t, /fault of its own/)).toHaveLength(2);
  });

  // A faulted check runs again every 5 minutes for as long as the fault
  // lasts, and the scraper makes no proxy call on one. Left counted, one
  // night's fault would spend the month's proxy budget on nothing.
  test.each([
    ["a routine proxy check", { proxyPreferred: true, checkCount: 1 }, false],
    ["an escalation", { lastError: "Site is blocking automated access: captcha" }, true],
  ])("hands back the proxy call it reserved for %s", async (_name, extra, escalation) => {
    const { t } = await checkAgainst(serviceFault, extra);
    const now = new Date().toISOString();
    const counter = (name: string) =>
      t.run(async (ctx) => (await ctx.db.query("counters").withIndex("by_name", (q) => q.eq("name", name)).unique())?.value ?? null);
    expect(await counter(`fallback:calls:${now.slice(0, 7)}`)).toBe(0);
    expect(await counter(`fallback:escalations:${now.slice(0, 13)}`)).toBe(escalation ? 0 : null);
  });

  // The third attempt on a paid plan is a full read through /api/extract.
  test("is put off on the full read too", async () => {
    const paths: string[] = [];
    const { t, monitor } = await checkAfter(
      (t) => t.run(async (ctx) => void (await ctx.db.insert("userTiers", { userId: "user_1", tier: "pro", updatedAt: Date.now() }))),
      async (url: string) => {
        paths.push(new URL(url).pathname);
        return Response.json({ error: "extract_failed", message: "x", fault: "service" }, { status: 503 });
      }
    );
    expect(paths).toEqual(["/api/extract"]);
    expect(monitor.retryCount).toBe(2);
    expect(await errorNotices(t)).toEqual([]);
  });
});

// The fault is the page's: the owner must still hear about it.
test("a page that fails three times running still alerts its owner, once", async () => {
  const unreachable = async () =>
    Response.json({ error: "check_failed", message: "Could not reach the page. The URL may be invalid or the site may be down." }, { status: 500 });
  const { t, id } = await checkAgainst(unreachable, { retryCount: 0 });
  expect(await errorNotices(t)).toHaveLength(0);
  await checkAgain(t, id);
  expect(await errorNotices(t)).toHaveLength(0);
  const third = await checkAgain(t, id);
  expect(third.status).toBe("error");
  expect(await errorNotices(t)).toHaveLength(1);
});

/** One monitor a failure away from "error", checked once after `seed` runs. */
async function checkAfter(seed: (t: ReturnType<typeof convexTest>) => Promise<void>, reply: (url: string) => Promise<Response>) {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  vi.stubGlobal("fetch", reply);
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  await seed(t);
  const id = await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "user_1", name: "GPU", url: "https://shop.test/gpu", prompt: "in stock", status: "active", checkInterval: "1h",
      schema: { items: [], matchConditions: {} }, matchCount: 0, checkCount: 5, retryCount: 2,
      lastAiExtractAt: Date.now(), nextCheckAt: 0, createdAt: Date.now(), updatedAt: Date.now(),
    })
  );
  await t.action(internal.scheduler.runScheduledChecks, {});
  return { t, id, monitor: (await t.run((ctx) => ctx.db.get(id)))! };
}

/** `count` active monitors due, the oldest `lateMs` overdue. */
async function seedBacklog(count: number, lateMs: number) {
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  await t.run(async (ctx) => {
    for (let i = 0; i < count; i++) {
      await ctx.db.insert("monitors", {
        userId: `user_${i}`, name: `M${i}`, url: `https://site${i}.test/`, prompt: "x", status: "active", checkInterval: "5m",
        schema: { items: [], matchConditions: {} }, matchCount: 0, checkCount: 5, lastAiExtractAt: Date.now(),
        nextCheckAt: Date.now() - lateMs + i * 1_000, createdAt: Date.now(), updatedAt: Date.now(),
      });
    }
  });
  return t;
}

// The scheduler sends 10 checks a minute. One busy minute is normal; a queue
// that stays longer than that makes every user's checks late, silently.
describe("a scheduler that cannot keep up", () => {
  test("tells the operator once the oldest due check is 15 minutes late", async () => {
    const t = await seedBacklog(11, 15 * 60_000);
    const alert = await t.mutation(internal.scheduler.claimDispatchLateAlert, {});
    expect(alert).toMatchObject({ due: 11 });
    expect(alert!.lateMs).toBeGreaterThanOrEqual(15 * 60_000);
  });

  test("says nothing while it is under 15 minutes late", async () => {
    const t = await seedBacklog(11, 15 * 60_000 - 5_000);
    expect(await t.mutation(internal.scheduler.claimDispatchLateAlert, {})).toBeNull();
  });

  test("says it at most once every 6 hours", async () => {
    const t = await seedBacklog(11, 20 * 60_000);
    expect(await t.mutation(internal.scheduler.claimDispatchLateAlert, {})).not.toBeNull();
    expect(await t.mutation(internal.scheduler.claimDispatchLateAlert, {})).toBeNull();
    await t.run(async (ctx) => {
      const slot = await ctx.db.query("counters").withIndex("by_name", (q) => q.eq("name", "admin:dispatch-late")).unique();
      await ctx.db.patch(slot!._id, { value: Date.now() - 6 * 60 * 60_000 + 60_000 });
    });
    expect(await t.mutation(internal.scheduler.claimDispatchLateAlert, {})).toBeNull();
    await t.run(async (ctx) => {
      const slot = await ctx.db.query("counters").withIndex("by_name", (q) => q.eq("name", "admin:dispatch-late")).unique();
      await ctx.db.patch(slot!._id, { value: Date.now() - 6 * 60 * 60_000 });
    });
    expect(await t.mutation(internal.scheduler.claimDispatchLateAlert, {})).not.toBeNull();
  });

  // Counting reads whole monitor documents, in a mutation the scheduler
  // runs before it sends any check. A read over Convex's limit would stop
  // every check for as long as the backlog lasted.
  test("counts no more than 100 due monitors", async () => {
    vi.stubEnv("SCRAPER_URL", "https://scraper.test");
    vi.stubEnv("SCRAPER_API_KEY", "key");
    vi.stubGlobal("fetch", async () => Response.json({ accessible: true, contentHash: "page", candidates: [], totalEntries: 3 }));
    const t = await seedBacklog(101, 20 * 60_000);
    await t.action(internal.scheduler.runScheduledChecks, {});
    expect(await operatorAlerts(t, /^PageAlert: checks are running late\. 100\+ monitors are due/)).toHaveLength(1);
  });

  test("a run that fills every slot sends the backlog and how late it is", async () => {
    vi.stubEnv("SCRAPER_URL", "https://scraper.test");
    vi.stubEnv("SCRAPER_API_KEY", "key");
    vi.stubGlobal("fetch", async () => Response.json({ accessible: true, contentHash: "page", candidates: [], totalEntries: 3 }));
    const t = await seedBacklog(12, 20 * 60_000);
    await t.action(internal.scheduler.runScheduledChecks, {});
    expect(await operatorAlerts(t, /12 monitors are due.*20 minutes/)).toHaveLength(1);
  });
});


// The alert said £1,449. The monitor page behind it still said £1,679 and
// "none match yet", for up to the 14 days between full reads.
describe("the monitor page after a routine check", () => {
  const CARD = { title: "RTX 5080 Triple Fan", url: "https://shop.test/p/triple" };
  const card = (price: number): Offer => ({ ...CARD, price, snippet: `£${price}` });

  interface Page {
    candidates: Offer[];
    entryPrices?: { url: string; prices: number[]; currency?: string }[];
    contentHash?: string;
    product?: { matched: boolean; excerpt: string; hash: string };
    /** The AI's answer. */
    score?: number;
    stock?: { inStock: boolean; price: number | null; currency: string | null };
  }

  async function gpuListing(checks: Page[], seed: Partial<Doc<"monitors">> = {}) {
    vi.stubEnv("SCRAPER_URL", "https://scraper.test");
    vi.stubEnv("SCRAPER_API_KEY", "key");
    let n = 0;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.endsWith("/api/quick-check")) {
        const { score: _score, stock: _stock, ...page } = checks[n++]!;
        return Response.json({ accessible: true, contentHash: `page-${n}`, totalEntries: 6, ...page });
      }
      if (url.endsWith("/api/score")) {
        const { candidates } = JSON.parse(String(init?.body)) as { candidates: Offer[] };
        const { score = 92, stock } = checks[n - 1]!;
        return Response.json({ scored: candidates.map((c) => ({ ...c, matchScore: score, matchReason: "", ...(stock ? { stock } : {}) })) });
      }
      return new Response("not mocked", { status: 500 });
    });
    const t = convexTest(schema, modules);
    t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
    const id = await t.run((ctx) =>
      ctx.db.insert("monitors", {
        userId: "user_1", name: "RTX 5080", url: "https://shop.test/rtx-5080", prompt: "RTX 5080 under £1,500", status: "active", checkInterval: "6h",
        schema: { items: [{ ...CARD, price: 1679, currency: "GBP" }], matchConditions: { priceMax: 1500 } },
        matchCount: 0, candidateKeys: [], matchedKeys: [], passedKeys: [], checkCount: 5, contentFingerprint: "page-0", pageEntries: 6,
        lastAiExtractAt: Date.now(), createdAt: Date.now(), updatedAt: Date.now(), ...seed,
      })
    );
    const check = async () => {
      await t.run((ctx) => ctx.db.patch(id, { nextCheckAt: 0 }));
      await t.action(internal.scheduler.runScheduledChecks, {});
      const monitor = (await t.run((ctx) => ctx.db.get(id)))!;
      const items = currentItems(monitor);
      const { matchConditions } = monitor.schema as { matchConditions: MatchConditions };
      return { monitor, items, matches: applyMatchConditions(items, matchConditions) as ExtractedItem[] };
    };
    const rows = () => t.run((ctx) => ctx.db.query("scrapeResults").withIndex("by_monitorId", (q) => q.eq("monitorId", id)).collect());
    return { check, rows };
  }

  test("shows the rise, the dip that alerted, and records both in History", async () => {
    const { check, rows } = await gpuListing([
      { candidates: [], entryPrices: [{ url: CARD.url, prices: [1729] }] },
      { candidates: [card(1449)], entryPrices: [{ url: CARD.url, prices: [1449] }] },
    ]);
    const rise = await check();
    expect(rise.items[0]!.price).toBe(1729);
    expect(rise.monitor.lastMatchAt).toBeUndefined();

    const dip = await check();
    expect(dip.monitor.lastMatchAt).toBeDefined();
    expect(dip.matches).toMatchObject([{ title: CARD.title, price: 1449 }]);

    const [first, second] = await rows();
    expect(first!.changes?.priceChanges).toMatchObject([{ oldPrice: 1679, newPrice: 1729, currency: "GBP" }]);
    expect(second!.changes?.priceChanges).toMatchObject([{ oldPrice: 1729, newPrice: 1449 }]);
    // The email reads the match's own currency.
    expect(second!.matches[0]).toMatchObject({ currency: "GBP" });
  });

  // The scraper and Convex deploy in no fixed order.
  test("still shows an alerted dip when the scraper sends no entry prices", async () => {
    const { check } = await gpuListing([{ candidates: [card(1449)] }]);
    expect((await check()).matches).toMatchObject([{ price: 1449 }]);
  });

  test("a listing the AI turned down is not shown as a match", async () => {
    const { check } = await gpuListing([{ candidates: [card(1449)], entryPrices: [{ url: CARD.url, prices: [1449] }], score: 20 }]);
    const { monitor, matches, items } = await check();
    expect(items[0]!.price).toBe(1449);
    expect(matches).toHaveLength(monitor.matchCount!);
  });

  test("an alert on a page served in dollars does not call them pounds", async () => {
    const { check, rows } = await gpuListing([{ candidates: [{ ...card(1449), snippet: "$1,449" }] }]);
    expect((await check()).items[0]!.price).toBe(1679);
    expect((await rows())[0]!.matches[0]).not.toHaveProperty("currency");
  });

  test("a product's own price read reaches the page and History", async () => {
    const product = (hash: string) => ({ matched: true, excerpt: "RTX 5080", hash });
    const { check, rows } = await gpuListing(
      [
        { candidates: [], product: product("a"), stock: { inStock: true, price: 172900, currency: "GBP" } },
        { candidates: [], product: product("b"), stock: { inStock: false, price: 144900, currency: "GBP" } },
      ],
      { url: CARD.url, alertOn: { priceDrop: true }, lastSeen: { inStock: true, price: 167900, currency: "GBP" } }
    );
    expect((await check()).items).toMatchObject([{ price: 1729, inStock: true }]);
    expect((await check()).items).toMatchObject([{ price: 1449, inStock: false }]);
    expect((await rows()).map((row) => row.changes?.priceChanges)).toMatchObject([
      [{ title: CARD.title, oldPrice: 1679, newPrice: 1729, currency: "GBP" }],
      [{ title: CARD.title, oldPrice: 1729, newPrice: 1449, currency: "GBP" }],
    ]);
  });

  // The last product read can be older than the full read on show.
  test("a product read with no price does not bring back an old one", async () => {
    const { check } = await gpuListing(
      [{ candidates: [], product: { matched: true, excerpt: "RTX 5080", hash: "a" }, stock: { inStock: false, price: null, currency: null } }],
      { url: CARD.url, freshReads: [], alertOn: { priceDrop: true }, lastSeen: { inStock: true, price: 189900, currency: "GBP" } }
    );
    expect((await check()).items).toMatchObject([{ price: 1679, inStock: false }]);
  });

  // A read that failed, or scored it low, is no reason to call it a match.
  test("a product the AI ruled out is a match again only once a read says so", async () => {
    const page = (hash: string, score: number) => ({
      candidates: [], product: { matched: true, excerpt: "RTX 5080", hash }, score, stock: { inStock: true, price: 144900, currency: "GBP" },
    });
    const { check } = await gpuListing([page("a", 20), page("b", 92)], {
      url: CARD.url, alertOn: { priceDrop: true }, freshReads: [{ key: canonicalUrl(CARD.url), turnedDown: true }],
    });
    expect((await check()).matches).toEqual([]);
    expect((await check()).matches).toHaveLength(1);
  });

  // When the scan on the site fails, the scheduler makes the first full read.
  test("the scheduler's first full read turns on the alerts the prompt asks for", async () => {
    const { t, id } = await seedProductMonitor();
    const read = async (alertsFollowPrompt?: boolean) => {
      await t.run((ctx) => ctx.db.patch(id, { prompt: "under £250", alertOn: undefined, alertsFollowPrompt }));
      await t.mutation(internal.scheduler.recordCheckResult, {
        monitorId: id, hasNewMatches: false, matchCount: 0, totalItems: 1, matches: [], aiExtracted: true,
        schema: { items: [{ title: "Sony WH-1000XM5", price: 299, currency: "GBP" }] },
      });
      return (await t.run((ctx) => ctx.db.get(id)))?.alertOn;
    };
    expect(await read(true)).toEqual({ priceBelow: { amount: 25000, currency: "GBP" } });
    expect(await read()).toBeUndefined();
  });

  // The scan has just told them it is a match. The first price read, a minute later, would say so again.
  test("a price already under the prompt's target at the scan is not announced twice", async () => {
    const belowAtFirstRead = async (fields: object) => {
      const { t, id, read } = await seedProductMonitor(undefined, { priceBelow: { amount: 150000, currency: "GBP" } });
      await t.run((ctx) => ctx.db.patch(id, fields));
      const first = (await read(true, { price: 140000 })).length;
      await read(true, { price: 160000 });
      return [first, (await read(true, { price: 145000 })).length];
    };
    expect(await belowAtFirstRead({ alertsFollowPrompt: true, matchCount: 1 })).toEqual([0, 1]);
    expect(await belowAtFirstRead({ alertsFollowPrompt: true, matchCount: 0 })).toEqual([1, 1]);
    expect(await belowAtFirstRead({ matchCount: 1 })).toEqual([1, 1]);
  });

  test("the next full read replaces what the checks read", async () => {
    const { t, id } = await seedProductMonitor();
    await t.run((ctx) => ctx.db.patch(id, { freshReads: [{ key: "shop.test/xm5", price: 279 }] }));
    await t.mutation(internal.scheduler.recordCheckResult, {
      monitorId: id, hasNewMatches: false, matchCount: 0, totalItems: 1, matches: [], aiExtracted: true, schema: { items: [{ title: "Sony WH-1000XM5", price: 299 }] },
    });
    expect((await t.run((ctx) => ctx.db.get(id)))?.freshReads).toEqual([]);
  });

  // The confirming read runs on a page that has not changed since.
  test("a drop held for a second read reaches History once confirmed", async () => {
    const page = { candidates: [], contentHash: "same", product: { matched: true, excerpt: "RTX 5080", hash: "b" }, stock: { inStock: true, price: 70000, currency: "GBP" } };
    const { check, rows } = await gpuListing([page, page], {
      url: CARD.url, alertOn: { priceDrop: true }, lastSeen: { inStock: true, price: 167900, currency: "GBP" },
    });
    expect((await check()).items[0]!.price).toBe(1679);
    expect((await check()).items[0]!.price).toBe(700);
    expect((await rows()).flatMap((row) => row.changes?.priceChanges ?? [])).toMatchObject([{ oldPrice: 1679, newPrice: 700 }]);
  });

  test("a consent wall's prices are not believed", async () => {
    const { check } = await gpuListing(
      [{ candidates: [], entryPrices: [{ url: CARD.url, prices: [5] }], totalEntries: 1 } as never],
      { candidateKeys: ["shop.test/p/other"], pageEntries: 40 }
    );
    expect((await check()).items[0]!.price).toBe(1679);
  });
});
