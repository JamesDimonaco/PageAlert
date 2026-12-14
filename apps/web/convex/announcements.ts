import { v } from "convex/values";
import { DAY_MS } from "@prowl/shared";
import type { PaginationResult } from "convex/server";
import { internalAction, internalMutation, internalQuery, type ActionCtx, type QueryCtx } from "./_generated/server";
import { components, internal } from "./_generated/api";
import { APP_URL, HELLO_FROM_EMAIL, RESEND_TIMEOUT } from "./emails";
import { esc } from "./shared";
import { isBanned } from "./account";
import { effectiveTier } from "./tiers";
import { isOptedOut, unsubscribeHeaders, unsubscribeUrl } from "./unsubscribe";

/**
 * One-off product announcements to every user, run by hand:
 *
 *   npx convex run --prod announcements:send '{"key":"sms-alerts-2026-10"}'
 *   npx convex run --prod announcements:send '{"key":"sms-alerts-2026-10","dryRun":false}'
 *
 * A new announcement is a new entry in ANNOUNCEMENTS under a new key. The key
 * is also what makes a rerun safe: one announcementSends row per user per key.
 *
 * An announcement can narrow who gets it with `audience`. Two keys with
 * opposite `monitors` audiences split everyone between two versions of a
 * message, and each person gets exactly one.
 */

/** Resend's batch endpoint takes at most 100 emails per call. */
export const ANNOUNCEMENT_BATCH_SIZE = 100;
/**
 * The most one limited run sends. It ranks and sends in a single action with no
 * hand-off, and two batches finish far inside the 10-minute action limit.
 */
export const MAX_SEND_LIMIT = 200;
// One batch call per interval is well inside Resend's default 10 requests a
// second, and matches the pace admin.sendBulkEmail already runs at.
const BATCH_SPACING_MS = 600;
// An action may run 10 minutes; stop well short and hand the rest to a fresh one.
const RUN_BUDGET_MS = 5 * 60_000;

type Audience = {
  /** "some": people who have ever created a monitor, deleted ones included. "none": people who never have. */
  monitors?: "some" | "none";
  /**
   * Leave out accounts younger than this. New sign-ups are still in the
   * onboarding sequence (day 0 to day 7), which already covers the same ground.
   */
  minAccountAgeDays?: number;
  /** Only people on Free when it sends, so nobody on a trial, a pass or a subscription gets news about a plan they are not on. */
  freeOnly?: boolean;
};

type Announcement = {
  subject: string;
  render: (unsubscribeLink: string) => { html: string; text: string };
  audience?: Audience;
};

type Example = { label: string; href: string };

