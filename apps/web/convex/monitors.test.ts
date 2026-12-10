/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import schema from "./schema";
import { api, components, internal } from "./_generated/api";
import betterAuthSchema from "./betterAuth/schema";
import crons from "./crons";
import { MAX_RETRIES } from "./shared";

const modules = import.meta.glob("./**/*.*s");
const betterAuthModules = import.meta.glob("./betterAuth/**/*.*s");

function setup() {
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  return t;
}

async function seedUser(t: ReturnType<typeof setup>, email: string) {
  const user = (await t.mutation(components.betterAuth.adapter.create, {
    input: { model: "user", data: { name: "A Person", email, emailVerified: true, createdAt: Date.now(), updatedAt: Date.now() } },
  })) as { _id: string };
  return t.withIdentity({ subject: user._id, email });
}

const MONITOR = { url: "https://example.com/huts", prompt: "any Feb start date", name: "Milford", checkInterval: "24h" as const };

// Each claim is a paid Scrapfly call, and the route fetches whatever URL comes
// back, so a claim that can repeat or reach another user's monitor is a way to
// spend our credit on any page.
test("a first-scan proxy claim is once only, for the owner, on the monitor's own URL", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const stranger = await seedUser(t, "b@example.com");
  const id = await owner.mutation(api.monitors.create, MONITOR);

  await expect(stranger.mutation(api.monitors.claimFirstScanProxy, { id })).rejects.toThrow();
  expect(await owner.mutation(api.monitors.claimFirstScanProxy, { id })).toBe(MONITOR.url);
  expect(await owner.mutation(api.monitors.claimFirstScanProxy, { id })).toBeNull();

  const calls = await t.run((ctx) =>
    ctx.db.query("counters").withIndex("by_name", (q) => q.eq("name", `fallback:calls:${new Date().toISOString().slice(0, 7)}`)).unique()
  );
  expect(calls?.value).toBe(1);
});

// proxyPreferred is evidence other users' first scans spend credit on, so a
// first scan must never set it, however it got in. Only the scheduler's own
// proxy success does.
test("a first scan never makes the site proxy-preferred, even after a proxy claim", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const id = await owner.mutation(api.monitors.create, MONITOR);
  await owner.mutation(api.monitors.claimFirstScanProxy, { id });
  await owner.mutation(api.monitors.saveScanResult, { id, schema: { items: [] }, matchCount: 0 });
  expect((await t.run((ctx) => ctx.db.get(id)))?.proxyPreferred).toBeUndefined();
});

// Skipping the direct scan spends credit before anything has failed, so it has
// to rest on evidence: a live monitor on the same site that needs the proxy.
test("a first scan goes straight to the proxy only on a site a live monitor already needs it for", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const first = await owner.mutation(api.monitors.create, MONITOR);
  const second = await owner.mutation(api.monitors.create, { ...MONITOR, url: "https://www.example.com/other" });
  expect(await owner.mutation(api.monitors.claimFirstScanProxy, { id: second, knownHost: true })).toBeNull();

  await t.run((ctx) => ctx.db.patch(first, { status: "active", proxyPreferred: true }));
  expect(await owner.mutation(api.monitors.claimFirstScanProxy, { id: second, knownHost: true })).toBe(
    "https://www.example.com/other"
  );

  // Paused, or parked (never re-probed, so its flag never clears): no evidence.
  await t.run((ctx) => ctx.db.patch(first, { status: "paused" }));
  const third = await owner.mutation(api.monitors.create, { ...MONITOR, url: "https://example.com/third" });
  expect(await owner.mutation(api.monitors.claimFirstScanProxy, { id: third, knownHost: true })).toBeNull();
  await t.run((ctx) => ctx.db.patch(first, { status: "error", nextCheckAt: undefined }));
  expect(await owner.mutation(api.monitors.claimFirstScanProxy, { id: third, knownHost: true })).toBeNull();
});

test("no proxy claim once the first scan has finished", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const id = await owner.mutation(api.monitors.create, MONITOR);
  await owner.mutation(api.monitors.saveScanResult, { id, schema: { items: [] }, matchCount: 0 });

  expect(await owner.mutation(api.monitors.claimFirstScanProxy, { id })).toBeNull();
});

// The Sprint pass is sold on speed: 15-minute checks for 30 days. Max alone
// gets 5 minutes, and Free stays hourly.
test("a Sprint pass checks every 15 minutes at fastest", async () => {
  const { clampInterval } = await import("./monitors");
  expect(clampInterval("15m", "sprint")).toBe("15m");
  expect(clampInterval("5m", "sprint")).toBe("15m");
  expect(clampInterval("15m", "free")).toBe("1h");
});

