/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import schema from "./schema";
import { internal } from "./_generated/api";
import type { ActionCtx } from "./_generated/server";
import { getFunctionName } from "convex/server";
import { notifyPaused } from "./inactivity";

const modules = import.meta.glob("./**/*.*s");

// Push users are told about matches there, so a monitor that stops without a
// word on that channel just looks quiet.
test("a pause is sent as a push for each monitor", async () => {
  const t = convexTest(schema, modules);
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const ctx = {
    runQuery: (ref: typeof internal.scheduler.getNotificationSetting, args: { userId: string; channel: "telegram" }) => t.query(ref, args),
    runAction: async (ref: typeof internal.push.sendToUser, args: Record<string, unknown>) => {
      calls.push({ name: getFunctionName(ref), args });
    },
  } as unknown as ActionCtx;
  const handler = (notifyPaused as unknown as { _handler: (ctx: ActionCtx, args: unknown) => Promise<void> })._handler;
  await handler(ctx, {
    userId: "u1",
    lastSeenAt: 0,
    monitors: [
      { id: "m1", name: "RAM", url: "https://shop.test/a", token: "t1" },
      { id: "m2", name: "SSD", url: "https://shop.test/b", token: "t2" },
    ],
  });
  const pushes = calls.filter((c) => c.name === "push:sendToUser").map((c) => c.args);
  expect(pushes.map((p) => [p.userId, p.monitorId])).toEqual([["u1", "m1"], ["u1", "m2"]]);
  expect(pushes[0]!.title).toContain("RAM");
});
