/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import schema from "./schema";
import { api, components, internal } from "./_generated/api";
import betterAuthSchema from "./betterAuth/schema";
import crons from "./crons";
import { FIRST_CHECK_DELAY_MS, intervalToMs, MAX_NEVER_SUCCEEDED_RETRIES, MAX_PROXY_BLOCKS, MAX_RETRIES } from "./shared";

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
// gets 5 minutes.
test("a Sprint pass checks every 15 minutes at fastest", async () => {
  const { clampInterval } = await import("./monitors");
  expect(clampInterval("15m", "sprint")).toBe("15m");
  expect(clampInterval("5m", "sprint")).toBe("15m");
});

// An hourly free monitor is 24 checks a day that nobody pays for. Free was
// moved off hourly checks to cut hosting cost, and the paid plans kept theirs.
test("the free plan checks every 6 hours at fastest, on create and on edit", async () => {
  const { clampInterval } = await import("./monitors");
  expect(clampInterval("1h", "free")).toBe("6h");
  expect(clampInterval("15m", "free")).toBe("6h");
  expect(clampInterval("6h", "free")).toBe("6h");
  expect(clampInterval("24h", "free")).toBe("24h");
  for (const paid of ["sprint", "pro", "max"] as const) expect(clampInterval("1h", paid)).toBe("1h");

  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const id = await owner.mutation(api.monitors.create, { ...MONITOR, checkInterval: "1h" });
  expect((await t.run((ctx) => ctx.db.get(id)))?.checkInterval).toBe("6h");
  await owner.mutation(api.monitors.update, { id, checkInterval: "24h" });
  await owner.mutation(api.monitors.update, { id, checkInterval: "1h" });
  expect((await t.run((ctx) => ctx.db.get(id)))?.checkInterval).toBe("6h");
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
  const freshReads = [{ key: "example.com/p/1", price: 1449 }];
  await t.run((ctx) => ctx.db.patch(id, { pageEntries: 40, wrongPageSince: Date.now(), proxyRescuedOnce: true, freshReads }));
  await owner.mutation(api.monitors.update, { id, url: "https://other.example/page" });
  const monitor = await t.run((ctx) => ctx.db.get(id));
  expect(monitor?.pageEntries).toBeUndefined();
  expect(monitor?.wrongPageSince).toBeUndefined();
  expect(monitor?.proxyRescuedOnce).toBeUndefined();
  expect(monitor?.freshReads).toEqual([]);
});

// Kept, an older check's price would cover the one the scan just read.
test("a scan replaces what earlier checks read", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const id = await owner.mutation(api.monitors.create, MONITOR);
  await t.run((ctx) => ctx.db.patch(id, { status: "scanning", freshReads: [{ key: "example.com/p/1", price: 1449 }] }));
  await owner.mutation(api.monitors.saveScanResult, { id, schema: { items: [] }, matchCount: 0 });
  expect((await t.run((ctx) => ctx.db.get(id)))?.freshReads).toEqual([]);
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

// A laptop that wakes with the tab still open reports the scan it lost as
// failed. By then the scheduler has the monitor, and that report would put a
// working monitor in the error lane for six hours.
test("a late error from an abandoned scan leaves the released monitor alone", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const id = await owner.mutation(api.monitors.create, MONITOR);
  await t.run((ctx) => ctx.db.patch(id, { scanStartedAt: Date.now() - 16 * 60_000 }));
  await t.mutation(internal.scheduler.releaseStuckScans, {});

  expect(await owner.mutation(api.monitors.saveScanError, { id, error: "Failed to fetch" })).toBe("active");
  const monitor = await t.run((ctx) => ctx.db.get(id));
  expect(monitor).toMatchObject({ status: "active", retryCount: 0 });
  expect(monitor?.lastError).toBeUndefined();
});