/** The shared look of every announcement: a heading, a few paragraphs and one button. */
function announcementEmail({
  heading,
  paragraphs,
  examples = [],
  button,
  buttonHint,
  href,
}: {
  heading: string;
  paragraphs: string[];
  /** One-click starting points, listed between the paragraphs and the button. */
  examples?: Example[];
  button: string;
  buttonHint?: string;
  href: string;
}): Announcement["render"] {
  return (unsubscribeLink) => {
    const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0a0a0b">
  <div style="max-width:560px;margin:0 auto;padding:40px 20px">
    <div style="background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.1)">
      <div style="background:#3b82f6;padding:24px 32px">
        <h1 style="margin:0;color:#fff;font-size:20px;font-weight:600">${esc(heading)}</h1>
      </div>
      <div style="padding:32px;line-height:1.55">
        ${paragraphs.map((p) => `<p style="margin:0 0 16px;color:#444;font-size:15px">${esc(p)}</p>`).join("\n        ")}${
          examples.length > 0
            ? `\n        <ul style="margin:0 0 20px;padding:0;list-style:none">${examples
                .map(
                  (e) =>
                    `<li style="margin:0 0 8px"><a href="${esc(e.href)}" style="display:inline-block;border:1px solid #bfdbfe;background:#eff6ff;color:#1d4ed8;padding:8px 14px;border-radius:999px;text-decoration:none;font-size:14px;font-weight:500">${esc(e.label)} &rarr;</a></li>`
                )
                .join("")}</ul>`
            : ""
        }
        <a href="${esc(href)}" style="display:inline-block;background:#3b82f6;color:#fff;padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px;margin-top:8px">
          ${esc(button)}
        </a>${buttonHint ? `\n        <p style="margin:12px 0 0;color:#888;font-size:12px">${esc(buttonHint)}</p>` : ""}
      </div>
      <div style="padding:16px 32px;background:#f9fafb;border-top:1px solid #eee">
        <p style="margin:0;color:#999;font-size:12px">
          You are getting this because you have a PageAlert account.
          <a href="${esc(unsubscribeLink)}" style="color:#999">Unsubscribe from product updates and offers</a>
        </p>
      </div>
    </div>
  </div>
</body>
</html>`;
    const exampleLines = examples.map((e) => `- ${e.label}: ${e.href}`).join("\n");
    const text = `${paragraphs.join("\n\n")}${exampleLines ? `\n\n${exampleLines}` : ""}

${button}${buttonHint ? ` (${buttonHint.replace(/\.$/, "")})` : ""}:
${href}

You are getting this because you have a PageAlert account.
Unsubscribe from product updates and offers: ${unsubscribeLink}`;
    return { html, text };
  };
}

const smsAlerts: Announcement = {
  subject: "PageAlert can now text you",
  render: announcementEmail({
    heading: "Text message alerts",
    paragraphs: [
      "PageAlert can now send you a text message the moment a monitor finds a match.",
      "A text reaches you faster than an email, which helps when stock sells out in minutes.",
      "Texts come with every paid plan.",
    ],
    button: "Turn on text alerts",
    buttonHint: "Settings, then Notifications, then SMS.",
    href: `${APP_URL}/dashboard/settings?tab=notifications#sms`,
  }),
};

/** Opens the new-monitor sheet on Find a product with this search typed in. */
function findHref(product: string): string {
  return `${APP_URL}/dashboard?find=${encodeURIComponent(product)}`;
}

/** This week's sign-ups are mid-onboarding and hear about Find a product there. */
const PAST_ONBOARDING_DAYS = 7;

const findAProduct: Announcement = {
  subject: "New in PageAlert: find a product by name",
  audience: { monitors: "some", minAccountAgeDays: PAST_ONBOARDING_DAYS },
  render: announcementEmail({
    heading: "Find a product",
    paragraphs: [
      "You no longer need a link to watch a product. Type its name, and PageAlert finds the shops that sell it.",
      "Tick the shops you want to watch. We tell you when the price drops or it comes back in stock.",
      "It's still in beta, so reply to this email if anything looks off.",
    ],
    button: "Try it now",
    href: `${APP_URL}/dashboard?new=1`,
  }),
};

/**
 * For people who signed up and never made a monitor. Finding the right page
 * to watch was the hard step, and Find a product removes it, so the examples
 * each open a search that is one click from running.
 */
const findAProductFirstMonitor: Announcement = {
  subject: "Watch a product without hunting for the link",
  audience: { monitors: "none", minAccountAgeDays: PAST_ONBOARDING_DAYS },
  render: announcementEmail({
    heading: "Just type what you want",
    paragraphs: [
      "You signed up to PageAlert but never set up a monitor. Fair enough: finding the right page to watch was the fiddly part.",
      "Now you can skip it. Type a product name, PageAlert finds the shops that sell it, and you tick the ones to watch. We tell you when the price drops or it comes back in stock.",
      "Pick one to try. Each opens with the search ready to go:",
    ],
    examples: [
      { label: "Nintendo Switch 2", href: findHref("Nintendo Switch 2") },
      { label: "AirPods Pro 2", href: findHref("AirPods Pro 2") },
      { label: "Dyson V15 Detect", href: findHref("Dyson V15 Detect") },
      { label: "Steam Deck OLED", href: findHref("Steam Deck OLED") },
    ],
    button: "Search for something else",
    buttonHint: "Or reply with what you're after, and we'll set it up for you.",
    href: `${APP_URL}/dashboard?new=1`,
  }),
};

/**
 * The day Free moves to 6-hourly checks, as the email says it, for example
 * "Monday 11 January 2027". Set it before sending: while it is null the
 * announcement refuses to run, dry runs included.
 */
export const FREE_PLAN_6H_FROM = null as string | null;

