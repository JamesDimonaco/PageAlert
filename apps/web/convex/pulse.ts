/**
 * The daily operator digest — what happened to the business yesterday, as one
 * Telegram message at 08:00 UTC.
 *
 * Deliberately one message a day rather than a stream. The real-time alerts
 * elsewhere (a signup, a payment, a cancellation, a first scan) are the rare
 * events worth interrupting for; everything that is a number rather than an
 * event belongs here, where it can be read in ten seconds and skipped on a
 * busy morning.
 *
 * The sampled reads are capped and say so when a cap bites. The full-table
 * reads (monitors, userTiers) are not, and are the first thing to page when
 * this deployment outgrows them — see the scale notes in admin.overview.
 */
import { internalAction, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import { DAY_MS } from "@prowl/shared";
import { effectiveIntervalMs } from "./shared";
import { fetchAllUsers, isPayingRecord, TIER_PRICE_CENTS } from "./admin";
import { effectiveTier, smsMonthlyBudget } from "./tiers";
import { RETURN_AFTER_MS } from "./account";

/**
 * Rows sampled for the 24-hour figures. The digest says "sampled" when a cap
 * bites, rather than quietly under-reporting.
 *
 * The scrapeLogs cap is the tight one and is deliberately no larger than
 * admin.overview's: those rows carry the raw AI response, so a wide read blows
 * the query's byte budget — and this query also collects every monitor and
 * tier row alongside. A digest that throws is worse than one that samples,
 * because the thing it exists to notice is a cron that stopped.
 */
const LOG_SAMPLE = 200;
const EMAIL_SAMPLE = 200;

export const snapshot = internalQuery({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const since = now - DAY_MS;

    const [{ users, complete }, tiers, monitors, activated, returned] = await Promise.all([
      fetchAllUsers(ctx),
      ctx.db.query("userTiers").collect(),
      ctx.db.query("monitors").collect(),
      ctx.db.query("userActivity").withIndex("by_activatedAt", (q) => q.gte("activatedAt", since)).collect(),
      ctx.db.query("userActivity").withIndex("by_lastReturnAt", (q) => q.gte("lastReturnAt", since)).collect(),
    ]);

    // Tier rows outlive deleted accounts, so filter to live users or MRR
    // counts ghosts — the same guard admin.overview uses.
    const liveUsers = new Set(users.map((u) => u.id));
    let mrrCents = 0;
    let paying = 0;
    for (const t of tiers) {
      if (!liveUsers.has(t.userId) || !isPayingRecord(t)) continue;
      paying++;
      mrrCents += TIER_PRICE_CENTS[effectiveTier(t)];
    }

    let live = 0;
    let checksPerDay = 0;
    let monitorsNew = 0;
    let autoPaused = 0;
    let alerted = 0;
    for (const m of monitors) {
      if (m.isAnonymous) continue; // a legacy anonymous scan, owned by nobody
      if (m.createdAt >= since) monitorsNew++;
      // Deliberately not scrapeLogs.matchCount, which is how many matching
      // items the page held at that check — the same listing counted again on
      // every check, summing to thousands. lastMatchAt moves only when a
      // genuinely new item alerted someone, which is the event worth counting.
      if (m.lastMatchAt !== undefined && m.lastMatchAt >= since) alerted++;
      if (m.autoPausedAt !== undefined) autoPaused++;
      if ((m.status === "active" || m.status === "error") && m.nextCheckAt !== undefined) {
        live++;
        checksPerDay += DAY_MS / effectiveIntervalMs(m);
      }
    }

    // Bounded by the window as well as the cap, so a quiet day reads few rows
    // rather than always paying for LOG_SAMPLE of them.
    // order("desc") is load-bearing, not tidiness: the default walks the index
    // ascending, so when the cap bites `take` returns the OLDEST rows of the
    // window. An evening outage would then be invisible in the morning digest,
    // which is the one thing it exists to catch.
    const recent = await ctx.db
      .query("scrapeLogs")
      .withIndex("by_createdAt", (q) => q.gte("createdAt", since))
      .order("desc")
      .take(LOG_SAMPLE);
    // `blocked` is a subset of the failures, not a fourth outcome — the
    // scheduler sets it on error and timeout rows alike.
    const scans = { ok: 0, error: 0, timeout: 0, blocked: 0 };
    for (const l of recent) {
      scans[l.status === "success" ? "ok" : l.status]++;
      if (l.blocked) scans.blocked++;
    }

    const recentSends = await ctx.db
      .query("emailSends")
      .withIndex("by_createdAt", (q) => q.gte("createdAt", since))
      .order("desc")
      .take(EMAIL_SAMPLE);
    const emails = {
      sent: recentSends.length,
      bad: recentSends.filter((s) => s.status === "failed" || s.status === "bounced" || s.status === "complained").length,
    };
    // Named separately from `sent` because they mean different work: a bounce
    // is the recipient's server refusing, a failure is ours or Resend's.


    const counter = async (name: string) =>
      (await ctx.db.query("counters").withIndex("by_name", (q) => q.eq("name", name)).unique())?.value ?? 0;
    // Per UTC day, so "yesterday" is the whole of the day before the 08:00 run,
    // not a rolling 24h like the figures above.
    // The month is yesterday's too, so the 1st reports the month that just ended.
    const yesterday = new Date(now - DAY_MS).toISOString().slice(0, 10);
    const smsOn = await ctx.db
      .query("notificationSettings")
      .withIndex("by_channel_target", (q) => q.eq("channel", "sms"))
      .filter((q) => q.eq(q.field("enabled"), true))
      .collect();
    const sms = {
      sent: await counter(`sms:sent:${yesterday}`),
      failed: await counter(`sms:failed:${yesterday}`),
      // spendSmsBudget's counter, so verification codes and cap notices count too.
      monthUsed: await counter(`sms:sends:${yesterday.slice(0, 7)}`),
      budget: smsMonthlyBudget(),
      users: smsOn.length,
    };

    return {
      sms,
      users: users.length,
      signups: users.filter((u) => u.createdAt >= since).length,
      activated: activated.length,
      returned: returned.length,
      paying,
      mrrCents,
      monitors: monitors.filter((m) => !m.isAnonymous).length,
      usersComplete: complete,
      monitorsNew,
      live,
      autoPaused,
      checksPerDay: Math.round(checksPerDay),
      alerted,
      scans,
      emails,
      // True when the sample did not reach back a full day, so the 24h figures
      // above are floors rather than counts.
      logsTruncated: recent.length === LOG_SAMPLE,
      sendsTruncated: recentSends.length === EMAIL_SAMPLE,
    };
  },
});

