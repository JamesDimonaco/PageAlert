/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import betterAuthSchema from "./betterAuth/schema";
import { deleteAllUserData } from "./account";

const modules = import.meta.glob("./**/*.*s");
const betterAuthModules = import.meta.glob("./betterAuth/**/*.*s");

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const picture = (of: string) => ({ jpeg: btoa(`jpeg of ${of}`), of });
const READ = { accessible: true, contentHash: "text-1", candidates: [], totalEntries: 1 };

/** A monitor whose scraper answers every call with `answer`. */
async function setup(answer: () => Response, seed: Partial<Doc<"monitors">> = {}) {
  vi.stubEnv("SCRAPER_URL", "https://scraper.test");
  vi.stubEnv("SCRAPER_API_KEY", "key");
  const asked: { path: string; pictureUnless?: string }[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const { pathname, hostname } = new URL(url);
    if (hostname !== "scraper.test") return new Response("not mocked", { status: 500 });
    asked.push({ path: pathname, ...JSON.parse(String(init?.body)) });
    return answer();
  });
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const id = await t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId: "user_1", name: "Shop", url: "https://shop.test/", prompt: "a lamp", status: "active", checkInterval: "1h",
      schema: { items: [], matchConditions: {} }, matchCount: 0, candidateKeys: [], checkCount: 5,
      lastAiExtractAt: Date.now(), createdAt: Date.now(), updatedAt: Date.now(), ...seed,
    })
  );
  const monitor = async () => (await t.run((ctx) => ctx.db.get(id)))!;
  const check = async () => {
    await t.run((ctx) => ctx.db.patch(id, { nextCheckAt: 0 }));
    await t.action(internal.scheduler.runScheduledChecks, {});
    return monitor();
  };
  /** What every stored file holds, so one left behind shows up. */
  const files = () =>
    t.run(async (ctx) => {
      const stored = await ctx.db.system.query("_storage").collect();
      return Promise.all(stored.map(async ({ _id }) => (await ctx.storage.get(_id))!.text()));
    });
  return { t, id, owner: t.withIdentity({ subject: "user_1" }), monitor, check, files, asked };
}

test("a check keeps the page's picture, and the next one replaces it", async () => {
  let of = "text-1";
  const { id, owner, check, files, asked } = await setup(() => Response.json({ ...READ, contentHash: of, picture: picture(of) }));
  await check();
  expect(await files()).toEqual(["jpeg of text-1"]);
  expect(await owner.query(api.pictures.latest, { monitorId: id })).toMatchObject({ url: expect.stringContaining("http"), failed: false });
  of = "text-2";
  await check();
  expect(await files()).toEqual(["jpeg of text-2"]);
  // So the scraper takes none of a page that has not changed.
  expect(asked.map((a) => a.pictureUnless)).toEqual(["", "text-1"]);
});

// A scraper from before pictures sends none.
test("a check with no picture keeps the last one", async () => {
  let answer: object = { ...READ, picture: picture("text-1") };
  const { check, files } = await setup(() => Response.json(answer));
  await check();
  answer = { ...READ, contentHash: "text-2" };
  expect((await check()).contentFingerprint).toBe("text-2");
  expect(await files()).toEqual(["jpeg of text-1"]);
});

test.each([
  ["blocked", () => Response.json({ accessible: false, blocked: true, blockReason: "HTTP 403", picture: picture("wall") })],
  ["empty", () => Response.json({ accessible: false, picture: picture("wall") })],
  ["gone", () => Response.json({ error: "check_failed", message: "Page not found (HTTP 404).", picture: picture("wall") }, { status: 404 })],
])("a page that is %s is pictured as a failure, and the check still fails", async (_, answer) => {
  const { id, owner, check, files } = await setup(answer);
  expect((await check()).retryCount).toBe(1);
  expect(await files()).toEqual(["jpeg of wall"]);
  expect(await owner.query(api.pictures.latest, { monitorId: id })).toMatchObject({ failed: true });
});

// Its first scan failed, so every retry is a full read and not a quick check.
test("a monitor never read is pictured by its full read", async () => {
  const blocked = () => Response.json({ error: "blocked", message: "Site is blocking automated access: HTTP 403", picture: picture("wall") }, { status: 403 });
  const { check, files, asked } = await setup(blocked, { schema: undefined, checkCount: 0 });
  await check();
  expect(asked).toMatchObject([{ path: "/api/extract", pictureUnless: "" }]);
  expect(await files()).toEqual(["jpeg of wall"]);
});

test("a picture of the page the monitor watched before is not kept", async () => {
  const { t, id, owner, check, files } = await setup(() => Response.json({ ...READ, picture: picture("text-1") }));
  await check();
  await owner.mutation(api.monitors.update, { id, url: "https://other.test/" });
  expect(await files()).toEqual([]);
  // A check that began before the link changed
  const file = await t.run((ctx) => ctx.storage.store(new Blob(["late"])));
  await t.mutation(internal.pictures.save, { monitorId: id, url: "https://shop.test/", file, of: "text-1", failed: false });
  expect(await files()).toEqual([]);
});

test("only the owner sees it", async () => {
  const { t, id, check } = await setup(() => Response.json({ ...READ, picture: picture("text-1") }));
  await check();
  expect(await t.query(api.pictures.latest, { monitorId: id })).toBeNull();
  expect(await t.withIdentity({ subject: "user_2" }).query(api.pictures.latest, { monitorId: id })).toBeNull();
});

test("it goes with the monitor, and with the account", async () => {
  const one = await setup(() => Response.json({ ...READ, picture: picture("text-1") }));
  await one.check();
  expect(await one.files()).toHaveLength(1);
  await one.owner.mutation(api.monitors.remove, { id: one.id });
  expect(await one.files()).toEqual([]);

  const two = await setup(() => Response.json({ ...READ, picture: picture("text-1") }));
  await two.check();
  expect(await two.files()).toHaveLength(1);
  await two.t.run((ctx) => deleteAllUserData(ctx, "user_1", "user_1@example.test"));
  expect(await two.files()).toEqual([]);
});
