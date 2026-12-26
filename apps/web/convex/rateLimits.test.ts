/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import betterAuthSchema from "./betterAuth/schema";
import { api, components, internal } from "./_generated/api";
import schema from "./schema";
import { SITE_KEY_HEADER, VISITOR_HEADER } from "./shared";

const SITE = "https://pagealert.test";

// Read when betterAuth/auth.ts loads, so they are set before any import.
vi.hoisted(() => {
  Object.assign(process.env, {
    SITE_URL: "https://pagealert.test",
    CONVEX_SITE_URL: "https://pagealert.test",
    BETTER_AUTH_SECRET: "a-test-secret-that-is-long-enough-to-use",
  });
});

const modules = import.meta.glob("./**/*.*s");
const betterAuthModules = import.meta.glob("./betterAuth/**/*.*s");

const MINUTE = 60_000;
const START = 1_800_000_000_000;
let now = START;

beforeEach(() => {
  now = START;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  vi.stubEnv("SCRAPER_API_KEY", "the-shared-key");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function setup() {
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const post = async (path: string, body: unknown, headers: Record<string, string>) => {
    const res = await t.fetch(`/api/auth${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: SITE, ...headers },
      body: JSON.stringify(body),
    });
    return res.status;
  };
  return { t, post };
}

/** The headers our own site adds, for a visitor at `ip`. */
const from = (ip: string) => ({ [VISITOR_HEADER]: ip, [SITE_KEY_HEADER]: "the-shared-key" });

/** A body for each limited path. Every email is new, so only the visitor is shared. */
const body = (path: string, i: number) =>
  path === "/reset-password"
    ? { newPassword: "correct horse battery", token: `guess-${i}` }
    : { email: `p${i}@example.com`, password: "short", name: "P" };

// The numbers are the protection: ten thousand tries is a guessing attack, ten is a typo.
test.each([
  ["/sign-in/email", 10, 15],
  ["/sign-up/email", 10, 60],
  ["/request-password-reset", 5, 60],
  ["/reset-password", 10, 60],
  ["/send-verification-email", 5, 60],
])("%s: one visitor gets %i tries in %i minutes", async (path, max, minutes) => {
  const { post } = setup();
  for (let i = 0; i < max; i++) expect(await post(path, body(path, i), from("203.0.113.7"))).not.toBe(429);
  expect(await post(path, body(path, max), from("203.0.113.7"))).toBe(429);
  // Someone else is not held up by them.
  expect(await post(path, body(path, max), from("198.51.100.4"))).not.toBe(429);

  now = START + minutes * MINUTE - 1;
  expect(await post(path, body(path, max), from("203.0.113.7"))).toBe(429);
  now = START + minutes * MINUTE;
  expect(await post(path, body(path, max), from("203.0.113.7"))).not.toBe(429);
});

// Convex's address is public, so a caller can skip our site and send any header they like.
test.each([
  ["x-forwarded-for", (i: number) => ({ "x-forwarded-for": `10.0.0.${i}` })],
  ["the visitor header with no key", (i: number) => ({ [VISITOR_HEADER]: `10.0.0.${i}` })],
  ["the visitor header with a wrong key", (i: number) => ({ [VISITOR_HEADER]: `10.0.0.${i}`, [SITE_KEY_HEADER]: `guess-${i}` })],
])("a new address in %s on every try does not buy more tries", async (_, headers) => {
  const { post } = setup();
  for (let i = 0; i < 10; i++) await post("/sign-in/email", body("/sign-in/email", i), headers(i));
  expect(await post("/sign-in/email", body("/sign-in/email", 10), headers(10))).toBe(429);
  // And they cannot use up a real visitor's tries.
  expect(await post("/sign-in/email", body("/sign-in/email", 10), from("203.0.113.7"))).not.toBe(429);
});

test("with no shared key set, an empty key header is not taken for our site", async () => {
  vi.stubEnv("SCRAPER_API_KEY", "");
  const { post } = setup();
  const headers = (i: number) => ({ [VISITOR_HEADER]: `10.0.0.${i}`, [SITE_KEY_HEADER]: "" });
  for (let i = 0; i < 10; i++) await post("/sign-in/email", body("/sign-in/email", i), headers(i));
  expect(await post("/sign-in/email", body("/sign-in/email", 10), headers(10))).toBe(429);
});

// These send an email, so many visitors together could fill one stranger's inbox.
test.each(["/sign-up/email", "/request-password-reset", "/send-verification-email"])(
  "%s: one inbox gets 3 an hour, however many visitors ask",
  async (path) => {
    const { post } = setup();
    const victim = (i: number) => ({ email: i % 2 ? "victim@example.com" : "VICTIM@example.com" });
    for (let i = 0; i < 3; i++) expect(await post(path, victim(i), from(`203.0.113.${i}`))).not.toBe(429);
    expect(await post(path, victim(3), from("203.0.113.3"))).toBe(429);
    expect(await post(path, { email: "other@example.com" }, from("203.0.113.3"))).not.toBe(429);
    now = START + 60 * MINUTE;
    expect(await post(path, victim(4), from("203.0.113.4"))).not.toBe(429);
  }
);

// Each says whether a password is right, so with a stolen session each is a place to guess it.
test.each([
  ["/change-password", { currentPassword: "guess", newPassword: "correct horse battery" }],
  ["/verify-password", { password: "guess" }],
])("%s, which nothing uses, is off", async (path, guess) => {
  const { post } = setup();
  expect(await post(path, guess, from("203.0.113.7"))).toBe(404);
});

// If the site's key stops matching Convex's, everyone shares one count and most
// people cannot sign in. Nobody would say so.
test("the operator hears once a day when callers without the key reach their limit", async () => {
  const { t, post } = setup();
  const alerts = async () =>
    (await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter((f) => f.name === "admin:notify");
  for (let i = 0; i < 11; i++) await post("/sign-in/email", body("/sign-in/email", i), from("203.0.113.7"));
  for (let i = 0; i < 10; i++) await post("/sign-in/email", body("/sign-in/email", i), {});
  expect(await alerts()).toHaveLength(0);
  for (let i = 0; i < 3; i++) await post("/sign-in/email", body("/sign-in/email", i), {});
  expect(await alerts()).toHaveLength(1);
  expect(JSON.stringify((await alerts())[0]?.args)).toContain("SCRAPER_API_KEY");
});

// Guessing one person's password from many addresses. One visitor can make 40
// tries an hour, so it takes at least three of them to lock the owner out.
test("one account gets 100 sign-in tries an hour, however many visitors try", async () => {
  const { t, post } = setup();
  const guess = (i: number) => post("/sign-in/email", { email: "Victim@example.com", password: "guess" }, from(`203.0.113.${i}`));
  expect(await guess(0)).toBe(401);
  await t.run(async (ctx) => {
    const row = (await ctx.db.query("rateLimits").collect()).find((r) => r.key === "/sign-in/email|victim@example.com");
    await ctx.db.patch(row!._id, { count: 99 });
  });
  expect(await guess(1)).toBe(401);
  expect(await guess(2)).toBe(429);
  now = START + 60 * MINUTE;
  expect(await guess(3)).toBe(401);
});

test("tries made at the same moment are all counted", async () => {
  const { post } = setup();
  const statuses = await Promise.all(
    Array.from({ length: 14 }, (_, i) => post("/sign-in/email", body("/sign-in/email", i), from("203.0.113.7")))
  );
  expect(statuses.filter((s) => s === 429)).toHaveLength(4);
});

// A row holds an IP or an email address, so it goes once it no longer limits anything.
test("the sweep deletes finished counts and keeps live ones", async () => {
  const { t, post } = setup();
  await post("/sign-in/email", body("/sign-in/email", 0), from("203.0.113.7"));
  await post("/sign-up/email", body("/sign-up/email", 0), from("203.0.113.7"));
  now = START + 15 * MINUTE;
  await t.mutation(internal.rateLimits.sweep, {});
  const keys = await t.run(async (ctx) => (await ctx.db.query("rateLimits").collect()).map((r) => r.key));
  expect(keys.sort()).toEqual(["/sign-in/email|p0@example.com", "/sign-up/email|203.0.113.7", "/sign-up/email|p0@example.com"]);
});

test("the sweep clears a backlog bigger than one batch", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  const { t } = setup();
  await t.run(async (ctx) => {
    for (let i = 0; i < 1001; i++) await ctx.db.insert("rateLimits", { key: `k${i}`, count: 1, endsAt: START - 1 });
  });
  await t.mutation(internal.rateLimits.sweep, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  vi.useRealTimers();
  expect(await t.run((ctx) => ctx.db.query("rateLimits").collect())).toEqual([]);
});

test("a user gets 5 test emails a day", async () => {
  vi.stubEnv("RESEND_API_KEY", "re_test");
  const send = vi.fn(async () => Response.json({ id: "re_1" }));
  vi.stubGlobal("fetch", send);
  const { t } = setup();
  const signedIn = async (email: string) => {
    const user = { name: "P", email, emailVerified: true, createdAt: START, updatedAt: START };
    const { _id } = await t.run((ctx) =>
      ctx.runMutation(components.betterAuth.adapter.create, { input: { model: "user", data: user } })
    );
    return t.withIdentity({ subject: _id, email });
  };
  const ann = await signedIn("ann@example.com");
  for (let i = 0; i < 5; i++) await ann.action(api.notifications.sendTestEmail, {});
  await expect(ann.action(api.notifications.sendTestEmail, {})).rejects.toThrow("You've tried 5 test emails today.");
  expect(send).toHaveBeenCalledTimes(5);
  await (await signedIn("bob@example.com")).action(api.notifications.sendTestEmail, {});
  now = START + 24 * 60 * MINUTE;
  await ann.action(api.notifications.sendTestEmail, {});
  expect(send).toHaveBeenCalledTimes(7);
});
