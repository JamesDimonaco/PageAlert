/**
 * Operator tooling: Telegram alerts to James, scraper liveness, the
 * blocked-site fallback budget, and the super-admin dashboard backend
 * (everything below "Super-admin dashboard"; each public function there calls
 * requireAdmin, whose allow-list is the SUPER_ADMIN_EMAILS Convex env var,
 * comma-separated, case-insensitive).
 */
import { v } from "convex/values";
import type { PaginationResult } from "convex/server";
import {
  action,
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type ActionCtx,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { authComponent, SPRINT_DAYS } from "./betterAuth/auth";
import { deleteAllUserData, deleteAuthIdentity, emailUnconfirmed, SWEEP_BUDGET_BYTES, SWEEP_BUDGET_ROWS } from "./account";
import { APP_URL, HELLO_FROM_EMAIL, RESEND_TIMEOUT, textToHtmlParagraphs } from "./emails";
import { effectiveTier, TIER_RANK, type Tier } from "./tiers";
import { clampInterval, getUserTier } from "./monitors";
import type { CheckInterval } from "./schema";
import { effectiveIntervalMs } from "./shared";

const HOUR = 60 * 60 * 1000;

/** Matches the scraper-health cron in crons.ts. */
const SCRAPER_HEALTH_INTERVAL_MS = 10 * 60 * 1000;
/** Cap on the delivery sample in `overview` — see the comment at its read. */
const EMAIL_SAMPLE_SIZE = 500;
const DOWN_SINCE = "admin:scraper-down-since";
const DOWN_ALERTED = "admin:scraper-down-alerted";

/** Plain-text Telegram message to the operator chat. Silent no-op until ADMIN_TELEGRAM_CHAT_ID is set. */
export const notify = internalAction({
  args: { text: v.string() },
  handler: async (_ctx, { text }) => {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    const chatId = process.env.ADMIN_TELEGRAM_CHAT_ID;
    if (!token || !chatId) {
      console.warn("[admin] ADMIN_TELEGRAM_CHAT_ID not set, dropping alert:", text.slice(0, 120));
      return;
    }
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 4000), disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      console.error("[admin] Telegram send failed:", res.status, await res.text().catch(() => ""));
    }
  },
});

/** Rate limit for repeating alerts. True when the caller may send now. */
export async function claimSlot(ctx: MutationCtx, key: string, minIntervalMs: number): Promise<boolean> {
  const now = Date.now();
  const row = await ctx.db.query("counters").withIndex("by_name", (q) => q.eq("name", key)).unique();
  if (row && now - row.value < minIntervalMs) return false;
  if (row) await ctx.db.patch(row._id, { value: now });
  else await ctx.db.insert("counters", { name: key, value: now });
  return true;
}

/**
 * Counts uses against a limit per clock window. False, and nothing counted,
 * when they would pass it. The prefix names what is counted, and starts every
 * counters row it writes.
 */
export async function claimUse(
  ctx: MutationCtx,
  prefix: string,
  limit: number,
  windowMs: number,
  uses = 1
): Promise<boolean> {
  const name = `${prefix}${Math.floor(Date.now() / windowMs)}`;
  const row = await ctx.db.query("counters").withIndex("by_name", (q) => q.eq("name", name)).unique();
  if ((row?.value ?? 0) + uses > limit) return false;
  if (row) {
    await ctx.db.patch(row._id, { value: row.value + uses });
    return true;
  }
  await ctx.db.insert("counters", { name, value: uses });
  // Earlier windows are never read again, and their names sort before this one.
  const stale = await ctx.db.query("counters").withIndex("by_name", (q) => q.gte("name", prefix).lt("name", name)).take(10);
  for (const old of stale) await ctx.db.delete(old._id);
  return true;
}

export const claimAlertSlot = internalMutation({
  args: { key: v.string(), minIntervalMs: v.number() },
  handler: (ctx, { key, minIntervalMs }) => claimSlot(ctx, key, minIntervalMs),
});

// ---- Blocked-site fallback budget ----

/** Monthly ceiling on fallback calls. 10,000 is ~135k Scrapfly credits at the observed 13.5 per call. */
const FALLBACK_MONTHLY_CALLS = Number(process.env.FALLBACK_MONTHLY_CALLS ?? 10000);

/**
 * Hourly ceiling on *escalations* — a monitor reaching for the proxy after a
 * block. The monthly cap cannot see a burst, and a burst is the shape the real
 * incident took: on 2026-09-05 a scraper fault made 67 monitors escalate inside
 * one hour, 113 calls. Escalation peaks at 26/hour in normal operation.
 *
 * Deliberately not applied to proxyPreferred checks. Those are steady, planned
 * traffic that scales with how many monitors sit on protected sites, so
 * counting them here would make an ordinary Tuesday look like a stampede — and
 * refusing one sends the monitor to a direct attempt that is certain to fail.
 * They still count against the monthly budget, which is the one about money.
 */
const FALLBACK_HOURLY_ESCALATIONS = Number(process.env.FALLBACK_HOURLY_ESCALATIONS ?? 60);

/**
 * Counts a fallback call against the budgets. False, with one operator alert
 * per period, when a budget is spent.
 */
export const reserveFallbackCall = internalMutation({
  args: {
    /** A reach for the proxy after a block, rather than a known-protected site's routine check. */
    escalation: v.boolean(),
  },
  handler: (ctx, { escalation }) => reserveFallback(ctx, escalation),
});

/** reserveFallbackCall's body, for mutations that need a reservation in their own transaction. */
export async function reserveFallback(ctx: MutationCtx, escalation: boolean): Promise<boolean> {
  const now = new Date();
  const month = now.toISOString().slice(0, 7);
  const hour = now.toISOString().slice(0, 13);
  const get = (name: string) =>
    ctx.db.query("counters").withIndex("by_name", (q) => q.eq("name", name)).unique();

  const alertOnce = async (alertKey: string, text: string) => {
    const alerted = await get(alertKey);
    if (alerted) return;
    await ctx.db.insert("counters", { name: alertKey, value: Date.now() });
    await ctx.scheduler.runAfter(0, internal.admin.notify, { text });
  };

  const monthRow = await get(`fallback:calls:${month}`);
  const monthUsed = monthRow?.value ?? 0;
  if (monthUsed >= FALLBACK_MONTHLY_CALLS) {
    await alertOnce(
      `fallback:cap-alerted:${month}`,
      `PageAlert: fallback call budget for ${month} is spent (${FALLBACK_MONTHLY_CALLS}). Blocked sites will not be retried through Scrapfly until next month.`
    );
    return false;
  }

  let hourRow = null;
  if (escalation) {
    hourRow = await get(`fallback:escalations:${hour}`);
    const hourUsed = hourRow?.value ?? 0;
    if (hourUsed >= FALLBACK_HOURLY_ESCALATIONS) {
      await alertOnce(
        `fallback:hour-alerted:${hour}`,
        `PageAlert: ${FALLBACK_HOURLY_ESCALATIONS} proxy escalations in the hour to ${hour}:00Z — escalation paused until the next hour. Something is failing fleet-wide.`
      );
      return false;
    }
  }

  if (monthRow) await ctx.db.patch(monthRow._id, { value: monthUsed + 1 });
  else await ctx.db.insert("counters", { name: `fallback:calls:${month}`, value: 1 });

  if (escalation) {
    if (hourRow) await ctx.db.patch(hourRow._id, { value: hourRow.value + 1 });
    else {
      await ctx.db.insert("counters", { name: `fallback:escalations:${hour}`, value: 1 });
      // Only this hour's rows are still needed. Sweeping every earlier one by
      // name range, rather than just the previous hour, is what makes this
      // reliable: escalation is bursty by design, so most hours are quiet and
      // a previous-hour-only delete orphans a row every time one is skipped.
      // The keys end in an ISO hour, so lexical order is chronological order.
      for (const prefix of ["fallback:escalations:", "fallback:hour-alerted:"]) {
        const stale = await ctx.db
          .query("counters")
          .withIndex("by_name", (q) => q.gte("name", prefix).lt("name", `${prefix}${hour}`))
          .take(48);
        for (const row of stale) await ctx.db.delete(row._id);
      }
    }
  }
  return true;
}