// A new URL is a new page. The old page's prices would set its 90-day range.
test("changing a monitor's URL forgets the old page's price history", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const id = await owner.mutation(api.monitors.create, MONITOR);
  await t.run((ctx) => ctx.db.insert("priceReads", { monitorId: id, price: 27999, currency: "GBP", readAt: Date.now() }));
  await owner.mutation(api.monitors.update, { id, name: "Renamed" });
  expect(await t.run((ctx) => ctx.db.query("priceReads").collect())).toHaveLength(1);
  await owner.mutation(api.monitors.update, { id, url: "https://example.com/other" });
  expect(await t.run((ctx) => ctx.db.query("priceReads").collect())).toEqual([]);
});

// Learned on the old page: how many entries it held, and that the proxy once
// had to rescue it. Kept, the first would call the new page a wrong page and
// the second would put the new site on the proxy after a single slow load.
test("changing a monitor's URL forgets what was learned about the old page", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const id = await owner.mutation(api.monitors.create, MONITOR);
  await t.run((ctx) => ctx.db.patch(id, { pageEntries: 40, wrongPageSince: Date.now(), proxyRescuedOnce: true }));
  await owner.mutation(api.monitors.update, { id, url: "https://other.example/page" });
  const monitor = await t.run((ctx) => ctx.db.get(id));
  expect(monitor?.pageEntries).toBeUndefined();
  expect(monitor?.wrongPageSince).toBeUndefined();
  expect(monitor?.proxyRescuedOnce).toBeUndefined();
});

// Pausing mid-scan used to drop the scan: saving it needs "scanning".
test("pausing during the first scan waits for the scan to finish, then pauses", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const id = await owner.mutation(api.monitors.create, MONITOR);
  await owner.mutation(api.monitors.update, { id, status: "paused" });
  expect(await t.run((ctx) => ctx.db.get(id))).toMatchObject({ status: "scanning", pauseAfterScan: true });

  await owner.mutation(api.monitors.saveScanResult, { id, schema: { items: [] }, matchCount: 0 });
  const monitor = await t.run((ctx) => ctx.db.get(id));
  expect(monitor).toMatchObject({ status: "paused", checkCount: 1 });
  expect(monitor?.pauseAfterScan).toBeUndefined();
});

// Resuming must pick up where a failed first scan would have: a blocked
// site retries through the proxy, a dead one goes to the slow lane.
test("a first scan that fails after a pause request still pauses, keeping its retry state", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  for (const [error, retryCount] of [["Site is blocking automated access: HTTP 403.", 1], ["Something broke", MAX_RETRIES]] as const) {
    const id = await owner.mutation(api.monitors.create, { ...MONITOR, name: error });
    await owner.mutation(api.monitors.update, { id, status: "paused" });
    expect(await owner.mutation(api.monitors.saveScanError, { id, error })).toBe("paused");
    const monitor = await t.run((ctx) => ctx.db.get(id));
    expect(monitor).toMatchObject({ status: "paused", lastError: error, retryCount });
    expect(monitor?.pauseAfterScan).toBeUndefined();

    await owner.mutation(api.monitors.update, { id, status: "active" });
    expect((await t.run((ctx) => ctx.db.get(id)))?.retryCount).toBe(retryCount);
  }
});

test("resuming before the first scan ends cancels the pause and keeps the scan", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const id = await owner.mutation(api.monitors.create, MONITOR);
  await owner.mutation(api.monitors.update, { id, status: "paused" });
  await owner.mutation(api.monitors.update, { id, status: "active" });
  const waiting = await t.run((ctx) => ctx.db.get(id));
  expect(waiting?.status).toBe("scanning");
  expect(waiting?.pauseAfterScan).toBeUndefined();

  await owner.mutation(api.monitors.saveScanResult, { id, schema: { items: [] }, matchCount: 0 });
  expect((await t.run((ctx) => ctx.db.get(id)))?.status).toBe("active");
});

