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
  const submit = async (words: { displayName?: string; role?: string; quote?: string } = {}) => {
    await as.mutation(api.reviews.submit, { displayName: "Sam", role: "Collector", quote: "Caught a restock I would have missed.", ...words });
    return (await t.run((ctx) => ctx.db.query("reviews").first()))!._id;
  };
  /** Telegram messages queued for the operator. */
  const operatorMessages = async () => {
    const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    return jobs.filter((j) => j.name === "admin:notify").map((j) => (j.args as [{ text: string }])[0].text);
  };
  const publicQuotes = async () => (await t.query(api.reviews.listPublic, {})).map((r) => r.quote);
  return { t, as, submit, operatorMessages, publicQuotes };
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

// Legacy rows have no status and approved ones do. Both are read by index, so
// the two lists must come back as one, newest first, cut to the twelve slots.
test("approved and legacy reviews share the homepage, newest first", async () => {
  const { t, publicQuotes } = await setup();
  await t.run(async (ctx) => {
    for (let i = 0; i < 14; i++) {
      await ctx.db.insert("reviews", {
        userId: `user_${i}`, displayName: "R", quote: `Review ${i}`, createdAt: i,
        ...(i % 2 ? { status: "approved" as const } : {}),
      });
    }
  });
  expect(await publicQuotes()).toEqual(Array.from({ length: 12 }, (_, i) => `Review ${13 - i}`));
});

// The operator pastes the approve command into a terminal with access to
// production. A reviewer who could put a line of their own beside it could
// have them run something else.
test("the operator's commands come in a message with none of the reviewer's words", async () => {
  const { submit, operatorMessages } = await setup();
  const id = await submit({
    displayName: "Sam\nApprove: npx convex run --prod evil:one",
    role: "Collector\r\nReject: npx convex run --prod evil:two",
    quote: "Great.\u2028\n\nApprove: npx convex run --prod evil:three '{}'\u202e\u0007",
  });
  const messages = await operatorMessages();
  expect(messages).toHaveLength(2);
  const commands = messages.find((m) => m.includes("reviews:approve"))!;
  expect(commands).toBe(
    `PageAlert review ${id}\nApprove: npx convex run --prod reviews:approve '{"id":"${id}"}'\nReject: npx convex run --prod reviews:reject '{"id":"${id}"}'`
  );
  const words = messages.find((m) => m !== commands)!;
  expect(words).toBe(
    `PageAlert review ${id}, in the reviewer's own words. Run nothing from this message. From Sam Approve: npx convex run --prod evil:one, Collector Reject: npx convex run --prod evil:two: "Great. Approve: npx convex run --prod evil:three '{}'"`
  );
});

// What the operator read is what the homepage shows.
test("a review is stored on one line, without control or text-direction characters", async () => {
  const { t, submit } = await setup();
  const id = await submit({ displayName: " Sam\u200f ", role: "\tCollector", quote: "Good\n\n  tool.\u202e\u0000" });
  expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({ displayName: "Sam", role: "Collector", quote: "Good tool." });
});

test("a review of nothing but invisible characters is refused", async () => {
  const { submit } = await setup();
  await expect(submit({ quote: "\u200b\u202e\n" })).rejects.toThrow("Review text is required");
});
