/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import schema from "./schema";
import type { Doc } from "./_generated/dataModel";
import { api, internal } from "./_generated/api";

const modules = import.meta.glob("./**/*.*s");
const NOW = Date.UTC(2026, 11, 26, 12);
const DAY = 24 * 60 * 60 * 1000;
const RAM = { key: "shop.test/ram", title: "DDR5 32GB", url: "https://shop.test/ram", matchScore: 91 };
const SSD = { key: "shop.test/ssd", title: "SSD 2TB", url: "https://shop.test/ssd" };

beforeEach(() => vi.useFakeTimers({ now: NOW, toFake: ["Date"] }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function setup(items: Doc<"sentAlerts">["items"] = [RAM], extra: { type?: "match" | "stock"; clickedAt?: number; clickedItem?: number } = {}) {
  const t = convexTest(schema, modules);
  const monitorId = await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "u1", name: "RAM", url: "https://shop.test", prompt: "ddr5 under £100", status: "active", checkInterval: "6h",
      matchCount: 1, createdAt: NOW, updatedAt: NOW,
    })
  );
  const alert = (token: string, more = {}) =>
    t.run((ctx) =>
      ctx.db.insert("sentAlerts", {
        token, rateToken: `rate-${token}`, userId: "u1", monitorId, type: "match", url: "https://shop.test", items, sentAt: NOW, ...extra, ...more,
      })
    );
  await alert("tok");
  const hidden = async () => (await t.run((ctx) => ctx.db.get(monitorId)))!.blacklistedItems ?? [];
  const votes = () => t.run((ctx) => ctx.db.query("matchFeedback").collect());
  return { t, monitorId, alert, hidden, votes, owner: t.withIdentity({ subject: "u1" }) };
}

// A match that was right but had sold out must keep alerting when it returns.
test.each([
  ["wrong_item", [RAM.key]],
  ["wrong_price", []],
  ["sold_out", []],
  ["other", []],
  [undefined, []],
] as const)("a bad match because of %s hides %j", async (reason, expected) => {
  const { t, hidden, votes } = await setup();
  await t.mutation(api.feedback.submitForAlert, { token: "rate-tok", item: 0, verdict: "bad", reason });
  expect(await hidden()).toEqual(expected);
  expect(await votes()).toMatchObject([
    { userId: "u1", itemKey: RAM.key, itemTitle: RAM.title, verdict: "bad", source: "email", prompt: "ddr5 under £100", matchScore: 91 },
  ]);
  expect((await votes())[0]!.reason).toBe(reason);
});

test("changing the reason from wrong item brings the item back, and so does a yes", async () => {
  const { t, hidden, votes } = await setup();
  const vote = (v: { verdict: "good" | "bad"; reason?: "wrong_item" | "sold_out" }) =>
    t.mutation(api.feedback.submitForAlert, { token: "rate-tok", item: 0, ...v });
  await vote({ verdict: "bad", reason: "wrong_item" });
  await vote({ verdict: "bad", reason: "sold_out" });
  expect(await hidden()).toEqual([]);
  await vote({ verdict: "bad", reason: "wrong_item" });
  await vote({ verdict: "good" });
  expect(await hidden()).toEqual([]);
  // One vote per item, and a yes carries no reason left over from the no.
  expect(await votes()).toHaveLength(1);
  expect((await votes())[0]!.reason).toBeUndefined();
});

test("the dashboard's thumbs down follows the same rule", async () => {
  const { owner, monitorId, hidden } = await setup();
  const vote = { monitorId, itemKey: RAM.key, itemTitle: RAM.title, verdict: "bad" as const };
  await owner.mutation(api.feedback.submit, { ...vote, reason: "sold_out" });
  expect(await hidden()).toEqual([]);
  await owner.mutation(api.feedback.submit, { ...vote, reason: "wrong_item" });
  expect(await hidden()).toEqual([RAM.key]);
  expect(await owner.query(api.feedback.forMonitor, { monitorId })).toEqual({ [RAM.key]: { verdict: "bad", reason: "wrong_item" } });
});

// Only "wrong item" hid it before, so only taking that back may show it again.
test("saying a dismissed item had sold out leaves it dismissed", async () => {
  const { t, monitorId, hidden } = await setup();
  await t.run((ctx) => ctx.db.patch(monitorId, { blacklistedItems: [RAM.key] }));
  await t.mutation(api.feedback.submitForAlert, { token: "rate-tok", item: 0, verdict: "bad", reason: "sold_out" });
  expect(await hidden()).toEqual([RAM.key]);
});