/** Written as James. The prices are typed in, and a test holds them to lib/plans.ts. */
export function freePlan6h(from: string | null): Announcement {
  return {
    subject: "Free plan checks are moving to every 6 hours",
    // No minimum account age: the change reaches this week's sign-ups too.
    audience: { freeOnly: true },
    render: (unsubscribeLink) => {
      if (!from) throw new Error("Set FREE_PLAN_6H_FROM in announcements.ts before running this announcement");
      return announcementEmail({
        heading: "A change to the free plan",
        paragraphs: [
          "Hi there,",
          `James here — I build and run PageAlert. From ${from}, monitors on the free plan will check every 6 hours instead of every hour.`,
          "The reason is cost. Every check runs a real browser, and that costs real money. The free plan can't keep hourly checks going.",
          "You don't need to do anything. Any monitor you have on hourly checks moves to every 6 hours automatically. Nothing else changes — you still get 3 monitors, with email, push and Telegram alerts on every one.",
          "If you need faster checks, a Sprint pass is a one-off $4 for 30 days and Pro is $9 a month. Both check every 15 minutes.",
          "Thanks for using PageAlert, it's much appreciated. If this causes you a problem, reply to this email and it comes straight to me.",
          "Cheers,\nJames",
        ],
        button: "See the plans",
        href: `${APP_URL}/pricing`,
      })(unsubscribeLink);
    },
  };
}

const ANNOUNCEMENTS: Record<string, Announcement> = {
  "sms-alerts-2026-10": smsAlerts,
  "find-a-product-2026-11": findAProduct,
  "find-a-product-first-monitor-2026-11": findAProductFirstMonitor,
  "free-plan-6h-2026-12": freePlan6h(FREE_PLAN_6H_FROM),
};

const recipientValidator = v.object({ userId: v.string(), email: v.string() });
type Recipient = { userId: string; email: string };

/**
 * Everyone in `users` who has not opted out and has no live row for this key.
 * Failed rows are eligible again. `pending` counts rows a run claimed and never
 * settled, which a rerun skips; a dry run reports them so they are not
 * mistaken for sent.
 */
async function eligible(
  ctx: QueryCtx,
  key: string,
  users: Recipient[]
): Promise<{ out: Recipient[]; pending: number }> {
  const audience = ANNOUNCEMENTS[key]?.audience;
  const wanted = audience?.monitors;
  const out: Recipient[] = [];
  let pending = 0;
  for (const user of users) {
    if ((await isOptedOut(ctx, user.userId, "updates")) || (await isBanned(ctx, user.userId))) continue;
    if (audience?.freeOnly) {
      const tier = await ctx.db
        .query("userTiers")
        .withIndex("by_userId", (q) => q.eq("userId", user.userId))
        .unique();
      if (effectiveTier(tier) !== "free") continue;
    }
    if (wanted) {
      // monitorCreations outlives a deleted monitor, so someone who tried it once still counts as started.
      const created = await ctx.db
        .query("monitorCreations")
        .withIndex("by_userId_createdAt", (q) => q.eq("userId", user.userId))
        .first();
      if ((created !== null) !== (wanted === "some")) continue;
    }
    const prior = await ctx.db
      .query("announcementSends")
      .withIndex("by_key_userId", (q) => q.eq("key", key).eq("userId", user.userId))
      .first();
    if (prior?.status === "pending") pending++;
    if (prior && prior.status !== "failed") continue;
    out.push(user);
  }
  return { out, pending };
}

/**
 * Eligible users, busiest first: most active monitors, then the most recent
 * match. People near the Free monitor limit are the likeliest to upgrade.
 */
type Ranked = Recipient & { activeMonitors: number; lastMatchAt: number };

export const rankEligible = internalQuery({
  args: { key: v.string(), users: v.array(recipientValidator) },
  handler: async (ctx, { key, users }): Promise<{ ranked: Ranked[]; pending: number }> => {
    const { out, pending } = await eligible(ctx, key, users);
    const ranked: Ranked[] = [];
    for (const user of out) {
      const monitors = await ctx.db
        .query("monitors")
        .withIndex("by_userId_status", (q) => q.eq("userId", user.userId).eq("status", "active"))
        .collect();
      const lastMatchAt = Math.max(0, ...monitors.map((m) => m.lastMatchAt ?? 0));
      ranked.push({ ...user, activeMonitors: monitors.length, lastMatchAt });
    }
    return { ranked, pending };
  },
});

