/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import schema from "./schema";
import { api, components, internal } from "./_generated/api";
import betterAuthSchema from "./betterAuth/schema";
import type { Doc } from "./_generated/dataModel";
import { isBlockedError, isProxyFirstHost, MAX_RETRIES, PROXY_REPROBE_EVERY } from "./shared";

const modules = import.meta.glob("./**/*.*s");
const betterAuthModules = import.meta.glob("./betterAuth/**/*.*s");

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const NOW = Date.now();
const COSTCO = "https://www.costco.com/p/-/bose-quietcomfort-sc-headphones-2nd-gen/4201038052";

function setup() {
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  return t;
}

async function insert(t: ReturnType<typeof setup>, url: string, extra: Partial<Doc<"monitors">> = {}) {
  return t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "user_1", name: "watch", url, prompt: "in stock", status: "active", checkInterval: "1h",
      matchCount: 0, lastAiExtractAt: NOW, nextCheckAt: 0, checkCount: 1, createdAt: NOW, updatedAt: NOW,
      schema: { items: [], matchConditions: {} }, ...extra,
    })
  );
}

/** Run one scheduler pass and return the body of each quick-check request it sent. */
async function quickCheckBodies(t: ReturnType<typeof setup>) {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/api/quick-check")) {
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({ accessible: true, contentHash: "page-1", candidates: [], totalEntries: 1 });
    }
    return new Response("not mocked", { status: 500 });
  });
  await t.action(internal.scheduler.runScheduledChecks, {});
  return bodies;
}

// Costco serves our browser an empty page, never a CAPTCHA, so it never read
// as blocked and every retry went direct and failed the same way.
test("costco.com and its subdomains are proxy-first, look-alikes are not", () => {
  expect(isProxyFirstHost(COSTCO)).toBe(true);
  expect(isProxyFirstHost("https://costco.com/x")).toBe(true);
  expect(isProxyFirstHost("https://notcostco.com/x")).toBe(false);
  expect(isProxyFirstHost("https://www.costco.com.evil.test/x")).toBe(false);
  expect(isProxyFirstHost("not a url")).toBe(false);
});

// A page that is briefly empty is not a block. Counted as one, a working paid
// monitor would move to the proxy, take the 6-hour floor and could be parked.
test("an empty page does not count as a block", () => {
  expect(
    isBlockedError("Page inaccessible — no meaningful content found. The page may be down or require JavaScript that couldn't load.")
  ).toBe(false);
});

const EMPTY = "Page inaccessible — no meaningful content found. The page may be down or require JavaScript that couldn't load.";

// Prod, 18/11/2026: a Harvey Norman monitor read once, then got an empty page
// four times running and its owner deleted it. Costco did the same until it
// was listed by hand. A site that answers our browser with nothing never
// reads as blocked, so nothing ever tried the proxy.
test("a page that came back empty is retried through the proxy", async () => {
  const t = setup();
  await insert(t, "https://shop.test/empty", { retryCount: 1, lastError: EMPTY });
  const bodies = await quickCheckBodies(t);
  expect(bodies[0]?.useProxy).toBe(true);
});

/** The proxy reads a page that direct had just failed on with `error`. Returns the monitor after. */
async function proxyRescue(t: ReturnType<typeof setup>, id: Doc<"monitors">["_id"], error: string) {
  await t.run((ctx) => ctx.db.patch(id, { retryCount: 1, lastError: error, nextCheckAt: 0 }));
  const bodies = await quickCheckBodies(t);
  expect(bodies[0]?.useProxy).toBe(true);
  return (await t.run((ctx) => ctx.db.get(id)))!;
}

const SLOW = "Page took too long to load. The site may be slow or blocking automated access.";
const BLOCKED = "Site is blocking automated access: HTTP 403. Try a different URL or check if the site requires login.";

// An empty or slow page is weak evidence. Prod, 6 to 20/11/2026: four
// monitors saw one empty page and never another, and three saw 19 to 32.
// The proxy's 6-hour floor is for the three, so it takes two in a row.
test.each([
  ["an empty", EMPTY],
  ["a slow", SLOW],
])("a site the proxy has to rescue from %s page twice running stays on the proxy", async (_name, error) => {
  const t = setup();
  const id = await insert(t, "https://shop.test/soft", { checkInterval: "15m" });

  const once = await proxyRescue(t, id, error);
  expect(once.proxyPreferred).not.toBe(true);
  // Still on its own interval, not the proxy's 6-hour floor.
  expect(once.nextCheckAt! - Date.now()).toBeLessThan(16 * 60_000);

  expect((await proxyRescue(t, id, error)).proxyPreferred).toBe(true);
});