// Shop links also go to Telegram and Discord, where a whole channel can read
// them, and get shared. Only the owner's own email may vote or hide items.
test("a shop link's token cannot read the alert or vote on it", async () => {
  const { t } = await setup();
  expect(await t.query(api.feedback.forAlert, { token: "tok" })).toBeNull();
  await t.mutation(api.feedback.submitForAlert, { token: "tok", item: 0, verdict: "bad", reason: "wrong_item" });
  expect(await t.run((ctx) => ctx.db.query("matchFeedback").collect())).toEqual([]);
});

test("the vote page shows what was in the alert, and nothing for a bad token", async () => {
  const { t } = await setup([RAM, SSD]);
  await t.mutation(api.feedback.submitForAlert, { token: "rate-tok", item: 1, verdict: "good" });
  expect(await t.query(api.feedback.forAlert, { token: "rate-tok" })).toEqual({
    monitorName: "RAM",
    sentAt: NOW,
    items: [{ title: RAM.title }, { title: SSD.title, verdict: "good" }],
  });
  expect(await t.query(api.feedback.forAlert, { token: "nope" })).toBeNull();
  await t.mutation(api.feedback.submitForAlert, { token: "nope", item: 0, verdict: "good" });
  await t.mutation(api.feedback.submitForAlert, { token: "rate-tok", item: 9, verdict: "good" });
  expect((await t.query(api.feedback.forAlert, { token: "rate-tok" }))!.items[0]).toEqual({ title: RAM.title });
});

// Someone who answers us is still here, whatever the dashboard last saw.
test("a vote counts as using the alert", async () => {
  const { t } = await setup();
  await t.mutation(api.feedback.submitForAlert, { token: "rate-tok", item: 0, verdict: "good" });
  expect((await t.query(internal.inactivity.ownerFacts, { userIds: ["u1"] }))[0]!.lastClickAt).toBe(NOW);
});

const asked = { monitorId: expect.anything(), monitorName: "RAM", itemKey: RAM.key, itemTitle: RAM.title, clickedAt: NOW };

test("the dashboard asks about the item last opened, until it is answered", async () => {
  const { owner, t } = await setup([SSD, RAM], { clickedAt: NOW, clickedItem: 1 });
  expect(await owner.query(api.feedback.toAsk, {})).toMatchObject(asked);
  expect(await t.withIdentity({ subject: "u2" }).query(api.feedback.toAsk, {})).toBeNull();
  await t.mutation(api.feedback.submitForAlert, { token: "rate-tok", item: 1, verdict: "good" });
  expect(await owner.query(api.feedback.toAsk, {})).toBeNull();
});

test("one item needs no item click, several do", async () => {
  const single = await setup([RAM], { clickedAt: NOW });
  expect(await single.owner.query(api.feedback.toAsk, {})).toMatchObject(asked);
  const several = await setup([RAM, SSD], { clickedAt: NOW });
  expect(await several.owner.query(api.feedback.toAsk, {})).toBeNull();
});

test("nothing is asked about an alert nobody opened, or a stock alert", async () => {
  expect(await (await setup()).owner.query(api.feedback.toAsk, {})).toBeNull();
  expect(await (await setup([RAM], { type: "stock", clickedAt: NOW })).owner.query(api.feedback.toAsk, {})).toBeNull();
});

test("closing the card stops it asking about that item, and older ones wait behind it", async () => {
  const { owner, t, alert } = await setup([RAM], { clickedAt: NOW });
  await alert("older", { items: [SSD], clickedAt: NOW - DAY });
  const first = (await owner.query(api.feedback.toAsk, {}))!;
  await expect(t.withIdentity({ subject: "u2" }).mutation(api.feedback.dismissAsk, { alertId: first.alertId })).rejects.toThrow();
  await owner.mutation(api.feedback.dismissAsk, { alertId: first.alertId });
  expect(await owner.query(api.feedback.toAsk, {})).toMatchObject({ itemKey: SSD.key });
});