/**
 * Hands back a reservation for a check that made no fallback call: the
 * scraper faulted before it fetched anything.
 */
export const releaseFallbackCall = internalMutation({
  args: { escalation: v.boolean() },
  handler: async (ctx, { escalation }) => {
    const now = new Date().toISOString();
    const names = [`fallback:calls:${now.slice(0, 7)}`, ...(escalation ? [`fallback:escalations:${now.slice(0, 13)}`] : [])];
    for (const name of names) {
      const row = await ctx.db.query("counters").withIndex("by_name", (q) => q.eq("name", name)).unique();
      if (row && row.value > 0) await ctx.db.patch(row._id, { value: row.value - 1 });
    }
  },
});

/**
 * True once the scraper has failed two consecutive health polls. One blip must
 * not disable proxy escalation fleet-wide, and recordScraperHealth sets
 * DOWN_SINCE on the very first failure.
 *
 * This only catches the scraper being unreachable. It has been known to answer
 * /health with a 200 while every scrape failed (a missing Playwright browser
 * after a deps bump), and that shape is caught by the hourly escalation cap
 * instead.
 */
export const isScraperDown = internalQuery({
  args: {},
  handler: (ctx) => scraperDown(ctx),
});

export async function scraperDown(ctx: QueryCtx): Promise<boolean> {
  const row = await ctx.db
    .query("counters")
    .withIndex("by_name", (q) => q.eq("name", DOWN_SINCE))
    .unique();
  return row !== null && Date.now() - row.value >= SCRAPER_HEALTH_INTERVAL_MS;
}

// ---- Scraper liveness (cron, every 10 minutes) ----

export const checkScraperHealth = internalAction({
  args: {},
  handler: async (ctx) => {
    const url = process.env.SCRAPER_URL;
    if (!url) return;
    let ok = false;
    try {
      const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(15_000) });
      ok = res.ok;
    } catch {
      ok = false;
    }
    const transition = await ctx.runMutation(internal.admin.recordScraperHealth, { ok });
    if (transition === "down") {
      await ctx.runAction(internal.admin.notify, {
        text: `PageAlert: the scraper has been unreachable for over an hour. Every check is failing.\n${url}/health`,
      });
    } else if (transition === "recovered") {
      await ctx.runAction(internal.admin.notify, { text: "PageAlert: the scraper is reachable again." });
    }
  },
});

export const recordScraperHealth = internalMutation({
  args: { ok: v.boolean() },
  handler: async (ctx, { ok }) => {
    const now = Date.now();
    const get = (name: string) => ctx.db.query("counters").withIndex("by_name", (q) => q.eq("name", name)).unique();
    const since = await get(DOWN_SINCE);
    const alerted = await get(DOWN_ALERTED);
    if (ok) {
      if (since) await ctx.db.delete(since._id);
      if (alerted) {
        await ctx.db.delete(alerted._id);
        return "recovered";
      }
      return "ok";
    }
    if (!since) {
      await ctx.db.insert("counters", { name: DOWN_SINCE, value: now });
      return "failing";
    }
    if (!alerted && now - since.value >= HOUR) {
      await ctx.db.insert("counters", { name: DOWN_ALERTED, value: now });
      return "down";
    }
    return "failing";
  },
});

// ---- Trial grants ----

/**
 * Daily cron: drop expired grants back to free. Rows without a grant are
 * untouched.
 *
 * Also slows any monitor left on an interval the free tier can't pick.
 * Interval limits are enforced when a monitor is written, never when it is
 * checked, so without this a lapsed £4 pass would keep ten monitors running
 * at 15 minutes forever — 960 checks a day, bought once.
 */
export const expireGrants = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const rows = await ctx.db.query("userTiers").collect();
    let expired = 0;
    let slowed = 0;
    for (const r of rows) {
      if (!r.grantUntil || r.grantUntil > now) continue;
      await ctx.db.patch(r._id, { tier: "free", grantUntil: undefined, grantSource: undefined, updatedAt: now });
      expired++;
      slowed += await slowMonitorsTo(ctx, r.userId, "free", now);
    }
    return { expired, slowed };
  },
});

/**
 * Moves each monitor faster than the tier allows onto that tier's fastest
 * interval. Limits are checked only when a monitor is written, so a downgrade
 * must do this or the old pace runs on. Returns how many it slowed.
 */
async function slowMonitorsTo(ctx: MutationCtx, userId: string, tier: Tier, now: number): Promise<number> {
  const monitors = await ctx.db
    .query("monitors")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .collect();
  let slowed = 0;
  for (const m of monitors) {
    const patch = slowPatch(m, tier, now);
    if (!patch) continue;
    await ctx.db.patch(m._id, patch);
    slowed++;
  }
  await paceGroups(ctx, userId, (g) => slowPatch(g, tier, now));
  return slowed;
}

type Paced = { checkInterval: CheckInterval; slowedFrom?: CheckInterval };
type PacePatch = { checkInterval: CheckInterval; slowedFrom: CheckInterval | undefined; updatedAt: number };

/**
 * Holds a monitor or product to the tier's fastest pace, or null if it fits.
 * slowedFrom keeps the pace the owner chose, for restoreMonitors. A row
 * slowed twice keeps the first: the second only sees the in-between pace.
 */
function slowPatch(row: Paced, tier: Tier, now: number): PacePatch | null {
  const allowed = clampInterval(row.checkInterval, tier);
  if (allowed === row.checkInterval) return null;
  return { checkInterval: allowed, slowedFrom: row.slowedFrom ?? row.checkInterval, updatedAt: now };
}

/**
 * Moves a slowed row back toward the pace its owner chose, as far as the tier
 * allows, or null if it can move no further. slowedFrom stays until the whole
 * pace is back, so a later rise can finish the job.
 */
function restorePatch(row: Paced, tier: Tier, now: number): PacePatch | null {
  if (!row.slowedFrom) return null;
  const allowed = clampInterval(row.slowedFrom, tier);
  if (allowed === row.checkInterval) return null;
  return { checkInterval: allowed, slowedFrom: allowed === row.slowedFrom ? undefined : row.slowedFrom, updatedAt: now };
}