// A parked monitor has spent its retry budget. Released with it, the first
// failed check parks it again and sends a second "checks stopped" email.
test("a stuck Retry on a parked monitor comes back with a fresh retry budget", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const parked = await owner.mutation(api.monitors.create, { ...MONITOR, name: "Parked" });
  const failing = await owner.mutation(api.monitors.create, { ...MONITOR, name: "Failing" });
  await t.run(async (ctx) => {
    const stuck = { scanStartedAt: Date.now() - 16 * 60_000, retryCount: MAX_NEVER_SUCCEEDED_RETRIES, proxyBlockCount: MAX_PROXY_BLOCKS };
    await ctx.db.patch(parked, { ...stuck, nextCheckAt: undefined });
    // Still on the recovery lane when Retry was pressed: its count stands.
    await ctx.db.patch(failing, stuck);
  });

  await t.mutation(internal.scheduler.releaseStuckScans, {});

  expect(await t.run((ctx) => ctx.db.get(parked))).toMatchObject({ status: "active", retryCount: 0, proxyBlockCount: 0 });
  expect((await t.run((ctx) => ctx.db.get(failing)))?.retryCount).toBe(MAX_NEVER_SUCCEEDED_RETRIES);
  const failed = { monitorId: parked, hasNewMatches: false, matchCount: 0, totalItems: 0, matches: [], error: "Something broke" };
  expect(await t.mutation(internal.scheduler.recordCheckResult, failed)).toMatchObject({ parked: false });
});

// Every release is due at once and sorts ahead of each check that falls due
// later. The scheduler runs 10 checks a minute, so a backlog released in one
// go would hold up everyone's checks, and email its owners in one burst.
test("a backlog of stuck scans is released 20 a run, oldest first", async () => {
  const t = setup();
  const ids = await t.run(async (ctx) => {
    const made = [];
    for (let i = 0; i < 21; i++) {
      made.push(
        await ctx.db.insert("monitors", {
          ...MONITOR, userId: "user_1", status: "scanning", scanStartedAt: 0, matchCount: 0, createdAt: 0, updatedAt: 0,
        })
      );
    }
    return made;
  });
  const statuses = () => t.run((ctx) => Promise.all(ids.map(async (id) => (await ctx.db.get(id))?.status)));

  await t.mutation(internal.scheduler.releaseStuckScans, {});
  expect(await statuses()).toEqual([...Array(20).fill("active"), "scanning"]);

  await t.mutation(internal.scheduler.releaseStuckScans, {});
  expect(await statuses()).toEqual(Array(21).fill("active"));
});

test("stuck scans are released every 5 minutes", () => {
  expect(crons.crons["release-stuck-scans"]?.schedule).toMatchObject({ type: "interval", minutes: 5 });
});

test("a rescan dates its own scan", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const id = await owner.mutation(api.monitors.create, MONITOR);
  await t.run((ctx) => ctx.db.patch(id, { status: "paused", scanStartedAt: 0 }));
  await owner.mutation(api.monitors.startRescan, { id });
  expect((await t.run((ctx) => ctx.db.get(id)))?.scanStartedAt).toBeGreaterThan(Date.now() - 60_000);
});

// Only startRescan starts a scan, and it counts it.
test("an edit cannot start a scan", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const id = await owner.mutation(api.monitors.create, MONITOR);
  await t.run((ctx) => ctx.db.patch(id, { status: "active" }));
  // @ts-expect-error the client's type refuses it too
  await expect(owner.mutation(api.monitors.update, { id, status: "scanning" })).rejects.toThrow(/Validator/);
  expect((await t.run((ctx) => ctx.db.get(id)))?.status).toBe("active");
});

// The plan sets how often a page is checked, paused in between or not.
test("a resume keeps the next check's time, and one that has passed is due now", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const id = await owner.mutation(api.monitors.create, MONITOR);
  const resumeWith = async (nextCheckAt: number | undefined) => {
    await t.run((ctx) => ctx.db.patch(id, { status: "paused", nextCheckAt }));
    await owner.mutation(api.monitors.update, { id, status: "active" });
    return (await t.run((ctx) => ctx.db.get(id)))?.nextCheckAt;
  };
  const now = Date.now();
  const pace = intervalToMs(MONITOR.checkInterval);
  expect(await resumeWith(now + pace / 2)).toBe(now + pace / 2);
  // Booked at a slower pace than the monitor has now, after an upgrade.
  const slower = await resumeWith(now + 10 * pace);
  expect(slower).toBeGreaterThanOrEqual(now + pace);
  expect(slower).toBeLessThan(now + pace + 60_000);
  for (const past of [now - 3_600_000, undefined]) {
    const due = await resumeWith(past);
    expect(due).toBeGreaterThanOrEqual(now);
    expect(due).toBeLessThan(now + 60_000);
  }
});