export const countEligible = internalQuery({
  args: { key: v.string(), users: v.array(recipientValidator) },
  handler: async (ctx, { key, users }) => {
    const { out, pending } = await eligible(ctx, key, users);
    return { wouldSend: out.length, pending };
  },
});

/**
 * Marks recipients as pending before anything is sent. A crash between this
 * and the send leaves a pending row that a rerun skips: a missed email is
 * recoverable by hand, a duplicate one is not.
 */
export const claim = internalMutation({
  args: { key: v.string(), users: v.array(recipientValidator) },
  handler: async (ctx, { key, users }) => {
    const { out: toSend } = await eligible(ctx, key, users);
    const now = Date.now();
    for (const user of toSend) {
      const prior = await ctx.db
        .query("announcementSends")
        .withIndex("by_key_userId", (q) => q.eq("key", key).eq("userId", user.userId))
        .first();
      if (prior) await ctx.db.patch(prior._id, { status: "pending", error: undefined, updatedAt: now });
      else await ctx.db.insert("announcementSends", { key, userId: user.userId, status: "pending", updatedAt: now });
    }
    return toSend;
  },
});

export const settle = internalMutation({
  args: {
    key: v.string(),
    userIds: v.array(v.string()),
    status: v.union(v.literal("sent"), v.literal("failed"), v.literal("pending")),
    error: v.optional(v.string()),
  },
  handler: async (ctx, { key, userIds, status, error }) => {
    const now = Date.now();
    for (const userId of userIds) {
      const row = await ctx.db
        .query("announcementSends")
        .withIndex("by_key_userId", (q) => q.eq("key", key).eq("userId", userId))
        .first();
      if (row) await ctx.db.patch(row._id, { status, error, updatedAt: now });
    }
  },
});

type Totals = { sent: number; failed: number; unsure: number };

type Outcome =
  | { kind: "accepted"; ids: { id?: string }[] }
  // Resend answered 4xx: it did not take the batch, so sending it again is safe.
  | { kind: "rejected"; error: string }
  // Timeout, network error or 5xx: Resend may have accepted the batch before
  // the answer was lost. Resending could double-send, so the rows stay pending
  // and a rerun skips them. A missed email is recoverable by hand; a second
  // copy is not.
  | { kind: "unsure"; error: string };

async function buildEmail(announcement: Announcement, recipient: Recipient, replyTo: string) {
  const link = await unsubscribeUrl(recipient.userId, "updates");
  const { html, text } = announcement.render(link);
  return {
    from: HELLO_FROM_EMAIL,
    to: [recipient.email],
    reply_to: replyTo,
    subject: announcement.subject,
    html,
    text,
    headers: unsubscribeHeaders(link),
  };
}

/** Same announcement and same people give the same key, so Resend collapses a repeat of the call within 24 hours. */
async function idempotencyKey(key: string, userIds: string[]): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(userIds.join(",")));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  return `announcement/${key}/${hex}`;
}

async function postBatch(
  payload: Awaited<ReturnType<typeof buildEmail>>[],
  apiKey: string,
  idempotency?: string
): Promise<Outcome> {
  try {
    const res = await fetch("https://api.resend.com/emails/batch", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        ...(idempotency ? { "Idempotency-Key": idempotency } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(RESEND_TIMEOUT),
    });
    if (res.ok) {
      const body = (await res.json().catch(() => ({}))) as { data?: { id?: string }[] };
      return { kind: "accepted", ids: body.data ?? [] };
    }
    const error = `Resend ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`;
    return { kind: res.status >= 400 && res.status < 500 ? "rejected" : "unsure", error };
  } catch (e) {
    return { kind: "unsure", error: e instanceof Error ? e.message : String(e) };
  }
}