/** A product keeps its own copy of its monitors' interval, so it moves with them. */
async function paceGroups(
  ctx: MutationCtx,
  userId: string,
  patchFor: (g: Paced) => PacePatch | null,
): Promise<void> {
  const groups = await ctx.db
    .query("monitorGroups")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .collect();
  for (const g of groups) {
    const patch = patchFor(g);
    if (patch) await ctx.db.patch(g._id, patch);
  }
}

/**
 * slowMonitorsTo for the tier changes Polar drives, queued instead of called.
 * Run inside the tier change, an account with more monitors than one
 * transaction may read would fail the change itself: a revoke that cannot
 * land leaves the plan on for ever, and Polar's retries fail the same way.
 *
 * Reads the plan when it runs instead of taking one, so a customer who has
 * bought again before a round runs keeps the pace they now pay for.
 */
export const slowMonitors = internalMutation({
  args: { userId: v.string(), cursor: v.optional(v.string()) },
  handler: async (ctx, { userId, cursor }) => {
    const next = await paceOwnerPage(ctx, userId, cursor, "slow");
    if (next !== null) await ctx.scheduler.runAfter(0, internal.admin.slowMonitors, { userId, cursor: next });
  },
});

/**
 * The way back from slowMonitors, for every change that raises a plan. Queued
 * and paged for the same reasons, and it reads the plan when it runs, so a
 * refund that lands first restores nothing.
 */
export const restoreMonitors = internalMutation({
  args: { userId: v.string(), cursor: v.optional(v.string()) },
  handler: async (ctx, { userId, cursor }) => {
    const next = await paceOwnerPage(ctx, userId, cursor, "restore");
    if (next !== null) await ctx.scheduler.runAfter(0, internal.admin.restoreMonitors, { userId, cursor: next });
  },
});

/**
 * One page of an owner's monitors, slowed or restored to the plan they hold
 * now, with their products on the first page. Returns the next page's
 * cursor, or null when done.
 */
async function paceOwnerPage(
  ctx: MutationCtx,
  userId: string,
  cursor: string | undefined,
  direction: "slow" | "restore",
): Promise<string | null> {
  const now = Date.now();
  const tier = await getUserTier(ctx, userId);
  const patchFor = direction === "slow" ? slowPatch : restorePatch;
  if (cursor === undefined) await paceGroups(ctx, userId, (g) => patchFor(g, tier, now));
  const { page, isDone, continueCursor } = await ctx.db
    .query("monitors")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .paginate({ numItems: SWEEP_BUDGET_ROWS, cursor: cursor ?? null, maximumBytesRead: SWEEP_BUDGET_BYTES });
  for (const m of page) {
    const patch = patchFor(m, tier, now);
    if (!patch) continue;
    // A restored pace starts now, not after the wait booked at the slow one.
    // A paused, parked or failing monitor keeps the schedule it has.
    const sooner =
      direction === "restore" && m.status === "active" && m.nextCheckAt !== undefined
        ? {
            nextCheckAt: Math.min(
              m.nextCheckAt,
              now + effectiveIntervalMs({ checkInterval: patch.checkInterval, proxyPreferred: m.proxyPreferred }),
            ),
          }
        : {};
    await ctx.db.patch(m._id, { ...patch, ...sooner });
  }
  return isDone ? null : continueCursor;
}

/** Queues restoreMonitors when a change moves a user's plan up. */
export async function restoreIfRaised(ctx: MutationCtx, userId: string, before: Tier, after: Tier): Promise<void> {
  if (TIER_RANK[after] > TIER_RANK[before]) await ctx.scheduler.runAfter(0, internal.admin.restoreMonitors, { userId });
}

// ---- One-off: Free moved from hourly checks to every 6 hours ----

/**
 * One page of slowFreeMonitors' search: the owner of each monitor on the page
 * that is faster than Free allows, where that owner is on Free right now.
 * An owner appears once per such monitor.
 */
export const fastFreeMonitorOwners = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { cursor }) => {
    const { page, isDone, continueCursor } = await ctx.db
      .query("monitors")
      .paginate({ numItems: SWEEP_BUDGET_ROWS, cursor, maximumBytesRead: SWEEP_BUDGET_BYTES });
    const owners: string[] = [];
    for (const m of page) {
      if (clampInterval(m.checkInterval, "free") === m.checkInterval) continue;
      if ((await getUserTier(ctx, m.userId)) === "free") owners.push(m.userId);
    }
    return { owners, isDone, continueCursor };
  },
});

/**
 * Limits are checked only when a monitor is written, so the free monitors
 * already on hourly checks kept that pace when the plan lost it. This moves
 * them, and the products they belong to, to 6 hours. Paused ones move too. A trial, a bought pass and a
 * subscription are not Free, and keep the pace they have.
 *
 * A dry run unless dryRun is false. Both report what the search found:
 *   npx convex run --prod admin:slowFreeMonitors '{}'
 *   npx convex run --prod admin:slowFreeMonitors '{"dryRun":false}'
 */
export const slowFreeMonitors = internalAction({
  args: { dryRun: v.optional(v.boolean()) },
  handler: async (ctx, args): Promise<{ dryRun: boolean; users: number; monitors: number }> => {
    const dryRun = args.dryRun ?? true;
    const users = new Set<string>();
    let monitors = 0;
    let cursor: string | null = null;
    for (;;) {
      const page: { owners: string[]; isDone: boolean; continueCursor: string } = await ctx.runQuery(
        internal.admin.fastFreeMonitorOwners,
        { cursor }
      );
      monitors += page.owners.length;
      for (const userId of page.owners) users.add(userId);
      if (page.isDone) break;
      cursor = page.continueCursor;
    }
    if (!dryRun) {
      // slowMonitors reads the plan again, so someone who has paid since the search keeps their pace.
      for (const userId of users) await ctx.runMutation(internal.admin.slowMonitors, { userId });
    }
    console.log("[admin] slowFreeMonitors", { dryRun, users: users.size, monitors });
    return { dryRun, users: users.size, monitors };
  },
});

// ---- One-off: what the move to 6-hourly Free slowed monitors from ----

/** How far before the move a monitor's checks show its old pace. */
const MOVE_LOOKBACK_MS = 6 * HOUR;
/** Successful checks in that window that mark a monitor as hourly. Hourly passes about six; 6-hourly, one. */
const HOURLY_CHECKS = 3;

/**
 * One page of backfillSlowedFrom's search. slowFreeMonitors ran before
 * slowedFrom existed, so the monitors it moved don't say where from. Every
 * one was hourly: Free offered 1h, 6h and 24h, and lapsed plans had already
 * been clamped to 1h. A monitor qualifies when it is at 6 hours with no
 * slowedFrom, and either was checked hourly just before the move or still
 * carries the move's write time (paused ones run no checks). Every check
 * rewrites updatedAt, so the write time alone finds few.
 *
 * Its owner must be on Free or have bought a plan since. Otherwise a paying
 * owner who moved an hourly monitor to 6 hours themselves would match.
 */