test("a check that lands after a pause still books the next one", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const id = await owner.mutation(api.monitors.create, MONITOR);
  const parked = await owner.mutation(api.monitors.create, { ...MONITOR, name: "Parked" });
  await t.run(async (ctx) => {
    await ctx.db.patch(id, { status: "active", nextCheckAt: 0 });
    await ctx.db.patch(parked, { status: "paused", nextCheckAt: undefined });
  });
  await owner.mutation(api.monitors.update, { id, status: "paused" });
  for (const monitorId of [id, parked]) {
    await t.mutation(internal.scheduler.recordCheckResult, { monitorId, hasNewMatches: false, matchCount: 0, totalItems: 0, matches: [] });
  }
  const paused = await t.run((ctx) => ctx.db.get(id));
  expect(paused?.status).toBe("paused");
  expect(paused?.nextCheckAt).toBeGreaterThan(Date.now() + intervalToMs(MONITOR.checkInterval) - 60_000);
  expect((await t.run((ctx) => ctx.db.get(parked)))?.nextCheckAt).toBeUndefined();
});

// The monitor count is the main thing each plan sells, and the top of what a
// user can cost us in checks. Paused monitors count.
test.each([
  ["free", 3],
  ["sprint", 10],
  ["pro", 25],
  ["max", 9999],
] as const)("the %s plan holds %i monitors and refuses the next", async (tier, cap) => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const first = await owner.mutation(api.monitors.create, MONITOR);
  // Seeded straight in, under the 5-hour creation limit, to one short of the cap.
  await t.run(async (ctx) => {
    const { _id, _creationTime, ...monitor } = (await ctx.db.get(first))!;
    void _id;
    void _creationTime;
    await ctx.db.insert("userTiers", { userId: monitor.userId, tier, updatedAt: Date.now() });
    for (let i = 2; i < cap; i++) await ctx.db.insert("monitors", { ...monitor, status: "paused" });
  });

  await owner.mutation(api.monitors.create, MONITOR);
  await expect(owner.mutation(api.monitors.create, MONITOR)).rejects.toThrow(
    `Your ${tier} plan allows ${cap} monitors. Upgrade for more.`,
  );
  expect(await t.run((ctx) => ctx.db.query("monitors").collect())).toHaveLength(cap);
});

// Monitor ids reach the browser, so the id alone must never be enough to
// change, silence or delete someone else's monitor.
test("only its owner can edit, mute, blacklist or delete a monitor", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const stranger = await seedUser(t, "b@example.com");
  const id = await owner.mutation(api.monitors.create, MONITOR);
  const before = await t.run((ctx) => ctx.db.get(id));

  for (const [caller, refusal] of [[stranger, /Monitor not found/], [t, /Not authenticated/]] as const) {
    await expect(caller.mutation(api.monitors.update, { id, name: "Taken", status: "paused" })).rejects.toThrow(refusal);
    await expect(caller.mutation(api.monitors.toggleMute, { id })).rejects.toThrow(refusal);
    await expect(caller.mutation(api.monitors.updateBlacklist, { id, blacklistedItems: ["Milford"] })).rejects.toThrow(refusal);
    await expect(caller.mutation(api.monitors.remove, { id })).rejects.toThrow(refusal);
  }

  expect(await t.run((ctx) => ctx.db.get(id))).toEqual(before);
});

async function scansUsedBy(t: ReturnType<typeof setup>) {
  const rows = await t.run((ctx) => ctx.db.query("userTiers").collect());
  return rows.reduce((sum, row) => sum + (row.dailyScans ?? 0), 0);
}

// The scan is spent and the monitor marked scanning in one step, on the
// server. Marked first by the browser, a refused rescan would leave the
// monitor "scanning" with nothing running until the stuck-scan release.
test("a manual rescan spends one scan and marks the monitor scanning", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const id = await owner.mutation(api.monitors.create, MONITOR);
  await t.run((ctx) => ctx.db.patch(id, { status: "active" }));

  expect(await owner.mutation(api.monitors.startRescan, { id })).toMatchObject({ success: true, remaining: 9, limit: 10 });

  expect((await t.run((ctx) => ctx.db.get(id)))?.status).toBe("scanning");
  expect(await scansUsedBy(t)).toBe(1);
});