test("a direct read between two rescues starts the count again", async () => {
  const t = setup();
  const id = await insert(t, "https://shop.test/soft");
  await proxyRescue(t, id, EMPTY);
  await t.run((ctx) => ctx.db.patch(id, { nextCheckAt: 0 }));
  expect((await quickCheckBodies(t))[0]?.useProxy).toBeUndefined();
  expect((await proxyRescue(t, id, EMPTY)).proxyPreferred).not.toBe(true);
});

// A page that is down is also empty, and the proxy cannot fix that. One paid
// attempt is the whole budget: if the proxy saw an empty page too, the later
// retries and the 6-hourly recovery lane go back to free direct fetches.
test.each([
  ["on the second retry", { retryCount: 2 }],
  ["on the recovery lane", { status: "error" as const, retryCount: MAX_RETRIES }],
])("an empty page is not sent to the proxy %s", async (_name, state) => {
  const t = setup();
  // Free tier: a paid one makes its second retry a forced AI read, not a quick check.
  await insert(t, "https://shop.test/empty", { ...state, lastError: EMPTY });
  const bodies = await quickCheckBodies(t);
  expect(bodies[0]?.url).toBe("https://shop.test/empty");
  expect(bodies[0]?.useProxy).toBeUndefined();
});

test("a real block that the proxy gets past does move it onto the proxy", async () => {
  const t = setup();
  const id = await insert(t, "https://shop.test/blocked", { retryCount: 1, lastError: BLOCKED });
  await quickCheckBodies(t);
  expect((await t.run((ctx) => ctx.db.get(id)))?.proxyPreferred).toBe(true);
});

// The proxy cannot post DOC's form, so the scraper asks direct whatever it is
// told. Counted as a rescue, that moved the monitor to the 6-hour floor.
test("a blocked Great Walk form is not retried through the proxy", async () => {
  const t = setup();
  const id = await insert(t, "https://bookings.doc.govt.nz/Web/Default.aspx#!greatwalk-result", { retryCount: 1, lastError: BLOCKED });
  expect((await quickCheckBodies(t))[0]?.useProxy).toBeUndefined();
  expect((await t.run((ctx) => ctx.db.get(id)))?.proxyPreferred).not.toBe(true);
});

test("a Great Walk form left on the proxy is not sent back to it by a refused check", async () => {
  const t = setup();
  const { fetches } = await reprobePass(t, { direct: REFUSED.blocked, proxy: PAGE }, { url: "https://bookings.doc.govt.nz/Web/Default.aspx#!greatwalk-result" });
  expect(fetches).toEqual(["direct"]);
});

test("a proxy-first site's first scheduled check goes through the proxy", async () => {
  const t = setup();
  await insert(t, COSTCO);
  await insert(t, "https://shop.test/plain");
  const bodies = await quickCheckBodies(t);
  expect(bodies.find((b) => b.url === COSTCO)?.useProxy).toBe(true);
  expect(bodies.find((b) => b.url === "https://shop.test/plain")?.useProxy).toBeUndefined();
});

// The periodic direct re-probe exists to let a site drop off the proxy. A
// listed site is on it by our decision, so a direct probe is a wasted check.
test("a proxy-first site is never re-probed direct", async () => {
  const t = setup();
  await insert(t, COSTCO, { proxyPreferred: true, checkCount: PROXY_REPROBE_EVERY - 1 });
  const bodies = await quickCheckBodies(t);
  expect(bodies[0]?.useProxy).toBe(true);
});

const SLOW_PROXY = "Page took too long to load, even through the proxy.";
const REFUSED = {
  blocked: () => Response.json({ accessible: false, blocked: true, blockReason: "HTTP 403" }),
  empty: () => Response.json({ accessible: false }),
  slow: () => Response.json({ error: "check_failed", message: SLOW }, { status: 504 }),
};
const PAGE = () => Response.json({ accessible: true, contentHash: "page-1", candidates: [], totalEntries: 1 });