export const movedToSixHoursPage = internalQuery({
  args: { cursor: v.union(v.string(), v.null()), from: v.number(), to: v.number() },
  handler: async (ctx, { cursor, from, to }) => {
    // Small pages: each owner's check logs are read too, once per page.
    const { page, isDone, continueCursor } = await ctx.db
      .query("monitors")
      .paginate({ numItems: 100, cursor, maximumBytesRead: SWEEP_BUDGET_BYTES });
    const owners = new Map<string, { eligible: boolean; checks?: Map<string, number> }>();
    const moved: { monitorId: Id<"monitors">; userId: string }[] = [];
    for (const m of page) {
      if (m.checkInterval !== "6h" || m.slowedFrom !== undefined) continue;
      let owner = owners.get(m.userId);
      if (!owner) {
        const row = await ctx.db
          .query("userTiers")
          .withIndex("by_userId", (q) => q.eq("userId", m.userId))
          .unique();
        owner = { eligible: effectiveTier(row) === "free" || boughtSince(row, from) };
        owners.set(m.userId, owner);
      }
      if (!owner.eligible) continue;
      if (!(m.updatedAt >= from && m.updatedAt <= to)) {
        owner.checks ??= await checksBefore(ctx, m.userId, from);
        if ((owner.checks.get(m._id) ?? 0) < HOURLY_CHECKS) continue;
      }
      moved.push({ monitorId: m._id, userId: m.userId });
    }
    return { moved, isDone, continueCursor };
  },
});

/**
 * A plan bought at or after `from`. Read from the row, because updatedAt also
 * moves on texts and cancellations. A trial granted since is not counted.
 */
function boughtSince(row: Doc<"userTiers"> | null, from: number): boolean {
  if (!row) return false;
  if ((row.subscriptionModifiedAt ?? 0) >= from) return true;
  return row.grantSource === "pass" && (row.grantUntil ?? 0) >= from + SPRINT_DAYS * DAY_MS;
}

/** Successful checks per monitor, from one owner's logs in the lookback before the move. */
async function checksBefore(ctx: QueryCtx, userId: string, from: number): Promise<Map<string, number>> {
  const checks = new Map<string, number>();
  const logs = ctx.db
    .query("scrapeLogs")
    .withIndex("by_userId_createdAt", (q) =>
      q.eq("userId", userId).gte("createdAt", from - MOVE_LOOKBACK_MS).lt("createdAt", from),
    );
  for await (const log of logs) {
    if (log.monitorId && log.status === "success") checks.set(log.monitorId, (checks.get(log.monitorId) ?? 0) + 1);
  }
  return checks;
}

/**
 * Marks each monitor, and its product, as slowed from hourly, then queues a
 * restore for its owner, so someone who has bought since the move gets their
 * pace back now. Rows already marked, or no longer at 6 hours, are skipped.
 */
export const markSlowedFromHourly = internalMutation({
  args: { monitorIds: v.array(v.id("monitors")) },
  handler: async (ctx, { monitorIds }) => {
    const users = new Set<string>();
    for (const id of monitorIds) {
      const m = await ctx.db.get(id);
      if (!m || m.checkInterval !== "6h" || m.slowedFrom !== undefined) continue;
      await ctx.db.patch(id, { slowedFrom: "1h" });
      users.add(m.userId);
      const group = m.groupId && (await ctx.db.get(m.groupId));
      if (group && group.checkInterval === "6h" && group.slowedFrom === undefined) {
        await ctx.db.patch(group._id, { slowedFrom: "1h" });
      }
    }
    for (const userId of users) await ctx.scheduler.runAfter(0, internal.admin.restoreMonitors, { userId });
  },
});

/**
 * Gives the monitors slowFreeMonitors moved the slowedFrom it could not, so a
 * plan rise restores them. from and to bound the move's run: the first and
 * last admin:slowMonitors call in the prod logs.
 *
 * A dry run unless dryRun is false. Both report what the search found:
 *   npx convex run --prod admin:backfillSlowedFrom '{"from":<ms>,"to":<ms>}'
 *   npx convex run --prod admin:backfillSlowedFrom '{"from":<ms>,"to":<ms>,"dryRun":false}'
 */
export const backfillSlowedFrom = internalAction({
  args: { from: v.number(), to: v.number(), dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { from, to, ...args }): Promise<{ dryRun: boolean; users: number; monitors: number }> => {
    const dryRun = args.dryRun ?? true;
    const monitorIds: Id<"monitors">[] = [];
    const users = new Set<string>();
    let cursor: string | null = null;
    for (;;) {
      const page: { moved: { monitorId: Id<"monitors">; userId: string }[]; isDone: boolean; continueCursor: string } =
        await ctx.runQuery(internal.admin.movedToSixHoursPage, { cursor, from, to });
      for (const m of page.moved) {
        monitorIds.push(m.monitorId);
        users.add(m.userId);
      }
      if (page.isDone) break;
      cursor = page.continueCursor;
    }
    if (!dryRun) {
      for (let i = 0; i < monitorIds.length; i += 100) {
        await ctx.runMutation(internal.admin.markSlowedFromHourly, { monitorIds: monitorIds.slice(i, i + 100) });
      }
    }
    console.log("[admin] backfillSlowedFrom", { dryRun, users: users.size, monitors: monitorIds.length });
    return { dryRun, users: users.size, monitors: monitorIds.length };
  },
});

// ---- One-off: clear the retired priceAlerts field ----

/**
 * The old price-alert system is gone, but monitors still hold its field and
 * Convex rejects a schema that stored documents don't match. Run this in prod
 * after deploy, then drop `priceAlerts` from the schema:
 *   npx convex run --prod admin:clearPriceAlerts '{}'
 */
export const clearPriceAlerts = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args) => {
    const { page, isDone, continueCursor } = await ctx.db
      .query("monitors")
      .paginate({ numItems: 50, cursor: args.cursor ?? null });
    for (const m of page) {
      if (m.priceAlerts !== undefined) await ctx.db.patch(m._id, { priceAlerts: undefined });
    }
    if (!isDone) {
      await ctx.scheduler.runAfter(0, internal.admin.clearPriceAlerts, { cursor: continueCursor });
    }
  },
});

// ---------------------------------------------------------------------------
// Super-admin dashboard (/admin)
// ---------------------------------------------------------------------------


const DAY_MS = 24 * HOUR;

// Monthly price in USD cents. Keep in step with lib/plans.ts (whole-dollar
// marketing prices); integer minor units here so MRR never touches a float.
// A Sprint pass is a single $4 payment for 30 days, not a subscription, so it
// contributes nothing to a figure called MRR. It shows in the tier counts
// instead, and the users table renders "–" against it rather than a monthly.
export const TIER_PRICE_CENTS: Record<Tier, number> = { free: 0, sprint: 0, pro: 900, max: 2900 };