test("a rescan refused for the day's budget leaves the monitor as it was", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const id = await owner.mutation(api.monitors.create, MONITOR);
  await t.run(async (ctx) => {
    const monitor = (await ctx.db.get(id))!;
    await ctx.db.patch(id, { status: "error", lastError: "Timed out" });
    await ctx.db.insert("userTiers", {
      userId: monitor.userId, tier: "free", dailyScans: 10, dailyScansDate: new Date().toISOString().slice(0, 10), updatedAt: Date.now(),
    });
  });
  const before = await t.run((ctx) => ctx.db.get(id));

  expect(await owner.mutation(api.monitors.startRescan, { id })).toMatchObject({ success: false, remaining: 0, limit: 10 });

  expect(await t.run((ctx) => ctx.db.get(id))).toEqual(before);
});

test("a rescan of someone else's monitor is refused and spends nothing", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const stranger = await seedUser(t, "b@example.com");
  const id = await owner.mutation(api.monitors.create, MONITOR);
  const before = await t.run((ctx) => ctx.db.get(id));

  await expect(stranger.mutation(api.monitors.startRescan, { id })).rejects.toThrow(/Monitor not found/);

  expect(await t.run((ctx) => ctx.db.get(id))).toEqual(before);
  expect(await scansUsedBy(t)).toBe(0);
});

test("price history is the owner's own, oldest first, in the currency read last", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const stranger = await seedUser(t, "b@example.com");
  const id = await owner.mutation(api.monitors.create, MONITOR);
  await t.run(async (ctx) => {
    for (const [price, currency, readAt] of [[99900, "USD", 1], [167900, "GBP", 2], [144900, "GBP", 3]] as const) {
      await ctx.db.insert("priceReads", { monitorId: id, price, currency, readAt });
    }
  });
  // A dollar reading on a pound chart would draw a fall that never happened.
  expect(await owner.query(api.monitors.priceHistory, { monitorId: id })).toEqual({
    currency: "GBP",
    changes: [{ price: 167900, readAt: 2 }, { price: 144900, readAt: 3 }],
  });
  expect(await stranger.query(api.monitors.priceHistory, { monitorId: id })).toBeNull();
});

const CARD = { title: "RTX 5080", url: MONITOR.url, price: 1679, currency: "GBP" };
const firstScan = async (prompt: string, items: object[] = [CARD], fields: object = {}) => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const id = await owner.mutation(api.monitors.create, { ...MONITOR, prompt });
  await t.run((ctx) => ctx.db.patch(id, fields));
  const scan = async (found: object[]) => {
    await t.run((ctx) => ctx.db.patch(id, { status: "scanning" }));
    await owner.mutation(api.monitors.saveScanResult, { id, schema: { items: found }, matchCount: 0 });
  };
  await scan(items);
  const monitor = async () => (await t.run((ctx) => ctx.db.get(id)))!;
  return { owner, id, monitor, scan };
};
const under = (amount: number) => ({ priceBelow: { amount, currency: "GBP" } });

// Someone who pastes a product link and types "tell me when the price drops"
// got a monitor with every price alert off, so no drop ever reached them.
test("the first scan of a product page turns on the alerts the prompt asks for, and reads the price soon", async () => {
  const { monitor } = await firstScan("tell me when the price drops");
  const { alertOn, nextCheckAt, lastCheckedAt } = await monitor();
  expect(alertOn).toEqual({ priceDrop: true });
  expect(nextCheckAt! - lastCheckedAt!).toBe(FIRST_CHECK_DELAY_MS);
});

// Until a check has listed what is on the page, an entry that appears cannot be
// told from one that was there, and is missed. On a daily monitor that was a day.
test("a new listing monitor is checked soon after its scan, and a re-scanned one on its usual interval", async () => {
  const listing = [{ ...CARD, url: "https://example.com/1" }, { ...CARD, url: "https://example.com/2" }];
  const { id, owner, monitor, scan } = await firstScan("a 5080", listing);
  const wait = async () => { const m = await monitor(); return m.nextCheckAt! - m.lastCheckedAt!; };
  expect(await wait()).toBe(FIRST_CHECK_DELAY_MS);
  await owner.run((ctx) => ctx.db.patch(id, { candidateKeys: ["example.com/1"] }));
  await scan(listing);
  expect(await wait()).toBe(intervalToMs((await monitor()).checkInterval));
  expect((await monitor()).candidateKeys).toEqual(["example.com/1"]);
});