/** Whole dollars from integer cents. Money is never a float in this codebase. */
function usd(cents: number): string {
  return cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`;
}

function plus(n: number): string {
  return n > 0 ? ` (+${n})` : "";
}

export const dailyPulse = internalAction({
  args: {},
  handler: async (ctx) => {
    const s = await ctx.runQuery(internal.pulse.snapshot, {});
    const day = new Date().toLocaleDateString("en-GB", {
      weekday: "short", day: "numeric", month: "short", timeZone: "UTC",
    });

    // A short user scan hides whole users, and their tier rows are filtered out
    // with them — so signups, paying and MRR are all floors, not counts.
    const partial = s.usersComplete ? "" : " (partial)";

    // Two blocks, and the split is load-bearing: everything above the rule is a
    // standing total, everything below it happened in the last day. Mixing a
    // stock into the daily list reads as "34 paused yesterday" forever.
    const lines = [
      `PageAlert — ${day}`,
      ``,
      `Users      ${s.users}${plus(s.signups)}${partial}`,
      `Paying     ${s.paying} · MRR ${usd(s.mrrCents)}${partial}`,
      `Monitors   ${s.live} live of ${s.monitors}${plus(s.monitorsNew)}`,
      `Checks     ${s.checksPerDay}/day`,
    ];
    if (s.autoPaused > 0) lines.push(`Auto-paused ${s.autoPaused} (standing)`);
    lines.push(
      ``,
      `Last 24h${s.logsTruncated || s.sendsTruncated ? " (sampled)" : ""}`,
      `  scans    ${s.scans.ok} ok · ${s.scans.error + s.scans.timeout} failed (${s.scans.blocked} blocked)`,
      // Activated counts anyone whose first page read landed today, so it can
      // include someone who signed up days ago and only now got through.
      `  people   ${s.signups} signed up · ${s.activated} read a first page · ${s.returned} came back after ${RETURN_AFTER_MS / DAY_MS}+ days`,
      `  alerts   ${s.alerted} monitor${s.alerted === 1 ? "" : "s"} found something new`,
      `  emails   ${s.emails.sent} sent${s.emails.bad > 0 ? ` · ${s.emails.bad} not delivered` : ""}`,
      ``,
      // Failures include texts Twilio took and later failed, so they overlap
      // the first figure rather than adding to it.
      `Texts yesterday ${s.sms.sent} handed to Twilio${s.sms.failed > 0 ? ` · ${s.sms.failed} failed` : ""}`,
      `  month    ${s.sms.monthUsed} of ${s.sms.budget} budget · ${s.sms.users} user${s.sms.users === 1 ? "" : "s"} with texts on`,
    );

    await ctx.runAction(internal.admin.notify, { text: lines.join("\n") });
  },
});