// Prod has monitors stuck in "scanning" for weeks. Their scan will never
// finish, so waiting for it would leave them unpausable. A real first scan
// takes about 6 minutes at most.
test("a scan running for over 15 minutes is stuck, so pausing it is immediate", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const id = await owner.mutation(api.monitors.create, MONITOR);
  await t.run((ctx) => ctx.db.patch(id, { scanStartedAt: Date.now() - 14 * 60_000 }));
  await owner.mutation(api.monitors.update, { id, status: "paused" });
  expect((await t.run((ctx) => ctx.db.get(id)))?.status).toBe("scanning");

  await t.run((ctx) => ctx.db.patch(id, { scanStartedAt: Date.now() - 16 * 60_000, pauseAfterScan: undefined }));
  await owner.mutation(api.monitors.update, { id, status: "paused" });
  expect((await t.run((ctx) => ctx.db.get(id)))?.status).toBe("paused");
});

// Muting, renaming or filing a stuck monitor moves updatedAt. None of that
// restarts its scan, so none of it may make the scan look fresh.
test("an edit during a stuck scan does not make it look fresh", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const id = await owner.mutation(api.monitors.create, MONITOR);
  await t.run((ctx) => ctx.db.patch(id, { scanStartedAt: Date.now() - 16 * 60_000 }));
  await owner.mutation(api.monitors.toggleMute, { id });
  await owner.mutation(api.monitors.update, { id, status: "paused" });
  expect((await t.run((ctx) => ctx.db.get(id)))?.status).toBe("paused");
});

// The user pressed Pause, then the tab closed and the scan never saved.
// A second Pause must land, not wait on a scan that is gone.
test("a pause waiting on a scan that died lands on the next pause", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const id = await owner.mutation(api.monitors.create, MONITOR);
  await owner.mutation(api.monitors.update, { id, status: "paused" });
  await t.run((ctx) => ctx.db.patch(id, { scanStartedAt: Date.now() - 16 * 60_000 }));
  await owner.mutation(api.monitors.update, { id, status: "paused" });
  expect((await t.run((ctx) => ctx.db.get(id)))?.status).toBe("paused");
});

// Retry runs the scan in the browser. Closing the laptop mid-scan used to
// leave the monitor in "scanning" for good: never checked, no alerts, and
// "First scan running" on its page. A scan still inside the bound may be live
// in a tab, so the scheduler must not run it a second time.
test("a scan stuck for over 15 minutes goes back to the scheduler, and one inside that is left alone", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const running = await owner.mutation(api.monitors.create, { ...MONITOR, name: "Running" });
  const stuck = await owner.mutation(api.monitors.create, { ...MONITOR, name: "Stuck" });
  const pausing = await owner.mutation(api.monitors.create, { ...MONITOR, name: "Pausing" });
  await owner.mutation(api.monitors.update, { id: pausing, status: "paused" });
  const anonymous = await t.run((ctx) =>
    ctx.db.insert("monitors", {
      ...MONITOR, userId: "anon_1", isAnonymous: true, status: "scanning", matchCount: 0, createdAt: 0, updatedAt: 0,
    })
  );
  await t.run(async (ctx) => {
    await ctx.db.patch(running, { scanStartedAt: Date.now() - 14 * 60_000 });
    // A Retry on a parked monitor: it has no due time to fall back on.
    await ctx.db.patch(stuck, { scanStartedAt: Date.now() - 16 * 60_000, nextCheckAt: undefined });
    await ctx.db.patch(pausing, { scanStartedAt: Date.now() - 16 * 60_000 });
  });

  await t.mutation(internal.scheduler.releaseStuckScans, {});

  const due = await t.query(internal.scheduler.getMonitorsDue, {});
  expect(due.map((m) => m._id)).toEqual([stuck]);
  expect(due[0]).toMatchObject({ status: "active" });
  const [stillRunning, paused, anon] = await t.run((ctx) => Promise.all([running, pausing, anonymous].map((id) => ctx.db.get(id))));
  expect(stillRunning?.status).toBe("scanning");
  expect(paused?.status).toBe("paused");
  expect(paused?.pauseAfterScan).toBeUndefined();
  expect(anon?.status).toBe("scanning");
});

test("stuck scans are released every 5 minutes", () => {
  expect(crons.crons["release-stuck-scans"]?.schedule).toMatchObject({ type: "interval", minutes: 5 });
});

test("a rescan dates its own scan", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const id = await owner.mutation(api.monitors.create, MONITOR);
  await t.run((ctx) => ctx.db.patch(id, { status: "paused", scanStartedAt: 0 }));
  await owner.mutation(api.monitors.update, { id, status: "scanning" });
  expect((await t.run((ctx) => ctx.db.get(id)))?.scanStartedAt).toBeGreaterThan(Date.now() - 60_000);
});
