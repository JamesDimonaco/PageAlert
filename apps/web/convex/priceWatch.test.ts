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

/** Its title fits every watched page. */
const onEveryPage = { ...card, title: "RTX 5080, RTX 5070 Ti, RX 9070 XT, 32GB (2x16GB) 6000, 2TB" };
const HOUR = 60 * 60_000;

let telegrams: string[];
let requests: { url: string; body: Record<string, unknown> }[];

/** Answer every quick check with `respond`, and catch what goes to Telegram. */
function stubScraper(respond: (pageUrl: string) => Response) {
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    if (url.startsWith("https://api.telegram.org/")) {
      telegrams.push(String(body.text));
      return Response.json({ ok: true });
    }
    requests.push({ url, body });
    return respond(String(body.url));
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

async function roundAt(t: ReturnType<typeof convexTest>, time: number) {
  vi.setSystemTime(time);
  await t.mutation(internal.priceWatch.startRound, {});
  // Not finishAllScheduledFunctions: it moves the clock on during a read, so the report would run too soon.
  while (vi.getTimerCount() > 0) {
    vi.advanceTimersToNextTimer();
    await t.finishInProgressScheduledFunctions();
  }
}

const rows = (t: ReturnType<typeof convexTest>) => t.run((ctx) => ctx.db.query("priceSnapshots").collect());

test("a round reads every watched page once and stores its cards", async () => {
  stubScraper(() => Response.json({ accessible: true, scrapedAt: SCRAPED_AT, candidates: [onEveryPage] }));
  const t = convexTest(schema, modules);
  await t.mutation(internal.priceWatch.startRound, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);

  expect(requests.map((r) => r.body.url).sort()).toEqual(WATCHED_PAGES.map((p) => p.url).sort());
  const stored = (await rows(t)).filter((r) => r.pageId === PAGE.id);
  expect(stored).toMatchObject([
    {
      currency: "GBP",
      readAt: Date.parse(SCRAPED_AT),
      cards: [{ title: onEveryPage.title, url: card.url, price: 158498, buyable: true }],
    },
  ]);
});

// Scan prints no price on a card it cannot sell. All of them so is news for
// the chart, and a gap there would hide it.
test("a part that is sold out everywhere is stored, not reported as a failure", async () => {
  const soldOut = { ...onEveryPage, price: null, snippet: "NOTIFY ME when available" };
  stubScraper(() => Response.json({ accessible: true, scrapedAt: SCRAPED_AT, candidates: [soldOut] }));
  const t = convexTest(schema, modules);
  await roundAt(t, Date.now());
  expect((await rows(t)).filter((r) => r.pageId === PAGE.id)).toMatchObject([{ cards: [{ title: onEveryPage.title, buyable: false }] }]);
  expect(telegrams).toEqual([]);
});

// A wall or a changed layout reads as a page with no cards. Stored, it would
// say the shop had nothing for sale. Said to nobody, the gap in the chart
// shows up weeks later, when it can no longer be filled.
test.each([
  ["blocks us", () => Response.json({ accessible: false, blocked: true, blockReason: "CAPTCHA challenge" })],
  ["has none of the cards", () => Response.json({ accessible: true, scrapedAt: SCRAPED_AT, candidates: [] })],
  ["has cards with no prices", () => Response.json({ accessible: true, scrapedAt: SCRAPED_AT, candidates: [{ ...card, price: null }] })],
  // Scan always lists some sold-out cards, so those alone must not pass a page whose prices did not load.
  ["lost its prices but shows a sold-out card", () => Response.json({ accessible: true, scrapedAt: SCRAPED_AT, candidates: [
    { ...card, price: null, snippet: "Free delivery on your entire basket" },
    { ...card, price: null, snippet: "NOTIFY ME when available" },
  ] })],
  ["fails in the scraper", () => new Response("down", { status: 502 })],
])("a page that %s stores nothing and tells James, once a day", async (_what, respond) => {
  stubScraper(respond);
  const t = convexTest(schema, modules);
  const start = Date.now();
  await roundAt(t, start);
  await roundAt(t, start + 18 * HOUR);
  expect(await rows(t)).toEqual([]);
  // All five pages share one shop and one scraper, so one outage fails them all.
  expect(telegrams).toHaveLength(1);
  for (const page of WATCHED_PAGES) expect(telegrams[0]).toContain(page.id);

  await roundAt(t, start + 24 * HOUR);
  expect(telegrams).toHaveLength(2);
});

// One page whose layout changed for good must not hide the next one to break, even for a day.
test("a page that breaks later the same day is still reported, and only that page", async () => {
  let broken = [PAGE.url];
  stubScraper((url) =>
    broken.includes(url)
      ? new Response("down", { status: 502 })
      : Response.json({ accessible: true, scrapedAt: SCRAPED_AT, candidates: [onEveryPage] })
  );
  const t = convexTest(schema, modules);
  const start = Date.now();
  await roundAt(t, start);
  expect(telegrams[0]).toContain(PAGE.id);
  expect(telegrams[0]).not.toContain("nvme-2tb-scan");

  broken = [PAGE.url, WATCHED_PAGES.find((p) => p.id === "nvme-2tb-scan")!.url];
  await roundAt(t, start + 6 * HOUR);
  expect(telegrams).toHaveLength(2);
  expect(telegrams[1]).toContain("nvme-2tb-scan");
  expect(telegrams[1]).not.toContain(PAGE.id);
  expect(telegrams[1]).not.toContain("ddr5-32gb-scan");
});

// A scraper deploy takes a minute or two. Without a second try that is a hole
// in the history, and a false alarm.
test("a read that fails once is tried again, and nobody is told", async () => {
  let calls = 0;
  stubScraper(() =>
    ++calls === 1
      ? new Response("restarting", { status: 502 })
      : Response.json({ accessible: true, scrapedAt: SCRAPED_AT, candidates: [onEveryPage] })
  );
  const t = convexTest(schema, modules);
  await roundAt(t, Date.now());
  expect(await rows(t)).toHaveLength(WATCHED_PAGES.length);
  expect(telegrams).toEqual([]);
});

// The shared dev deployment runs this cron too. It must not report gaps in production's history.
test("a deployment with no scraper reads nothing and says nothing", async () => {
  vi.stubEnv("SCRAPER_URL", undefined);
  stubScraper(() => new Response("down", { status: 502 }));
  const t = convexTest(schema, modules);
  await t.mutation(internal.priceWatch.startRound, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(requests).toEqual([]);
  expect(telegrams).toEqual([]);
});

// The page promises a price read four times a day, and Scan sees this rate.
test("the round runs every 6 hours", () => {
  expect(crons.crons["watch-prices"]?.schedule).toEqual({ type: "interval", hours: 6 });
});
