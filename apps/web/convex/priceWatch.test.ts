/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { WATCHED_PAGES } from "@prowl/shared";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import crons from "./crons";
import schema from "./schema";

const modules = import.meta.glob("./**/*.*s");
const PAGE = WATCHED_PAGES.find((p) => p.id === "rtx-5080-scan")!;
const SCRAPED_AT = "2026-12-26T02:38:19.676Z";

const card = {
  title: "PALIT NVIDIA GeForce RTX 5080 GAMING PRO OC V1 16GB",
  url: "https://www.scan.co.uk/products/palit-5080",
  price: 1584.98,
  snippet: "£1,584.98 PAYPAL Add To Basket",
};

let telegrams: string[];
let requests: { url: string; body: Record<string, unknown> }[];

/** Answer every quick check with `respond`, and catch what goes to Telegram. */
function stubScraper(respond: () => Response) {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    if (url.startsWith("https://api.telegram.org/")) {
      telegrams.push(String(body.text));
      return Response.json({ ok: true });
    }
    requests.push({ url, body });
    return respond();
  });
}

beforeEach(() => {
  telegrams = [];
  requests = [];
  vi.useFakeTimers();
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "bot");
  vi.stubEnv("ADMIN_TELEGRAM_CHAT_ID", "chat");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const rows = (t: ReturnType<typeof convexTest>) => t.run((ctx) => ctx.db.query("priceSnapshots").collect());

test("a round reads every watched page once and stores its cards", async () => {
  stubScraper(() => Response.json({ accessible: true, scrapedAt: SCRAPED_AT, candidates: [card] }));
  const t = convexTest(schema, modules);
  await t.mutation(internal.priceWatch.startRound, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);

  expect(requests.map((r) => r.body.url).sort()).toEqual(WATCHED_PAGES.map((p) => p.url).sort());
  const stored = (await rows(t)).filter((r) => r.pageId === PAGE.id);
  expect(stored).toMatchObject([
    {
      currency: "GBP",
      readAt: Date.parse(SCRAPED_AT),
      cards: [{ title: card.title, url: card.url, price: 158498, buyable: true }],
    },
  ]);
});

// Scan prints no price on a card it cannot sell. All of them so is news for
// the chart, and a gap there would hide it.
test("a part that is sold out everywhere is stored, not reported as a failure", async () => {
  const soldOut = { ...card, price: null, snippet: "NOTIFY ME when available" };
  stubScraper(() => Response.json({ accessible: true, scrapedAt: SCRAPED_AT, candidates: [soldOut] }));
  const t = convexTest(schema, modules);
  await t.action(internal.priceWatch.readPage, { pageId: PAGE.id });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await rows(t)).toMatchObject([{ cards: [{ title: card.title, buyable: false }] }]);
  expect(telegrams).toEqual([]);
});

// A wall or a changed layout reads as a page with no cards. Stored, it would
// say the shop had nothing for sale. Said to nobody, the gap in the chart
// shows up weeks later, when it can no longer be filled.
test.each([
  ["blocks us", () => Response.json({ accessible: false, blocked: true, blockReason: "CAPTCHA challenge" })],
  ["has none of the cards", () => Response.json({ accessible: true, scrapedAt: SCRAPED_AT, candidates: [] })],
  ["has cards with no prices", () => Response.json({ accessible: true, scrapedAt: SCRAPED_AT, candidates: [{ ...card, price: null }] })],
  ["fails in the scraper", () => new Response("down", { status: 502 })],
])("a page that %s stores nothing and tells James, once a day", async (_what, respond) => {
  stubScraper(respond);
  const t = convexTest(schema, modules);
  const read = async () => {
    await t.action(internal.priceWatch.readPage, { pageId: PAGE.id });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  };
  await read();
  vi.advanceTimersByTime(18 * 60 * 60_000);
  await read();
  expect(await rows(t)).toEqual([]);
  expect(telegrams).toHaveLength(1);
  expect(telegrams[0]).toContain(PAGE.id);

  // The fourth round on. It can fail faster than the first one did.
  vi.advanceTimersByTime(6 * 60 * 60_000 - 80_000);
  await read();
  expect(telegrams).toHaveLength(2);
});

// The page promises a price read four times a day, and Scan sees this rate.
test("the round runs every 6 hours", () => {
  expect(crons.crons["watch-prices"]?.schedule).toEqual({ type: "interval", hours: 6 });
});