function adminAllowList(): Set<string> {
  return new Set(
    (process.env.SUPER_ADMIN_EMAILS ?? "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );
}

type AnyCtx = QueryCtx | MutationCtx | ActionCtx;

async function callerAdminEmail(ctx: AnyCtx): Promise<string | null> {
  const user = await authComponent.safeGetAuthUser(ctx);
  const email = user?.email?.toLowerCase();
  if (!email || !adminAllowList().has(email) || emailUnconfirmed(user ?? null)) return null;
  return email;
}

/**
 * Throws unless the caller's email is in SUPER_ADMIN_EMAILS. Returns that email.
 * Exported so the adminEmails/adminMonitors modules gate on the same allow-list
 * rather than each keeping its own copy of the check.
 */
export async function requireAdmin(ctx: AnyCtx): Promise<string> {
  const email = await callerAdminEmail(ctx);
  if (!email) throw new Error("Not authorised");
  return email;
}

export type AuthUser = { id: string; email: string; name: string; createdAt: number };

/**
 * Both scans below stop after this many pages rather than walking forever.
 * `complete` says whether they ran out of pages or out of budget — cosmetic
 * for the admin table, load-bearing for the inactivity reaper, which reads a
 * short scan as "these users were never seen" and would pause everything.
 */
const SCAN_MAX_PAGES = 40;
const SCAN_PAGE_SIZE = 500;

/**
 * Page through the Better Auth component's user table. Its `_id` is what
 * ctx.auth.getUserIdentity().subject returns, i.e. the userId stored on
 * monitors / userTiers.
 */
export async function fetchAllUsers(
  ctx: QueryCtx | ActionCtx,
): Promise<{ users: AuthUser[]; complete: boolean }> {
  const users: AuthUser[] = [];
  let cursor: string | null = null;
  let complete = false;
  for (let page = 0; page < SCAN_MAX_PAGES; page++) {
    const result: PaginationResult<Record<string, unknown>> = await ctx.runQuery(components.betterAuth.adapter.findMany, {
      model: "user",
      paginationOpts: { numItems: SCAN_PAGE_SIZE, cursor },
    });
    for (const doc of result.page) {
      users.push({
        id: String(doc._id),
        email: String(doc.email ?? ""),
        name: String(doc.name ?? ""),
        createdAt: Number(doc.createdAt ?? doc._creationTime),
      });
    }
    if (result.isDone) {
      complete = true;
      break;
    }
    cursor = result.continueCursor;
  }
  return { users, complete };
}

/**
 * Most recent session.updatedAt per user, as a "last active" proxy —
 * Better Auth bumps it when a session is refreshed. Users who never
 * signed in again after their first session come back with no entry; so do
 * users who signed out, because Better Auth deletes the row on sign-out.
 * An admin impersonating someone is not that person being active, and the
 * inactivity reaper reads this, so impersonation sessions are skipped.
 */
export async function fetchLastActiveByUser(
  ctx: QueryCtx | ActionCtx,
): Promise<{ byUser: Map<string, number>; complete: boolean }> {
  const byUser = new Map<string, number>();
  let cursor: string | null = null;
  let complete = false;
  for (let page = 0; page < SCAN_MAX_PAGES; page++) {
    const result: PaginationResult<Record<string, unknown>> = await ctx.runQuery(components.betterAuth.adapter.findMany, {
      model: "session",
      paginationOpts: { numItems: SCAN_PAGE_SIZE, cursor },
    });
    for (const doc of result.page) {
      const userId = String(doc.userId ?? "");
      const updatedAt = Number(doc.updatedAt ?? 0);
      if (!userId || !updatedAt || doc.impersonatedBy) continue;
      const prev = byUser.get(userId);
      if (!prev || updatedAt > prev) byUser.set(userId, updatedAt);
    }
    if (result.isDone) {
      complete = true;
      break;
    }
    cursor = result.continueCursor;
  }
  return { byUser, complete };
}

/**
 * Has this user paid for what they currently have? True for a live
 * subscription, and for a bought pass — a pass is a purchase, so an admin
 * trial must not quietly overwrite one. An admin-granted trial is not.
 */
export function isPayingRecord(t: { tier: Tier; grantUntil?: number; grantSource?: "admin" | "pass" }): boolean {
  if (effectiveTier(t) === "free") return false;
  if (!t.grantUntil) return true;
  return t.grantSource === "pass";
}

/**
 * Subscribed by every signed-in user's navbar, so this stays to one cheap
 * read (the identity claim) instead of authComponent's session-verified
 * lookup. Null means auth hasn't resolved yet, not "not an admin".
 */
export const isAdmin = query({
  args: {},
  handler: async (ctx): Promise<boolean | null> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;
    const email = identity.email?.toLowerCase();
    return !!email && adminAllowList().has(email);
  },
});

export const overview = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const now = Date.now();
    const d7 = now - 7 * DAY_MS;
    const d30 = now - 30 * DAY_MS;

    const [users, allTiers, monitors] = await Promise.all([
      fetchAllUsers(ctx).then((r) => r.users),
      ctx.db.query("userTiers").collect(),
      ctx.db.query("monitors").collect(),
    ]);
    // Drop rows for deleted accounts so they don't inflate MRR/plan counts
    const userIds = new Set(users.map((u) => u.id));
    const tiers = allTiers.filter((t) => userIds.has(t.userId));

    const signupsByDay = new Map<string, number>();
    for (let i = 29; i >= 0; i--) {
      signupsByDay.set(new Date(now - i * DAY_MS).toISOString().slice(0, 10), 0);
    }
    for (const u of users) {
      if (u.createdAt < d30) continue;
      const day = new Date(u.createdAt).toISOString().slice(0, 10);
      if (signupsByDay.has(day)) signupsByDay.set(day, (signupsByDay.get(day) ?? 0) + 1);
    }
    // Sum the buckets rather than re-filtering users, so this can never exceed the bars
    const new30d = [...signupsByDay.values()].reduce((sum, count) => sum + count, 0);

    const tierCounts: Record<Tier, number> = { free: 0, sprint: 0, pro: 0, max: 0 };
    let trials = 0;
    let cancelling = 0;
    let mrrCents = 0;
    const tieredUsers = new Set<string>();
    for (const t of tiers) {
      tieredUsers.add(t.userId);
      const eff = effectiveTier(t);
      tierCounts[eff]++;
      if (t.grantUntil && t.grantUntil > now) trials++;
      if (isPayingRecord(t)) {
        mrrCents += TIER_PRICE_CENTS[eff];
        if (t.cancelledAt) cancelling++;
      }
    }
    // Users with no userTiers row are on free
    tierCounts.free += users.filter((u) => !tieredUsers.has(u.id)).length;

    const statusCounts = { scanning: 0, active: 0, paused: 0, error: 0 };
    let anonymous = 0;
    let monitorsNew7d = 0;
    let totalChecks = 0;
    let totalMatches = 0;
    for (const m of monitors) {
      statusCounts[m.status]++;
      if (m.isAnonymous) anonymous++;
      if (m.createdAt >= d7) monitorsNew7d++;
      totalChecks += m.checkCount ?? 0;
      totalMatches += m.matchCount;
    }

    // scrapeLogs rows carry the raw AI response, so a wide read would blow
    // the query byte budget. Sample the most recent ones for a health read.
    const recentLogs = await ctx.db
      .query("scrapeLogs")
      .withIndex("by_createdAt")
      .order("desc")
      .take(200);
    const scans = { sampled: recentLogs.length, success: 0, error: 0, timeout: 0, blocked: 0 };
    for (const log of recentLogs) {
      scans[log.status]++;
      if (log.blocked) scans.blocked++;
    }

    // Delivery outcomes for a sample of recent sends. Bounded like the scan
    // sample above: this is a reactive query that re-runs on every insert, and
    // an unbounded read would take the whole dashboard down with it once
    // volume grows. "sent" means Resend accepted it and no webhook has landed
    // yet — a large standing figure there means the webhook is not wired up,
    // not that mail is stuck.
    const sends = await ctx.db
      .query("emailSends")
      .withIndex("by_createdAt")
      .order("desc")
      .take(EMAIL_SAMPLE_SIZE);
    const emails = { sampled: sends.length, sent: 0, failed: 0, delivered: 0, bounced: 0, complained: 0 };
    for (const s of sends) emails[s.status]++;

    return {
      users: {
        total: users.length,
        new7d: users.filter((u) => u.createdAt >= d7).length,
        new30d,
        signupsByDay: [...signupsByDay.entries()].map(([day, count]) => ({ day, count })),
      },
      emails,
      tiers: { ...tierCounts, trials, cancelling, mrrCents },
      monitors: {
        total: monitors.length,
        ...statusCounts,
        anonymous,
        new7d: monitorsNew7d,
        totalChecks,
        totalMatches,
      },
      scans,
    };
  },
});

