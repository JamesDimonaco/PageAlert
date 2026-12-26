/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { components } from "./_generated/api";
import betterAuthSchema from "./betterAuth/schema";
import schema from "./schema";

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
const HOUR = 60 * 60_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Math.ceil(1_700_000_000_000 / HOUR) * HOUR);
});
afterEach(() => vi.useRealTimers());

// Anyone can register an app without signing in, and each one is a row kept for good.
test("500 apps can register in an hour, and the next is refused until the hour ends", async () => {
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const post = (body: unknown) =>
    t.fetch("/api/auth/oauth2/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const register = () =>
    post({
      client_name: "Claude",
      redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
      token_endpoint_auth_method: "none",
    });
  const registered = async () =>
    (
      await t.query(components.betterAuth.adapter.findMany, {
        model: "oauthClient",
        paginationOpts: { numItems: 1000, cursor: null },
      })
    ).page.length;

  // A broken client that registers nothing must not use up everyone's allowance.
  expect((await post({})).status).toBe(400);
  for (let i = 0; i < 500; i++) expect((await register()).status).toBeLessThan(300);
  expect(await registered()).toBe(500);

  const refused = await register();
  expect(refused.status).toBe(429);
  expect(await registered()).toBe(500);

  // Nobody new can connect until the hour ends, so the admin is told, once.
  await register();
  const alerts = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  expect(alerts.filter((a) => a.name.includes("notify")).map((a) => a.args[0])).toEqual([
    { text: expect.stringContaining("500 AI app registrations") },
  ]);

  vi.setSystemTime(Date.now() + HOUR);
  expect((await register()).status).toBeLessThan(300);
});
