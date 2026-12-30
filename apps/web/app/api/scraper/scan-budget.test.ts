/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import type { FunctionReference } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, components } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import betterAuthSchema from "@/convex/betterAuth/schema";
import schema from "@/convex/schema";
import { POST as extract } from "./extract/route";
import { POST as scrape } from "./scrape/route";

/**
 * The two routes a browser can reach the scraper through, run against the
 * real budget functions. Each call past them is a browser render, and for an
 * extract two model calls, so the tests count calls to the scraper.
 */

type Mutate = (ref: FunctionReference<"mutation">, args: Record<string, unknown>) => Promise<unknown>;
const session = vi.hoisted(() => ({ current: null as { userId: string; mutate: Mutate } | null }));

vi.mock("@/lib/auth-server", () => ({
  isAuthenticated: async () => session.current !== null,
  getToken: async () => (session.current ? "token" : undefined),
  getUserId: async () => session.current?.userId ?? null,
}));
vi.mock("convex/nextjs", () => ({
  fetchMutation: (ref: FunctionReference<"mutation">, args: Record<string, unknown>) => session.current!.mutate(ref, args),
}));
vi.mock("@/lib/server-logger", () => ({ logger: { info() {}, warn() {}, error() {}, flush: async () => {} } }));
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), after: () => {} }));

const modules = import.meta.glob("../../../convex/**/*.*s");
const betterAuthModules = import.meta.glob("../../../convex/betterAuth/**/*.*s");

const NOW = 1_700_000_000_000;
const TODAY = new Date(NOW).toISOString().slice(0, 10);
const PAGE = { url: "https://example.com/huts", prompt: "any Feb start date" };

const scraper = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  scraper.mockReset();
  scraper.mockImplementation(async (url) =>
    Response.json(url.endsWith("/api/scrape") ? { text: "Hut A, 3 Feb" } : { schema: { items: [] }, matches: [], totalItems: 0 })
  );
  vi.stubGlobal("fetch", scraper);
});
afterEach(() => {
  session.current = null;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

/** A signed-in user, with `used` of today's scans already spent. */
async function signIn(used = 0) {
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const user = (await t.mutation(components.betterAuth.adapter.create, {
    input: { model: "user", data: { name: "A Person", email: "a@example.com", emailVerified: true, createdAt: NOW, updatedAt: NOW } },
  })) as { _id: string };
  const userId = user._id;
  const as = t.withIdentity({ subject: userId, email: "a@example.com" });
  if (used > 0) {
    await t.run((ctx) => ctx.db.insert("userTiers", { userId, tier: "free", dailyScans: used, dailyScansDate: TODAY, updatedAt: NOW }));
  }
  session.current = { userId, mutate: (ref, args) => as.mutation(ref, args) };
  const scansUsed = async () =>
    (await t.run((ctx) => ctx.db.query("userTiers").withIndex("by_userId", (q) => q.eq("userId", userId)).unique()))?.dailyScans ?? 0;
  return { t, as, userId, scansUsed };
}

function post(route: (request: Request) => Promise<Response>, body: unknown) {
  return route(new Request("https://pagealert.test/api/scraper", { method: "POST", body: JSON.stringify(body) }));
}

test("a free user's 11th scan of the day is refused before the scraper is called", async () => {
  const { scansUsed } = await signIn(9);

  expect((await post(extract, PAGE)).status).toBe(200);
  const refused = await post(extract, PAGE);

  expect(refused.status).toBe(429);
  expect(await refused.json()).toEqual({
    error: "You have used all 10 of today's scans. Try again after midnight UTC. Automatic checks keep running.",
    remaining: 0,
    limit: 10,
  });
  expect((await post(scrape, PAGE)).status).toBe(429);
  expect(scraper).toHaveBeenCalledTimes(1);
  expect(await scansUsed()).toBe(10);
});

test("a banned user is refused by both routes with nothing spent and nothing scraped", async () => {
  const { t, userId, scansUsed } = await signIn();
  await t.run((ctx) => ctx.db.insert("bannedUsers", { userId, email: "a@example.com", bannedBy: "admin@example.com", bannedAt: NOW }));

  for (const body of [PAGE, { ...PAGE, scrapedText: "Hut A, 3 Feb" }]) {
    const refused = await post(extract, body);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: "This account has been suspended." });
  }
  expect((await post(scrape, PAGE)).status).toBe(403);

  expect(scraper).not.toHaveBeenCalled();
  expect(await scansUsed()).toBe(0);
});

test("with nobody signed in, neither route spends or scrapes", async () => {
  expect((await post(extract, PAGE)).status).toBe(401);
  expect((await post(scrape, PAGE)).status).toBe(401);
  expect(scraper).not.toHaveBeenCalled();
});

// The create flow: fetch the page, then send its text back to be read.
test("a first scan, the scrape then the extract of its text, costs one scan", async () => {
  const { scansUsed } = await signIn();

  const scraped = (await (await post(scrape, { url: PAGE.url })).json()) as { text: string };
  const extracted = await post(extract, { ...PAGE, scrapedText: scraped.text });

  expect(extracted.status).toBe(200);
  expect(scraper).toHaveBeenCalledTimes(2);
  expect(await scansUsed()).toBe(1);
});

// A Great Walk's link does not say which walk.
test("a scrape tells the scraper what the user is looking for", async () => {
  await signIn();
  await post(scrape, { url: PAGE.url, about: "Kepler, luxmore hut" });
  expect(JSON.parse(String(scraper.mock.calls[0]![1].body))).toEqual({ url: PAGE.url, about: "Kepler, luxmore hut" });
});