export const listUsers = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const now = Date.now();
    const [users, tiers, monitors, lastActiveByUser, bannedRows] = await Promise.all([
      fetchAllUsers(ctx).then((r) => r.users),
      ctx.db.query("userTiers").collect(),
      ctx.db.query("monitors").collect(),
      fetchLastActiveByUser(ctx).then((r) => r.byUser),
      ctx.db.query("bannedUsers").collect(),
    ]);
    const bannedByUser = new Map(bannedRows.map((b) => [b.userId, b]));

    const tierByUser = new Map(tiers.map((t) => [t.userId, t]));
    const monitorStats = new Map<string, { count: number; active: number; lastCreatedAt: number }>();
    for (const m of monitors) {
      if (m.isAnonymous) continue;
      const s = monitorStats.get(m.userId) ?? { count: 0, active: 0, lastCreatedAt: 0 };
      s.count++;
      if (m.status === "active" || m.status === "scanning") s.active++;
      s.lastCreatedAt = Math.max(s.lastCreatedAt, m.createdAt);
      monitorStats.set(m.userId, s);
    }

    return users
      .map((u) => {
        const t = tierByUser.get(u.id);
        const tier: Tier = effectiveTier(t);
        const s = monitorStats.get(u.id);
        return {
          userId: u.id,
          email: u.email,
          name: u.name,
          createdAt: u.createdAt,
          tier,
          grantUntil: t?.grantUntil && t.grantUntil > now ? t.grantUntil : null,
          isPaying: t ? isPayingRecord(t) : false,
          cancelledAt: t?.cancelledAt ?? null,
          periodEnd: t?.periodEnd ?? null,
          monthlyCents: t && isPayingRecord(t) ? TIER_PRICE_CENTS[tier] : 0,
          monitorCount: s?.count ?? 0,
          activeMonitors: s?.active ?? 0,
          lastMonitorAt: s?.lastCreatedAt ?? null,
          lastActiveAt: lastActiveByUser.get(u.id) ?? null,
          banned: bannedByUser.has(u.id),
          banReason: bannedByUser.get(u.id)?.reason ?? null,
        };
      })
      .sort((a, b) => b.createdAt - a.createdAt);
  },
});

/** How many of each recent-history list the user detail panel shows. */
const DETAIL_RECENT = 20;
/** Far above any tier's monitor cap; only bounds the read. */
const DETAIL_MONITORS_MAX = 500;

/** One user's account, monitors and recent history, for the admin user panel. */
export const userDetail = query({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    await requireAdmin(ctx);
    const user = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "_id", operator: "eq", value: userId }],
    });
    const email = user ? String(user.email ?? "") : "";

    const [tier, ban, activity, channels, monitors, notifications, scans, emails] = await Promise.all([
      ctx.db.query("userTiers").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
      ctx.db.query("bannedUsers").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
      ctx.db.query("userActivity").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
      ctx.db.query("notificationSettings").withIndex("by_userId", (q) => q.eq("userId", userId)).take(10),
      ctx.db.query("monitors").withIndex("by_userId", (q) => q.eq("userId", userId)).take(DETAIL_MONITORS_MAX),
      ctx.db.query("notifications").withIndex("by_userId", (q) => q.eq("userId", userId)).order("desc").take(DETAIL_RECENT),
      ctx.db.query("scrapeLogs").withIndex("by_userId_createdAt", (q) => q.eq("userId", userId)).order("desc").take(DETAIL_RECENT),
      // By address, not userId: most email kinds never record a userId.
      email
        ? ctx.db.query("emailSends").withIndex("by_to", (q) => q.eq("to", email)).order("desc").take(DETAIL_RECENT)
        : Promise.resolve([]),
    ]);

    return {
      user: user
        ? { email, name: String(user.name ?? ""), emailVerified: user.emailVerified === true, createdAt: Number(user.createdAt) }
        : null,
      tier: tier
        ? {
            tier: tier.tier,
            grantUntil: tier.grantUntil && tier.grantUntil > Date.now() ? tier.grantUntil : null,
            grantSource: tier.grantSource ?? null,
            cancelledAt: tier.cancelledAt ?? null,
            periodEnd: tier.periodEnd ?? null,
            polarCustomerId: tier.polarCustomerId ?? null,
          }
        : null,
      ban: ban ? { reason: ban.reason ?? null, bannedBy: ban.bannedBy, bannedAt: ban.bannedAt } : null,
      lastSeenAt: activity?.lastSeenAt ?? null,
      activatedAt: activity?.activatedAt ?? null,
      channels: channels.filter((c) => c.enabled).map((c) => c.channel),
      monitors: monitors
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((m) => ({
          id: m._id,
          name: m.name,
          url: m.url,
          status: m.status,
          checkInterval: m.checkInterval,
          lastCheckedAt: m.lastCheckedAt ?? null,
          lastMatchAt: m.lastMatchAt ?? null,
          lastError: m.lastError ?? null,
          matchCount: m.matchCount,
          isAnonymous: m.isAnonymous === true,
        })),
      notifications: notifications.map((n) => ({ id: n._id, channel: n.channel, title: n.title, sentAt: n.sentAt })),
      scans: scans.map((l) => ({
        id: l._id,
        monitorName: l.monitorName ?? null,
        url: l.url,
        status: l.status,
        error: l.error ?? null,
        itemCount: l.itemCount ?? null,
        durationMs: l.durationMs,
        createdAt: l.createdAt,
      })),
      emails: emails.map((e) => ({ id: e._id, kind: e.kind, status: e.status, createdAt: e.createdAt })),
    };
  },
});

const paidTierValidator = v.union(v.literal("pro"), v.literal("max"));