test("a listing page gets no product alerts, which would never run there", async () => {
  const { monitor } = await firstScan("tell me when the price drops", [
    { ...CARD, url: "https://example.com/1" },
    { ...CARD, url: "https://example.com/2" },
  ]);
  expect((await monitor()).alertOn).toBeUndefined();
});

// A first read can miss the product. The alerts must not stay off for good.
test("a later read turns the alerts on when the first could not find the product", async () => {
  const { owner, id, monitor, scan } = await firstScan("tell me when the price drops", []);
  expect((await monitor()).alertOn).toBeUndefined();
  await scan([CARD]);
  expect((await monitor()).alertOn).toEqual({ priceDrop: true });

  await owner.mutation(api.monitors.update, { id, alertOn: {} });
  await scan([CARD]);
  expect((await monitor()).alertOn).toEqual({});
});

// No one chose alerts on a monitor made before this, so none may start by themselves.
test("a monitor from before keeps its alerts off after a scan or a new prompt", async () => {
  const { owner, id, monitor, scan } = await firstScan("tell me when the price drops", [CARD], { alertsFollowPrompt: undefined });
  await scan([CARD]);
  await owner.mutation(api.monitors.update, { id, prompt: "RTX 5080 under £1,500" });
  expect((await monitor()).alertOn).toBeUndefined();
});

// The old target would alert at a price they no longer want.
test("editing the prompt moves the target it set, but not one the owner set", async () => {
  const { owner, id, monitor } = await firstScan("RTX 5080 under £1,500");
  const edit = async (fields: object) => {
    await owner.mutation(api.monitors.update, { id, ...fields });
    return (await monitor()).alertOn;
  };
  expect((await monitor()).alertOn).toEqual(under(150000));
  expect(await edit({ prompt: "RTX 5080 under £1,200" })).toEqual(under(120000));
  expect(await edit({ prompt: "any RTX 5080" })).toBeUndefined();
  expect(await edit({ prompt: "RTX 5080 under £1,200" })).toEqual(under(120000));
  expect(await edit({ alertOn: under(140000) })).toEqual(under(140000));
  expect(await edit({ prompt: "RTX 5080 under £1,100" })).toEqual(under(140000));
});

test("a new page waits for its own read before the prompt sets a target", async () => {
  const { owner, id, monitor } = await firstScan("under $1,500", [{ ...CARD, currency: "USD" }]);
  await owner.mutation(api.monitors.update, { id, url: "https://example.com/other" });
  expect((await monitor()).alertOn).toBeUndefined();
});

// The name and prompt say which walk to read. Renamed "Summer hike", a monitor
// would fetch the empty form for good, and look as if it were working.
test("a Great Walk monitor is read again when its name or prompt changes, and no other is", async () => {
  const t = setup();
  const owner = await seedUser(t, "a@example.com");
  const id = await owner.mutation(api.monitors.create, MONITOR);
  const read = { ...MONITOR, status: "active" as const, lastAiExtractAt: 5, candidateKeys: ["old"] };
  const after = async (url: string, fields: { name?: string; prompt?: string }) => {
    await t.run((ctx) => ctx.db.patch(id, { ...read, url }));
    await owner.mutation(api.monitors.update, { id, ...fields });
    return t.run((ctx) => ctx.db.get(id));
  };
  const form = "https://bookings.doc.govt.nz/Web/Default.aspx#!greatwalk-result";
  for (const fields of [{ name: "Summer hike" }, { prompt: "moturau hut" }]) {
    const changed = await after(form, fields);
    expect(changed).toMatchObject({ lastAiExtractAt: 0 });
    expect(changed?.candidateKeys).toBeUndefined();
  }
  const kept = { lastAiExtractAt: 5, candidateKeys: ["old"] };
  expect(await after(form, { name: MONITOR.name })).toMatchObject(kept);
  expect(await after(MONITOR.url, { name: "Summer hike" })).toMatchObject(kept);
});