// The keys were raw links here and canonical everywhere else, so a vote made
// in Telegram never showed on the dashboard and the card would ask again.
test("a Telegram vote is filed under the same key as every other vote", async () => {
  const { t, monitorId, votes } = await setup();
  const url = "https://www.amazon.co.uk/Thing/dp/B0ABCDEFGH/ref=sr_1_1?qid=1700000000";
  const resultId = await t.run(async (ctx) => {
    await ctx.db.insert("notificationSettings", { userId: "u1", channel: "telegram", enabled: true, target: "1" });
    return ctx.db.insert("scrapeResults", {
      monitorId, scrapedAt: NOW, matches: [{ title: "Thing", url }], totalItems: 1, hasNewMatches: true,
    } as never);
  });
  await t.mutation(internal.feedback.submitFromTelegram, { chatId: "1", resultId, index: 0, verdict: "bad", reason: "sold_out" });
  const { itemIdentity } = await import("@prowl/shared");
  expect(await votes()).toMatchObject([{ itemKey: itemIdentity({ url }), reason: "sold_out", source: "telegram" }]);
});

/** Press a button on a Telegram alert and return the calls made to Telegram. */
async function press(t: Awaited<ReturnType<typeof setup>>["t"], data: string) {
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "bot");
  vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", "s");
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push({ method: url.split("/").pop()!, body: JSON.parse(String(init?.body)) });
    return Response.json({ ok: true });
  });
  await t.fetch("/telegram/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "s" },
    body: JSON.stringify({ callback_query: { id: "c1", data, message: { chat: { id: 1 } } } }),
  });
  return calls;
}

test("a Telegram thumbs down asks why, and the answer decides if the item is hidden", async () => {
  const { t, monitorId, hidden, votes } = await setup();
  const resultId = await t.run(async (ctx) => {
    await ctx.db.insert("notificationSettings", { userId: "u1", channel: "telegram", enabled: true, target: "1" });
    return ctx.db.insert("scrapeResults", {
      monitorId, scrapedAt: NOW, matches: [{ title: RAM.title, url: RAM.url }], totalItems: 1, hasNewMatches: true,
    } as never);
  });
  const calls = await press(t, `fb:b:${resultId}:0`);
  expect(await hidden()).toEqual([]);
  const question = calls.find((c) => c.method === "sendMessage")!.body as {
    reply_markup: { inline_keyboard: { text: string; callback_data: string }[][] };
  };
  const buttons = question.reply_markup.inline_keyboard.flat();
  expect(buttons.map((b) => b.text)).toEqual(["Wrong item", "Wrong price", "Sold out", "Something else"]);
  // Telegram refuses a message with a longer payload.
  for (const b of buttons) expect(b.callback_data.length).toBeLessThanOrEqual(64);

  await press(t, buttons[2]!.callback_data);
  expect(await hidden()).toEqual([]);
  expect((await votes())[0]!.reason).toBe("sold_out");
  await press(t, buttons[0]!.callback_data);
  expect(await hidden()).toEqual([RAM.key]);
});

// Prod, 26/12/2026: one chat linked to two accounts. Every press there, and
// /monitors, threw, so the button only spun.
test("a chat linked to two accounts can still vote and list its monitors", async () => {
  const { t, monitorId, votes } = await setup();
  const { resultId, othersResult } = await t.run(async (ctx) => {
    for (const userId of ["u2", "u1"]) {
      await ctx.db.insert("notificationSettings", { userId, channel: "telegram", enabled: true, target: "1" });
    }
    const add = (userId: string, name: string) =>
      ctx.db.insert("monitors", {
        userId, name, url: "https://shop.test", prompt: "", status: "active", checkInterval: "6h", matchCount: 0, createdAt: NOW, updatedAt: NOW,
      });
    await add("u2", "GPU");
    const others = await add("u3", "Not ours");
    const result = (id: typeof monitorId) =>
      ctx.db.insert("scrapeResults", {
        monitorId: id, scrapedAt: NOW, matches: [{ title: RAM.title, url: RAM.url }], totalItems: 1, hasNewMatches: true,
      } as never);
    return { resultId: await result(monitorId), othersResult: await result(others) };
  });

  const calls = await press(t, `fb:g:${resultId}:0`);
  expect(calls.map((c) => c.method)).toEqual(["answerCallbackQuery"]);
  expect(await votes()).toMatchObject([{ userId: "u1", verdict: "good", source: "telegram" }]);

  await press(t, `fb:g:${othersResult}:0`);
  expect(await votes()).toHaveLength(1);

  const listed = await t.query(internal.telegramWebhook.getMonitorsByChatId, { chatId: "1" });
  expect(listed.map((m) => m.name).sort()).toEqual(["GPU", "RAM"]);
});