/**
 * Grant (or extend) a free trial via grantUntil (expireGrants reverts it). Users already paying for a
 * plan are skipped so we never clobber a real subscription. A user already
 * on a higher live grant keeps that tier — this only extends grantUntil.
 */
async function applyTrial(
  ctx: MutationCtx,
  args: { userIds: string[]; tier: "pro" | "max"; days: number }
): Promise<{ granted: number; skippedPaying: number }> {
    if (!Number.isInteger(args.days) || args.days < 1 || args.days > 365) {
      throw new Error("Trial length must be between 1 and 365 days");
    }
    if (args.userIds.length === 0) throw new Error("No users selected");

    const now = Date.now();
    let granted = 0;
    let skippedPaying = 0;
    for (const userId of args.userIds) {
      const existing = await ctx.db
        .query("userTiers")
        .withIndex("by_userId", (q) => q.eq("userId", userId))
        .unique();

      if (existing && isPayingRecord(existing)) {
        skippedPaying++;
        continue;
      }

      const tier =
        existing && existing.grantUntil && existing.grantUntil > now && TIER_RANK[effectiveTier(existing, now)] > TIER_RANK[args.tier]
          ? existing.tier
          : args.tier;

      // Same tier: extend the live window. Different tier: a fresh window, so
      // "Max for 7 days" on a long Pro grant is 7 days of Max, not 30.
      const liveGrant = existing?.grantUntil && existing.grantUntil > now ? existing.grantUntil : null;
      const base = liveGrant && existing?.tier === tier ? liveGrant : now;
      const grantUntil = base + args.days * DAY_MS;
      if (existing) {
        await ctx.db.patch(existing._id, {
          tier,
          grantUntil,
          grantSource: "admin" as const,
          cancelledAt: undefined,
          periodEnd: undefined,
          updatedAt: now,
        });
        // A lapsed higher grant the sweep has not reached: live again, it never will.
        if (TIER_RANK[tier] < TIER_RANK[existing.tier]) await slowMonitorsTo(ctx, userId, tier, now);
      } else {
        await ctx.db.insert("userTiers", { userId, tier: args.tier, grantUntil, grantSource: "admin" as const, updatedAt: now });
      }
      await restoreIfRaised(ctx, userId, effectiveTier(existing, now), tier);
      granted++;
    }
    return { granted, skippedPaying };
}

export const grantTrial = mutation({
  args: { userIds: v.array(v.string()), tier: paidTierValidator, days: v.number() },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    return await applyTrial(ctx, args);
  },
});

/** grantTrial for the CLI, which has no admin session: `npx convex run --prod admin:grantTrialByEmail`. */
export const grantTrialByEmail = internalMutation({
  args: { emails: v.array(v.string()), tier: paidTierValidator, days: v.number() },
  handler: async (ctx, args) => {
    const userIds: string[] = [];
    const notFound: string[] = [];
    for (const email of args.emails) {
      const user = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
        model: "user",
        where: [{ field: "email", operator: "eq", value: email.toLowerCase() }],
      })) as { _id: string } | null;
      if (!user) notFound.push(email);
      // A second pass would extend the grant it just wrote.
      else if (!userIds.includes(user._id)) userIds.push(user._id);
    }
    const result = userIds.length > 0 ? await applyTrial(ctx, { ...args, userIds }) : { granted: 0, skippedPaying: 0 };
    return { ...result, notFound };
  },
});

/** The user's live admin trial. A bought pass or a subscription is refused: those were paid for. */
async function requireLiveTrial(ctx: MutationCtx, userId: string, now: number) {
  const row = await ctx.db
    .query("userTiers")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .unique();
  if (!row?.grantUntil || row.grantUntil <= now || isPayingRecord(row)) {
    throw new Error("User is not on a trial");
  }
  return row;
}

/** Sets a live trial's plan and end date. Pro and Max differ in pace, so a move to Pro slows monitors too. */
export const updateTrial = mutation({
  args: { userId: v.string(), tier: paidTierValidator, grantUntil: v.number() },
  returns: v.null(),
  handler: async (ctx, { userId, tier, grantUntil }) => {
    await requireAdmin(ctx);
    const now = Date.now();
    const row = await requireLiveTrial(ctx, userId, now);
    if (!Number.isFinite(grantUntil) || grantUntil <= now || grantUntil > now + 365 * DAY_MS) {
      throw new Error("Pick an end date between now and 365 days from now");
    }
    await ctx.db.patch(row._id, { tier, grantUntil, grantSource: "admin", updatedAt: now });
    await slowMonitorsTo(ctx, userId, tier, now);
    await restoreIfRaised(ctx, userId, row.tier, tier);
    return null;
  },
});

/** Ends a trial now, as expireGrants would at its end date. */
export const endTrial = mutation({
  args: { userId: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    await requireAdmin(ctx);
    const now = Date.now();
    const row = await requireLiveTrial(ctx, userId, now);
    await ctx.db.patch(row._id, { tier: "free", grantUntil: undefined, grantSource: undefined, updatedAt: now });
    await slowMonitorsTo(ctx, userId, "free", now);
    return null;
  },
});

// ---------------------------------------------------------------------------
// Ban / delete users
// ---------------------------------------------------------------------------

/**
 * Blocks the user from creating new monitors or using the dashboard
 * (see monitors.create and account.myBanStatus) and pauses everything
 * they already have running, so a banned scraper stops burning budget
 * immediately. Idempotent — re-banning just updates the reason.
 */
export const banUser = mutation({
  args: { userId: v.string(), email: v.string(), reason: v.optional(v.string()) },
  handler: async (ctx, { userId, email, reason }) => {
    const adminEmail = await requireAdmin(ctx);
    const now = Date.now();
    const existing = await ctx.db
      .query("bannedUsers")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, { reason, bannedBy: adminEmail, bannedAt: now });
    } else {
      await ctx.db.insert("bannedUsers", { userId, email, reason, bannedBy: adminEmail, bannedAt: now });
    }

    const monitors = await ctx.db
      .query("monitors")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .collect();
    let paused = 0;
    for (const m of monitors) {
      // "error" monitors sit in the scheduler's recovery lane and keep
      // getting retried until paused — not just "active"/"scanning"
      if (m.status === "active" || m.status === "scanning" || m.status === "error") {
        await ctx.db.patch(m._id, { status: "paused", updatedAt: now });
        paused++;
      }
    }
    return { paused };
  },
});

/** Lifts a ban. Does not resume paused monitors — the user does that themselves. */
export const unbanUser = mutation({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    await requireAdmin(ctx);
    const existing = await ctx.db
      .query("bannedUsers")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (existing) await ctx.db.delete(existing._id);
  },
});

/**
 * Permanently deletes the user's account and every row this app owns for
 * them (monitors, scrape results, notifications, settings, tier record),
 * plus their Better Auth session/account/user rows. Irreversible.
 */