async function sendBatch(
  ctx: ActionCtx,
  key: string,
  announcement: Announcement,
  batch: Recipient[],
  apiKey: string,
  replyTo: string
): Promise<Totals> {
  const payload = await Promise.all(batch.map((r) => buildEmail(announcement, r, replyTo)));
  const userIds = batch.map((r) => r.userId);
  const outcome = await postBatch(payload, apiKey, await idempotencyKey(key, userIds));

  const error = outcome.kind === "accepted" ? undefined : outcome.error;
  const status = outcome.kind === "accepted" ? "sent" : outcome.kind === "rejected" ? "failed" : "pending";
  await ctx.runMutation(internal.announcements.settle, { key, userIds, status, error });
  await ctx.runMutation(internal.emailEvents.recordSends, {
    kind: `announcement:${key}`,
    sends: batch.map((r, i) => ({ to: r.email, resendId: outcome.kind === "accepted" ? outcome.ids[i]?.id : undefined })),
    ok: !error,
    error,
  });
  if (error) console.error(`[announcements] ${key} batch ${status}:`, error);

  const n = batch.length;
  return { sent: status === "sent" ? n : 0, failed: status === "failed" ? n : 0, unsure: status === "pending" ? n : 0 };
}

async function sendTest(announcement: Announcement, email: string, ctx: ActionCtx, apiKey: string, replyTo: string) {
  const user: { _id: string } | null = await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: "user",
    where: [{ field: "email", operator: "eq", value: email.toLowerCase() }],
  });
  if (!user) throw new Error(`No user with email ${email}`);
  const payload = [await buildEmail(announcement, { userId: String(user._id), email: email.toLowerCase() }, replyTo)];
  const outcome = await postBatch(payload, apiKey);
  if (outcome.kind !== "accepted") throw new Error(outcome.error);
  return { testSent: true, to: email.toLowerCase() };
}

/** Claims these users, sends to the ones still unclaimed, then waits out the batch spacing. */
async function claimAndSend(
  ctx: ActionCtx,
  key: string,
  announcement: Announcement,
  users: Recipient[],
  apiKey: string,
  replyTo: string,
  totals: Totals
): Promise<void> {
  const batch = await ctx.runMutation(internal.announcements.claim, { key, users });
  if (batch.length === 0) return;
  const result = await sendBatch(ctx, key, announcement, batch, apiKey, replyTo);
  totals.sent += result.sent;
  totals.failed += result.failed;
  totals.unsure += result.unsure;
  await new Promise((resolve) => setTimeout(resolve, BATCH_SPACING_MS));
}

/** Verified users old enough for this announcement. Opt-outs, tiers and past sends are eligible()'s job. */
function reachable(page: Record<string, unknown>[], announcement: Announcement, now: number): Recipient[] {
  const minAgeDays = announcement.audience?.minAccountAgeDays;
  // An account with no readable sign-up time is treated as old enough.
  const oldEnough = (createdAt: unknown): boolean =>
    minAgeDays === undefined || typeof createdAt !== "number" || now - createdAt >= minAgeDays * DAY_MS;
  // Better Auth takes emailVerified from the provider for Google and GitHub
  // sign-ups, so requiring it also keeps typo'd password sign-ups out.
  return page
    .filter((u) => u.emailVerified === true && typeof u.email === "string" && u.email.length > 0)
    .filter((u) => oldEnough(u.createdAt))
    .map((u) => ({ userId: String(u._id), email: String(u.email) }));
}

/**
 * Ranks everyone eligible, then sends to the top `limit`. Already-sent rows
 * drop out of eligible(), so the next run reaches the next busiest people.
 * Every user is ranked in one run; fine at today's few hundred accounts.
 */
