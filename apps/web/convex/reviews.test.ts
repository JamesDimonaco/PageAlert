/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import betterAuthSchema from "./betterAuth/schema";

const modules = import.meta.glob("./**/*.*s");
const betterAuthModules = import.meta.glob("./betterAuth/**/*.*s");

/** A user with the two monitors a review needs, signed in. */
async function setup() {
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  await t.run(async (ctx) => {
    for (const name of ["A", "B"]) {
      await ctx.db.insert("monitors", {
        userId: "user_1", name, url: "https://shop.test/", prompt: "x", status: "active", checkInterval: "1h",
        matchCount: 0, createdAt: Date.now(), updatedAt: Date.now(),
      });
    }
  });
  const as = t.withIdentity({ subject: "user_1" });
  const submit = async () => {
    await as.mutation(api.reviews.submit, { displayName: "Sam", role: "Collector", quote: "Caught a restock I would have missed." });
    return (await t.run((ctx) => ctx.db.query("reviews").first()))!._id;
  };
  const publicQuotes = async () => (await t.query(api.reviews.listPublic, {})).map((r) => r.quote);
  return { t, as, submit, publicQuotes };
}

// The homepage shows these under "What our users say". Any free user with
// two monitors could put any words there, under any name.
test("a new review is not on the homepage until it is approved", async () => {
  const { t, submit, publicQuotes } = await setup();
  const id = await submit();
  expect(await publicQuotes()).toEqual([]);
  await t.mutation(internal.reviews.approve, { id });
  expect(await publicQuotes()).toEqual(["Caught a restock I would have missed."]);
});

test("the author sees their review is waiting for approval", async () => {
  const { as, submit } = await setup();
  await submit();
  expect(await as.query(api.reviews.mine, {})).toMatchObject({ quote: "Caught a restock I would have missed.", status: "pending" });
});

test("a rejected review leaves the homepage, and the account stays", async () => {
  const { t, as, submit, publicQuotes } = await setup();
  const id = await submit();
  await t.mutation(internal.reviews.approve, { id });
  await t.mutation(internal.reviews.reject, { id });
  expect(await publicQuotes()).toEqual([]);
  expect(await as.query(api.reviews.mine, {})).toMatchObject({ status: "rejected" });
  expect(await t.run((ctx) => ctx.db.query("monitors").collect())).toHaveLength(2);
});

// Every review before this change was on the homepage. No status means one of those.
test("a review stored before approval existed stays on the homepage", async () => {
  const { t, publicQuotes } = await setup();
  await t.run((ctx) => ctx.db.insert("reviews", { userId: "user_old", displayName: "Old", quote: "Legacy.", createdAt: 1 }));
  expect(await publicQuotes()).toEqual(["Legacy."]);
});

// Twelve slots, newest first. Pending reviews must not crowd out shown ones.
test("pending reviews do not push shown ones off the homepage", async () => {
  const { t, publicQuotes } = await setup();
  await t.run(async (ctx) => {
    await ctx.db.insert("reviews", { userId: "user_old", displayName: "Old", quote: "Legacy.", createdAt: 1 });
    for (let i = 0; i < 12; i++) {
      await ctx.db.insert("reviews", { userId: `user_${i}`, displayName: "New", quote: `Pending ${i}`, createdAt: 2 + i, status: "pending" });
    }
  });
  expect(await publicQuotes()).toEqual(["Legacy."]);
});

test("a submitted review is sent to the operator with its text and how to approve it", async () => {
  const { t, submit } = await setup();
  const id = await submit();
  const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  const texts = jobs.filter((j) => j.name === "admin:notify").map((j) => (j.args as [{ text: string }])[0].text);
  expect(texts).toHaveLength(1);
  expect(texts[0]).toContain("Caught a restock I would have missed.");
  expect(texts[0]).toContain(`npx convex run --prod reviews:approve '{"id":"${id}"}'`);
});