export const deleteUser = mutation({
  args: { userId: v.string(), email: v.string() },
  handler: async (ctx, { userId, email }) => {
    const adminEmail = await requireAdmin(ctx);

    await deleteAllUserData(ctx, userId, email);
    await deleteAuthIdentity(ctx, userId);

    // Safe to drop the ban record here, unlike the self-service path: an admin
    // deleting a banned account means it to be gone, and the identity the ban
    // named has just been destroyed, so nothing is left to re-ban.
    const banned = await ctx.db
      .query("bannedUsers")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (banned) await ctx.db.delete(banned._id);

    await ctx.scheduler.runAfter(0, internal.admin.notify, {
      text: `PageAlert: ${adminEmail} deleted the account for ${email} (${userId}) from the admin dashboard.`,
    });
  },
});

// ---------------------------------------------------------------------------
// Bulk email from hello@
// ---------------------------------------------------------------------------

const SUBJECT_MAX = 200;
const BODY_MAX = 10_000;
const RESEND_BATCH_SIZE = 100;

/** Plain-text body → email. Blank lines split paragraphs; `{{name}}` is the recipient's first name. */
function renderBulkEmail(body: string, recipientName: string): { html: string; text: string } {
  const firstName = recipientName.trim().split(/\s+/)[0] || "there";
  // Function replacement so a `$`-pattern in the recipient's name isn't interpreted
  const text = body.replace(/\{\{\s*name\s*\}\}/gi, () => firstName);
  const paragraphs = textToHtmlParagraphs(text, "margin:0 0 16px;color:#333;font-size:16px;line-height:1.55");

  const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">
  <div style="max-width:560px;margin:0 auto;padding:40px 20px">
    <div style="background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.1)">
      <div style="background:#4f46e5;padding:20px 32px">
        <p style="margin:0;color:#fff;font-size:18px;font-weight:600">PageAlert</p>
      </div>
      <div style="padding:32px">
        ${paragraphs}
      </div>
      <div style="padding:16px 32px;background:#f9fafb;border-top:1px solid #eee">
        <p style="margin:0;color:#999;font-size:12px">
          You're receiving this because you have a PageAlert account.
          <a href="${APP_URL}/dashboard/settings" style="color:#999">Account settings</a>
        </p>
      </div>
    </div>
  </div>
</body>
</html>`;

  return { html, text: `${text}\n\n— PageAlert\n${APP_URL}` };
}

export const sendBulkEmail = action({
  args: {
    userIds: v.array(v.string()),
    subject: v.string(),
    body: v.string(),
    // Send only to the admin, for checking the rendering before a real send
    testOnly: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const adminEmail = await requireAdmin(ctx);
    const subject = args.subject.trim();
    const body = args.body.trim();
    if (!subject || subject.length > SUBJECT_MAX) throw new Error(`Subject must be 1–${SUBJECT_MAX} characters`);
    if (!body || body.length > BODY_MAX) throw new Error(`Body must be 1–${BODY_MAX} characters`);

    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) throw new Error("RESEND_API_KEY not configured");
    // hello@ is send-only, so replies need somewhere real to land
    const replyTo = process.env.ADMIN_EMAIL;
    if (!replyTo) throw new Error("ADMIN_EMAIL not configured");

    let recipients: Array<{ email: string; name: string }>;
    if (args.testOnly) {
      recipients = [{ email: adminEmail, name: "" }];
    } else {
      const ids = [...new Set(args.userIds)];
      if (ids.length > 1000) throw new Error("Select at most 1000 users per send");
      const page: PaginationResult<Record<string, unknown> & Parameters<typeof emailUnconfirmed>[0]> = await ctx.runQuery(components.betterAuth.adapter.findMany, {
        model: "user",
        where: [{ field: "_id", operator: "in", value: ids }],
        paginationOpts: { numItems: ids.length, cursor: null },
      });
      // The unsubscribe page promises no more announcements, and this is the other way one goes out.
      const optedOut = new Set(await ctx.runQuery(internal.unsubscribe.optedOutAmong, { userIds: ids, category: "updates" }));
      recipients = page.page
        .filter((u) => typeof u.email === "string" && u.email && !emailUnconfirmed(u) && !optedOut.has(String(u._id)))
        .map((u) => ({ email: String(u.email), name: String(u.name ?? "") }));
    }
    if (recipients.length === 0) throw new Error("No recipients");

    const recordChunk = async (
      chunk: { email: string }[],
      ids: { id?: string }[],
      error?: string
    ) => {
      await ctx
        .runMutation(internal.emailEvents.recordSends, {
          kind: "bulk",
          sends: chunk.map((r, i) => ({ to: r.email, resendId: ids[i]?.id })),
          ok: !error,
          error,
        })
        .catch((e) => console.error("[admin] could not record bulk sends:", e));
    };

    let sent = 0;
    const failedRecipients: string[] = [];
    for (let i = 0; i < recipients.length; i += RESEND_BATCH_SIZE) {
      const chunk = recipients.slice(i, i + RESEND_BATCH_SIZE);
      const payload = chunk.map((r) => {
        const { html, text } = renderBulkEmail(body, r.name);
        return { from: HELLO_FROM_EMAIL, to: [r.email], reply_to: replyTo, subject, html, text };
      });
      const postBatch = () =>
        fetch("https://api.resend.com/emails/batch", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(RESEND_TIMEOUT),
        });
      try {
        let res = await postBatch();
        if (res.status === 429) {
          await new Promise((resolve) => setTimeout(resolve, 2000));
          res = await postBatch();
        }
        if (!res.ok) {
          const detail = await res.text().catch(() => "");
          console.error("[admin] Resend batch failed:", res.status, detail);
          failedRecipients.push(...chunk.map((r) => r.email));
          await recordChunk(chunk, [], `Resend ${res.status}: ${detail.slice(0, 200)}`);
          continue;
        }
        // Batch replies carry one id per recipient, in the order they were
        // sent. Recording them is what lets the delivery webhook say whether a
        // blast actually landed.
        const data = (await res.json().catch(() => ({}))) as { data?: { id?: string }[] };
        await recordChunk(chunk, data.data ?? []);
        sent += chunk.length;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error("[admin] Resend batch error:", msg);
        failedRecipients.push(...chunk.map((r) => r.email));
        await recordChunk(chunk, [], msg);
      }
      // Resend's default rate limit is 2 requests per second
      await new Promise((resolve) => setTimeout(resolve, 600));
    }

    if (!args.testOnly) {
      await ctx.runMutation(internal.admin.logEmail, {
        sentBy: adminEmail,
        subject,
        body,
        recipients: recipients.map((r) => r.email),
        failedRecipients,
      });
    }
    return { sent, failed: failedRecipients.length };
  },
});

export const logEmail = internalMutation({
  args: {
    sentBy: v.string(),
    subject: v.string(),
    body: v.string(),
    recipients: v.array(v.string()),
    failedRecipients: v.array(v.string()),
  },
  handler: async (ctx, args) => {
    await ctx.db.insert("adminEmails", { ...args, sentAt: Date.now() });
  },
});

export const listSentEmails = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const rows = await ctx.db.query("adminEmails").withIndex("by_sentAt").order("desc").take(50);
    return rows.map((r) => ({
      _id: r._id,
      subject: r.subject,
      body: r.body,
      recipientCount: r.recipients.length,
      recipientsPreview: r.recipients.slice(0, 5),
      failedRecipients: r.failedRecipients,
      sentAt: r.sentAt,
    }));
  },
});