/** One scheduler pass on a site known to need the proxy, on a check due to try it direct again. Lists how each fetch went. */
async function reprobePass(
  t: ReturnType<typeof setup>,
  answers: { direct: () => Response; proxy: () => Response },
  extra: Partial<Doc<"monitors">> = {},
  before?: () => Promise<void>
) {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  const id = await insert(t, "https://shop.test/walled", { proxyPreferred: true, checkCount: 7, checkInterval: "6h", ...extra });
  await before?.();
  const fetches: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (!url.endsWith("/api/quick-check")) return new Response("not mocked", { status: 500 });
    const via = (JSON.parse(String(init?.body)) as { useProxy?: boolean }).useProxy ? "proxy" : "direct";
    fetches.push(via);
    return answers[via]();
  });
  const pass = async () => {
    fetches.length = 0;
    await t.run((ctx) => ctx.db.patch(id, { nextCheckAt: 0 }));
    await t.action(internal.scheduler.runScheduledChecks, {});
    return { fetches: [...fetches], monitor: (await t.run((ctx) => ctx.db.get(id)))! };
  };
  return { ...(await pass()), pass };
}

const counter = (t: ReturnType<typeof setup>, prefix: string) =>
  t.run(async (ctx) => (await ctx.db.query("counters").collect()).filter((c) => c.name.startsWith(prefix)).reduce((sum, c) => sum + c.value, 0));

// Prod, 26/11 to 26/12/2026: 295 of 535 failed checks were this re-probe being
// refused by a shop already known to refuse it. Each one told the owner the
// site was blocking us, on a monitor that was working.
test.each(["blocked", "empty", "slow"] as const)("a re-probe that comes back %s carries on through the proxy, and is no failure", async (answer) => {
  const t = setup();
  const { fetches, monitor } = await reprobePass(t, { direct: REFUSED[answer], proxy: PAGE });
  expect(fetches).toEqual(["direct", "proxy"]);
  expect(monitor).toMatchObject({ status: "active", retryCount: 0, checkCount: 8, proxyPreferred: true });
  expect(monitor.lastError).toBeUndefined();
  const logs = await t.run((ctx) => ctx.db.query("scrapeLogs").collect());
  expect(logs.map((l) => [l.status, l.strategy])).toEqual([["success", "quick-check+proxy"]]);
  // One paid fetch, as when the retry two minutes later made it, and routine
  // traffic rather than an escalation.
  expect(await counter(t, "fallback:calls:")).toBe(1);
  expect(await counter(t, "fallback:escalations:")).toBe(0);
});

test("a re-probe that works takes the site off the proxy and pays for nothing", async () => {
  const t = setup();
  const { fetches, monitor } = await reprobePass(t, { direct: PAGE, proxy: PAGE });
  expect(fetches).toEqual(["direct"]);
  expect(monitor.proxyPreferred).toBe(false);
  expect(await counter(t, "fallback:calls:")).toBe(0);
});

// Prod, 30/11 to 23/12/2026: on six monitors the proxy was slow once, right
// after a re-probe. The next retry went direct, to a certain 403, so the owner
// got an error alert and no check for 6 hours, or 18.
test("retries after a re-probe stay on the proxy", async () => {
  const t = setup();
  const slow = () => Response.json({ error: "check_failed", message: SLOW_PROXY }, { status: 504 });
  const first = await reprobePass(t, { direct: REFUSED.blocked, proxy: slow });
  expect(first.monitor).toMatchObject({ retryCount: 1, lastError: SLOW_PROXY });
  expect((await first.pass()).fetches).toEqual(["proxy"]);
  expect((await first.pass()).fetches).toEqual(["proxy"]);
  // In error now, on the 6h recovery lane.
  expect((await first.pass()).fetches).toEqual(["proxy"]);
});

test("a refused re-probe spends nothing once the proxy budget is gone", async () => {
  const t = setup();
  const month = new Date().toISOString().slice(0, 7);
  const { fetches, monitor } = await reprobePass(t, { direct: REFUSED.blocked, proxy: PAGE }, {}, async () => {
    await t.run((ctx) => ctx.db.insert("counters", { name: `fallback:calls:${month}`, value: 1_000_000 }));
  });
  expect(fetches).toEqual(["direct"]);
  expect(monitor.lastError).toContain("HTTP 403");
});

// A site not known to need the proxy may be back in two minutes, for free.
test("an ordinary site's first block is not taken to the proxy in the same check", async () => {
  const t = setup();
  const { fetches, monitor } = await reprobePass(t, { direct: REFUSED.blocked, proxy: PAGE }, { proxyPreferred: undefined });
  expect(fetches).toEqual(["direct"]);
  expect(monitor.retryCount).toBe(1);
});