// Without the text, the extract fetches the page again: a second scan's work.
test("a scrape does not cover an extract that sends no text back", async () => {
  const { scansUsed } = await signIn();

  await post(scrape, { url: PAGE.url });
  expect((await post(extract, PAGE)).status).toBe(200);

  expect(await scansUsed()).toBe(2);
});

// Text in the request skips the scrape and goes straight to the model.
test("text sent with no scrape behind it is charged a scan, and refused when none are left", async () => {
  const { scansUsed } = await signIn(9);

  expect((await post(extract, { ...PAGE, scrapedText: "anything" })).status).toBe(200);
  expect(await scansUsed()).toBe(10);
  expect((await post(extract, { ...PAGE, scrapedText: "anything" })).status).toBe(429);
  expect(scraper).toHaveBeenCalledTimes(1);
});

test("two extracts sent at once on the day's last scan: one runs, one is refused", async () => {
  const { scansUsed } = await signIn(9);

  const responses = await Promise.all([post(extract, PAGE), post(extract, PAGE)]);

  expect(responses.map((r) => r.status).sort()).toEqual([200, 429]);
  expect(scraper).toHaveBeenCalledTimes(1);
  expect(await scansUsed()).toBe(10);
});

// The browser's own session could call a refund, so there is none: a scan is
// spent when it starts, as a rescan always was.
test("a scan the scraper fails is still spent", async () => {
  const { scansUsed } = await signIn();

  scraper.mockResolvedValueOnce(Response.json({ error: "browser crashed" }, { status: 500 }));
  expect((await post(extract, PAGE)).status).toBe(500);
  scraper.mockRejectedValueOnce(new TypeError("fetch failed"));
  expect((await post(scrape, PAGE)).status).toBe(502);

  expect(await scansUsed()).toBe(2);
});

test("a request refused for its own shape, or with no scraper set up, spends nothing", async () => {
  const { scansUsed } = await signIn();

  expect((await post(extract, { url: PAGE.url })).status).toBe(400);
  expect((await post(scrape, {})).status).toBe(400);
  vi.stubEnv("SCRAPER_URL", "");
  expect((await post(extract, PAGE)).status).toBe(503);
  expect((await post(scrape, PAGE)).status).toBe(503);

  expect(scraper).not.toHaveBeenCalled();
  expect(await scansUsed()).toBe(0);
});

// If the budget cannot be checked, the scan does not run on trust.
test("when the budget cannot be read, nothing is sent to the scraper", async () => {
  await signIn();
  session.current!.mutate = async () => {
    throw new Error("Convex is unreachable");
  };

  expect((await post(extract, PAGE)).status).toBe(503);
  expect((await post(scrape, PAGE)).status).toBe(503);
  expect(scraper).not.toHaveBeenCalled();
});

test("a rescan is marked scanning by the server, and a refused one leaves the monitor alone", async () => {
  const { t, as, scansUsed } = await signIn(8);
  const id: Id<"monitors"> = await as.mutation(api.monitors.create, { ...PAGE, name: "Milford", checkInterval: "24h" });
  await t.run((ctx) => ctx.db.patch(id, { status: "active" }));

  expect((await post(extract, { ...PAGE, monitorId: id })).status).toBe(200);
  expect((await t.run((ctx) => ctx.db.get(id)))?.status).toBe("scanning");
  expect(await scansUsed()).toBe(9);

  await t.run(async (ctx) => {
    await ctx.db.patch(id, { status: "active" });
    const row = await ctx.db.query("userTiers").unique();
    await ctx.db.patch(row!._id, { dailyScans: 10 });
  });
  expect((await post(extract, { ...PAGE, monitorId: id })).status).toBe(429);
  expect((await t.run((ctx) => ctx.db.get(id)))?.status).toBe("active");
  expect(scraper).toHaveBeenCalledTimes(1);
});

// The dashboard reads a 429 from this route as "refused, nothing started" and
// leaves the monitor alone. The scraper answers 429 too, when it is busy or
// the model is rate limited, and by then the monitor is marked scanning.
test("a scan the scraper turns away as busy is answered as a failed scan, not a refused one", async () => {
  const { t, as } = await signIn();
  const id: Id<"monitors"> = await as.mutation(api.monitors.create, { ...PAGE, name: "Milford", checkInterval: "24h" });
  await t.run((ctx) => ctx.db.patch(id, { status: "active" }));
  const busy = { error: "extract_failed", message: "Too many concurrent scraping requests. Please try again later." };

  scraper.mockResolvedValueOnce(Response.json(busy, { status: 429 }));
  const failed = await post(extract, { ...PAGE, monitorId: id });

  expect(failed.status).toBe(503);
  expect(await failed.json()).toEqual(busy);
  expect((await t.run((ctx) => ctx.db.get(id)))?.status).toBe("scanning");

  scraper.mockResolvedValueOnce(new Response("Too Many Requests", { status: 429 }));
  expect((await post(extract, { ...PAGE, monitorId: id })).status).toBe(503);
});

// A tab loaded before the routes spent the scan still asks for one itself,
// then calls the extract route with no monitor named. Charged at both, each
// rescan would cost two, and the day's last would fail the monitor.
test("a rescan from a tab loaded before the routes spent the scan costs one, the day's last included", async () => {
  const { as, scansUsed } = await signIn(9);

  expect(await as.mutation(api.tiers.consumeScan, {})).toEqual({ success: true, remaining: 1, limit: 10 });
  expect((await post(extract, PAGE)).status).toBe(200);
  expect(await scansUsed()).toBe(10);

  expect(await as.mutation(api.tiers.consumeScan, {})).toEqual({ success: false, remaining: 0, limit: 10 });
  expect(scraper).toHaveBeenCalledTimes(1);
});