async function sendBusiestFirst(
  ctx: ActionCtx,
  key: string,
  announcement: Announcement,
  limit: number,
  dryRun: boolean,
  apiKey: string | undefined,
  replyTo: string | undefined
) {
  const now = Date.now();
  const ranked: Ranked[] = [];
  let pending = 0;
  let cursor: string | null = null;
  for (;;) {
    const page: PaginationResult<Record<string, unknown>> = await ctx.runQuery(
      components.betterAuth.adapter.findMany,
      { model: "user", paginationOpts: { numItems: ANNOUNCEMENT_BATCH_SIZE, cursor } }
    );
    const users = reachable(page.page, announcement, now);
    const result = await ctx.runQuery(internal.announcements.rankEligible, { key, users });
    ranked.push(...result.ranked);
    pending += result.pending;
    if (page.isDone) break;
    cursor = page.continueCursor;
  }
  ranked.sort((a, b) => b.activeMonitors - a.activeMonitors || b.lastMatchAt - a.lastMatchAt);
  const chosen: Recipient[] = ranked.slice(0, limit).map(({ userId, email }) => ({ userId, email }));

  if (dryRun) {
    const counts = { wouldSend: chosen.length, eligible: ranked.length, pending };
    console.log(`[announcements] ${key} dry run, limit ${limit}`, counts);
    return { dryRun, ...counts };
  }

  const totals: Totals = { sent: 0, failed: 0, unsure: 0 };
  for (let i = 0; i < chosen.length; i += ANNOUNCEMENT_BATCH_SIZE) {
    await claimAndSend(ctx, key, announcement, chosen.slice(i, i + ANNOUNCEMENT_BATCH_SIZE), apiKey!, replyTo!, totals);
  }
  console.log(`[announcements] ${key} done, limit ${limit}`, totals);
  return { dryRun, ...totals, continued: false };
}

export const send = internalAction({
  args: {
    key: v.string(),
    dryRun: v.optional(v.boolean()),
    // Sends the real email to this one address, whatever dryRun says, and records nothing.
    testTo: v.optional(v.string()),
    cursor: v.optional(v.union(v.string(), v.null())),
    // Send to only this many people, busiest first, so a list can go out over several days.
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const dryRun = args.dryRun ?? true;
    const announcement = ANNOUNCEMENTS[args.key];
    if (!announcement) throw new Error(`Unknown announcement "${args.key}"`);
    if (args.limit !== undefined) {
      if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > MAX_SEND_LIMIT) {
        throw new Error(`limit must be a whole number from 1 to ${MAX_SEND_LIMIT}`);
      }
      if (args.cursor != null) throw new Error("A limited run ranks everyone, so it takes no cursor");
    }

    const apiKey = process.env.RESEND_API_KEY;
    // hello@ is send-only, so replies need somewhere real to land
    const replyTo = process.env.ADMIN_EMAIL;
    const sending = !dryRun || args.testTo !== undefined;
    if (sending && (!apiKey || !replyTo)) throw new Error("RESEND_API_KEY and ADMIN_EMAIL must be set");
    // Signed and rendered up front, dry runs included: a missing secret or an
    // email that cannot render, found after rows are claimed, would strand
    // those users as pending, and a dry run that skipped this would report a
    // healthy count for a run that cannot work.
    announcement.render(await unsubscribeUrl("preflight", "updates"));

    if (args.testTo !== undefined) return sendTest(announcement, args.testTo, ctx, apiKey!, replyTo!);

    if (args.limit !== undefined) return sendBusiestFirst(ctx, args.key, announcement, args.limit, dryRun, apiKey, replyTo);

    const started = Date.now();
    let cursor = args.cursor ?? null;
    let wouldSend = 0;
    let pending = 0;
    const totals: Totals = { sent: 0, failed: 0, unsure: 0 };

    for (;;) {
      const page: PaginationResult<Record<string, unknown>> = await ctx.runQuery(
        components.betterAuth.adapter.findMany,
        { model: "user", paginationOpts: { numItems: ANNOUNCEMENT_BATCH_SIZE, cursor } }
      );
      const users = reachable(page.page, announcement, started);

      if (dryRun) {
        const counts = await ctx.runQuery(internal.announcements.countEligible, { key: args.key, users });
        wouldSend += counts.wouldSend;
        pending += counts.pending;
      } else {
        await claimAndSend(ctx, args.key, announcement, users, apiKey!, replyTo!, totals);
      }

      if (page.isDone) break;
      cursor = page.continueCursor;

      if (!dryRun && Date.now() - started > RUN_BUDGET_MS) {
        await ctx.scheduler.runAfter(0, internal.announcements.send, { key: args.key, dryRun: false, cursor });
        console.log(`[announcements] ${args.key} continuing in a new run`, totals);
        return { dryRun, ...totals, continued: true };
      }
    }

    console.log(`[announcements] ${args.key} done`, dryRun ? { wouldSend, pending } : totals);
    return dryRun ? { dryRun, wouldSend, pending } : { dryRun, ...totals, continued: false };
  },
});