// Our scraper being away says nothing about the shop, and the proxy runs on it too.
test("a re-probe that never reached the scraper does not try the proxy", async () => {
  const t = setup();
  const { fetches, monitor } = await reprobePass(t, { direct: () => new Response("<html>", { status: 502 }), proxy: PAGE });
  expect(fetches).toEqual(["direct"]);
  expect(monitor.retryCount ?? 0).toBe(0);
  expect(await counter(t, "fallback:calls:")).toBe(0);
});

test("a refused re-probe spends nothing while our scraper is down", async () => {
  const t = setup();
  const { fetches } = await reprobePass(t, { direct: REFUSED.slow, proxy: PAGE }, {}, async () => {
    await t.run((ctx) => ctx.db.insert("counters", { name: "admin:scraper-down-since", value: NOW - 60 * 60_000 }));
  });
  expect(fetches).toEqual(["direct"]);
  expect(await counter(t, "fallback:calls:")).toBe(0);
});

test("a proxy-first site that fails through the proxy is not paid for twice", async () => {
  const t = setup();
  const { fetches } = await reprobePass(t, { direct: PAGE, proxy: REFUSED.empty }, { url: COSTCO });
  expect(fetches).toEqual(["proxy"]);
});

// The page was read direct. Only the AI refused it, in words that sound like a block.
test("an AI error on a re-probe that got in is not taken for the shop's refusal", async () => {
  const t = setup();
  const ai = () => Response.json({ error: "extract_failed", message: "AI service error 400: Output blocked by content filtering policy" }, { status: 500 });
  const { fetches } = await reprobePass(t, { direct: ai, proxy: PAGE });
  expect(fetches).toEqual(["direct"]);
  expect(await counter(t, "fallback:calls:")).toBe(0);
});

test("a re-probe's proxy call is handed back when the scraper faults on it", async () => {
  const t = setup();
  const fault = () => Response.json({ error: "check_failed", message: "fault", fault: "service" }, { status: 503 });
  const { fetches } = await reprobePass(t, { direct: REFUSED.blocked, proxy: fault });
  expect(fetches).toEqual(["direct", "proxy"]);
  expect(await counter(t, "fallback:calls:")).toBe(0);
});

// The hourly escalation cap is a sign of fleet-wide failure. A listed site's
// checks are routine, so a spent cap must not push them back to direct.
test("a proxy-first check is not an escalation, so the hourly cap does not stop it", async () => {
  const t = setup();
  await insert(t, COSTCO);
  const hour = new Date().toISOString().slice(0, 13);
  await t.run((ctx) => ctx.db.insert("counters", { name: `fallback:escalations:${hour}`, value: 1_000_000 }));
  const bodies = await quickCheckBodies(t);
  expect(bodies[0]?.useProxy).toBe(true);
});

// Every proxied check costs Scrapfly credit, so a listed site must take the
// same 6-hour floor as any other proxy-only site.
test("a proxy-first site that reads through the proxy becomes proxy-preferred", async () => {
  const t = setup();
  const id = await insert(t, COSTCO);
  await quickCheckBodies(t);
  expect((await t.run((ctx) => ctx.db.get(id)))?.proxyPreferred).toBe(true);
});

test("a first scan on a proxy-first site goes straight to the proxy", async () => {
  const t = setup();
  const user = (await t.mutation(components.betterAuth.adapter.create, {
    input: { model: "user", data: { name: "A Person", email: "a@example.com", emailVerified: true, createdAt: NOW, updatedAt: NOW } },
  })) as { _id: string };
  const owner = t.withIdentity({ subject: user._id, email: "a@example.com" });
  const id = await owner.mutation(api.monitors.create, { url: COSTCO, prompt: "in stock", name: "Bose", checkInterval: "24h" });
  expect(await owner.mutation(api.monitors.claimFirstScanProxy, { id, knownHost: true })).toBe(COSTCO);
});

// Faster checks can only be sold where we can deliver them: a proxy-only site
// checks every 6 hours on any plan, and paying users already have speed.
test("the Sprint offer goes to Free users on sites we can check fast", async () => {
  const { sprintOfferTo } = await import("./shared");
  const url = "https://shop.test/x";
  expect(sprintOfferTo("free", { userId: "u", url, proxyPreferred: undefined })).toEqual({ offerSprintTo: "u" });
  expect(sprintOfferTo("free", { userId: "u", url, proxyPreferred: true })).toEqual({});
  expect(sprintOfferTo("free", { userId: "u", url: COSTCO })).toEqual({});
  expect(sprintOfferTo("sprint", { userId: "u", url, proxyPreferred: undefined })).toEqual({});
  expect(sprintOfferTo("pro", { userId: "u", url })).toEqual({});
});
