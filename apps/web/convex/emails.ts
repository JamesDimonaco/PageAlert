import { v, type Infer } from "convex/values";
import { formatMinorUnits, toMinorUnits } from "@prowl/shared";
import { internalAction, type ActionCtx } from "./_generated/server";
import { components, internal } from "./_generated/api";
import { emailUnconfirmed } from "./account";
import { MATCH_CONFIDENCE_LABEL, MATCH_SCORE_THRESHOLD, esc, matchConfidence } from "./shared";
import { unsubscribeHeaders, unsubscribeUrl } from "./unsubscribe";

export const FROM_EMAIL = "PageAlert <alerts@pagealert.io>";
// Onboarding/welcome emails come from a separate address so users can
// mentally distinguish marketing from the actual notifications they
// signed up for. Resend / DNS for hello@ is set up by James as part of
// PROWL-038 Phase 4.
export const HELLO_FROM_EMAIL = "PageAlert <hello@pagealert.io>";
export const APP_URL = process.env.SITE_URL ?? "https://pagealert.io";
export const RESEND_TIMEOUT = 10_000;

/** HTML-escape untrusted strings to prevent injection */

/** Blank-line-separated plain text → escaped `<p>` paragraphs, single newlines as `<br>`, bare URLs linked. */
export function textToHtmlParagraphs(text: string, paragraphStyle?: string): string {
  const styleAttr = paragraphStyle ? ` style="${paragraphStyle}"` : "";
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p${styleAttr}>${esc(p).replace(/\n/g, "<br>").replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>')}</p>`)
    .join("");
}

/** A judged score as a readable band. Raw numbers are not calibrated enough to show alone. */
function confidenceNote(score: number): string {
  const label = MATCH_CONFIDENCE_LABEL[matchConfidence(score)];
  const colour = score >= 85 ? "#047857" : score >= MATCH_SCORE_THRESHOLD ? "#b45309" : "#6b7280";
  return `<span style="color:${colour};font-size:12px;margin-left:6px">${label}</span>`;
}

function safeHostname(url: string): string {
  try { return new URL(url).hostname; } catch { return url; }
}

/** Validate URL for use in href attributes — block dangerous schemes */
function safeHref(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
  } catch { /* invalid URL */ }
  return "#";
}

/**
 * The one place an email leaves for a user's own account. An address nobody
 * has confirmed gets only the emails marked `toUnconfirmed`, because the rest
 * can carry text a stranger wrote. Every send is recorded in
 * `emailSends` with the id Resend hands back, which is what the delivery
 * webhook later matches on — without the row a bounce is invisible.
 *
 * Callers swallow failures by default; `throwOnError` is for the onboarding
 * queue, which needs the throw to mark its row failed.
 */
export async function send(
  ctx: ActionCtx,
  opts: {
    to: string;
    subject: string;
    html: string;
    text: string;
    kind: string;
    from?: string;
    userId?: string;
    monitorId?: string;
    throwOnError?: boolean;
    headers?: Record<string, string>;
    replyTo?: string;
    toUnconfirmed?: boolean;
  }
): Promise<boolean> {
  const { to, subject, html, text, kind, from = FROM_EMAIL, userId, monitorId, throwOnError, headers, replyTo, toUnconfirmed } = opts;
  if (!toUnconfirmed) {
    const user = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", operator: "eq", value: to.toLowerCase() }],
    });
    const accountGone = !user && monitorId && !(await ctx.runQuery(internal.account.monitorOwnerIsLive, { monitorId }));
    if (emailUnconfirmed(user) || accountGone) {
      console.log("[email] held, address not confirmed or account gone:", kind, monitorId ?? userId ?? "");
      if (throwOnError) throw new Error(`${kind} email held: address not confirmed or account gone`);
      return false;
    }
  }
  const record = (ok: boolean, resendId?: string, error?: string) =>
    ctx
      .runMutation(internal.emailEvents.recordSend, { to, kind, userId, monitorId, resendId, ok, error })
      .catch((e) => console.error("[email] could not record send:", e));

  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.error("[email] RESEND_API_KEY not configured, skipping", kind);
    await record(false, undefined, "RESEND_API_KEY not configured");
    // Throwing matters here: without it the onboarding queue marks the row
    // sent, and a missing or badly rotated key silently burns the backlog.
    if (throwOnError) throw new Error(`${kind} email failed: RESEND_API_KEY not configured`);
    return false;
  }

  let res: Response;
  try {
    res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ from, to: [to], subject, html, text, headers, reply_to: replyTo }),
      signal: AbortSignal.timeout(RESEND_TIMEOUT),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[email] send failed:", kind, monitorId ?? userId ?? "", msg);
    await record(false, undefined, msg);
    if (throwOnError) throw e;
    return false;
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    console.error("[email] Resend API error:", res.status, kind, monitorId ?? userId ?? "", detail);
    await record(false, undefined, `Resend ${res.status}: ${detail.slice(0, 200)}`);
    if (throwOnError) throw new Error(`${kind} email failed: ${res.status}`);
    return false;
  }

  const data = (await res.json().catch(() => ({}))) as { id?: string };
  await record(true, data.id);
  console.log("[email] sent", kind, monitorId ?? userId ?? "", "resend_id:", data.id ?? "-");
  return true;
}

/** " — £1,449.00", or the bare number when the shop's currency is unknown: a wrong symbol is a wrong price. */
function priceText(match: Record<string, unknown>): string {
  const amount = match.price == null ? NaN : Number(match.price);
  if (!Number.isFinite(amount)) return "";
  const currency = typeof match.currency === "string" ? match.currency.toUpperCase() : "";
  const minor = toMinorUnits(amount, currency);
  return ` — ${(minor !== null && formatMinorUnits(minor, currency)) || amount.toLocaleString("en-US")}`;
}

/** Send a match alert email */
export const sendMatchAlert = internalAction({
  args: {
    to: v.string(),
    monitorName: v.string(),
    monitorId: v.string(),
    /** The page the monitor watches. Shown, not linked. */
    url: v.string(),
    /**
     * Opens that page. Goes through /go, as each match's own url does.
     * Optional because a check that began before a deploy calls without it.
     */
    openUrl: v.optional(v.string()),
    /** The "Good match?" links. */
    rate: v.optional(v.object({ good: v.string(), bad: v.string() })),
    matchCount: v.number(),
    matches: v.array(v.any()),
    totalItems: v.number(),
    /** Set when stock was asked for and some matches did not show it. See stockNotShownNote. */
    stockNote: v.optional(v.string()),
    /** The owner's user id when they are on Free: adds the Sprint pass offer. */
    offerSprintTo: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<boolean> => {
    const safeName = esc(args.monitorName);
    const sprintUrl = `${APP_URL}/dashboard/settings?tab=billing&from=match_email`;
    const sprintPitch = "Free checks every 6 hours, and restocks can sell out in minutes. A $4 Sprint pass checks every 15 minutes for 30 days, with no subscription.";
    const safeHost = esc(safeHostname(args.url));

    // Use the first matched item's URL if available, otherwise fall back to the monitor URL
    const firstItemUrl = args.matches.find((m: Record<string, unknown>) => typeof m.url === "string" && m.url.length > 0)?.url as string | undefined;
    const viewOnSiteUrl = firstItemUrl ?? args.openUrl ?? args.url;

    const matchList = args.matches
      .slice(0, 5)
      .map((m: Record<string, unknown>) => {
        const name = esc(String(m.title ?? m.name ?? "Item"));
        const title = typeof m.url === "string" ? `<a href="${esc(safeHref(m.url))}" style="color:#4f46e5;text-decoration:none">${name}</a>` : name;
        const price = esc(priceText(m));
        const score = typeof m.matchScore === "number" ? confidenceNote(m.matchScore) : "";
        const reason = typeof m.matchReason === "string" && m.matchReason
          ? `<div style="color:#666;font-size:12px;margin-top:2px">${esc(m.matchReason)}</div>`
          : "";
        return `<li style="padding:8px 0;border-bottom:1px solid #eee">${title}${price}${score}${reason}</li>`;
      })
      .join("");
    const itemsText = args.totalItems > 0 ? ` out of ${args.totalItems} items` : "";
    const summaryText = `Your monitor found <strong>${args.matchCount} new match${args.matchCount !== 1 ? "es" : ""}</strong>${itemsText} on ${safeHost}.`;

    const moreText = args.matchCount > 5 ? `<p style="color:#666;font-size:14px">+${args.matchCount - 5} more new matches</p>` : "";

    const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">
  <div style="max-width:560px;margin:0 auto;padding:40px 20px">
    <div style="background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.1)">
      <div style="background:#4f46e5;padding:24px 32px">
        <h1 style="margin:0;color:#fff;font-size:20px;font-weight:600">Match Found!</h1>
        <p style="margin:4px 0 0;color:rgba(255,255,255,0.8);font-size:14px">${safeName}</p>
      </div>
      <div style="padding:32px">
        <p style="margin:0 0 16px;color:#333;font-size:16px">
          ${summaryText}
        </p>
        ${matchList ? `<ul style="list-style:none;padding:0;margin:0 0 16px">${matchList}</ul>` : ""}
        ${moreText}
        ${args.stockNote ? `<p style="color:#b45309;font-size:14px">${esc(args.stockNote)}</p>` : ""}
        <div style="margin-top:24px">
          <a href="${esc(safeHref(viewOnSiteUrl))}" style="display:inline-block;background:#4f46e5;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:500;font-size:14px;margin-right:8px">View on site</a>
          <a href="${APP_URL}/dashboard/monitors/${args.monitorId}" style="display:inline-block;background:#f4f4f5;color:#333;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:500;font-size:14px">View in PageAlert</a>
        </div>
        ${args.rate ? `<p style="margin:24px 0 0;color:#666;font-size:14px">Was this a good match? <a href="${esc(args.rate.good)}" style="color:#4f46e5;font-weight:500">Yes</a> &nbsp;·&nbsp; <a href="${esc(args.rate.bad)}" style="color:#4f46e5;font-weight:500">No</a></p>` : ""}
        ${args.offerSprintTo ? `<p style="margin:24px 0 0;color:#666;font-size:14px">${sprintPitch} <a href="${esc(sprintUrl)}" style="color:#4f46e5;font-weight:500">Get a Sprint pass</a></p>` : ""}
      </div>
      <div style="padding:16px 32px;background:#f9fafb;border-top:1px solid #eee">
        <p style="margin:0;color:#999;font-size:12px">
          You're receiving this because you have an active monitor on PageAlert.
          <a href="${APP_URL}/dashboard/settings" style="color:#999">Manage notifications</a>
        </p>
      </div>
    </div>
  </div>
</body>
</html>`;

    const plainItemsText = args.totalItems > 0 ? ` out of ${args.totalItems} items` : "";
    const plainMatches = args.matches
      .slice(0, 5)
      .map((m: Record<string, unknown>) => {
        const price = priceText(m);
        const band = typeof m.matchScore === "number" ? ` [${MATCH_CONFIDENCE_LABEL[matchConfidence(m.matchScore)]}]` : "";
        return `• ${String(m.title ?? m.name ?? "Item")}${price}${band}`;
      })
      .join("\n");
    const text = `Match Found — ${args.monitorName}\n\nYour monitor found ${args.matchCount} new match${args.matchCount !== 1 ? "es" : ""}${plainItemsText} on ${safeHostname(args.url)}.\n\n${plainMatches}\n${args.matchCount > 5 ? `+${args.matchCount - 5} more` : ""}${args.stockNote ? `\n${args.stockNote}` : ""}\n\nView on site: ${viewOnSiteUrl}\nView in PageAlert: ${APP_URL}/dashboard/monitors/${args.monitorId}${args.rate ? `\n\nWas this a good match?\nYes: ${args.rate.good}\nNo: ${args.rate.bad}` : ""}${args.offerSprintTo ? `\n\n${sprintPitch}\nGet a Sprint pass: ${sprintUrl}` : ""}`;

    const sent = await send(ctx, {
      to: args.to,
      subject: `Match found: ${args.monitorName}`,
      html,
      text,
      kind: "match",
      monitorId: args.monitorId,
    });
    if (sent && args.offerSprintTo) {
      await ctx.scheduler.runAfter(0, internal.analytics.capture, {
        distinctId: args.offerSprintTo,
        event: "upgrade_prompt_shown",
        properties: { placement: "match_email", current_tier: "free", target_plan: "sprint" },
      });
    }
    return sent;
  },
});

/** The two emails an unconfirmed address can get. Neither carries anything the sign-up typed. */
function renderAccountEmail(email: { heading: string; body: string; button: string; url: string; footer: string }) {
  const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">
  <div style="max-width:560px;margin:0 auto;padding:40px 20px">
    <div style="background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.1)">
      <div style="background:#4f46e5;padding:24px 32px">
        <h1 style="margin:0;color:#fff;font-size:20px;font-weight:600">${email.heading}</h1>
      </div>
      <div style="padding:32px">
        <p style="margin:0 0 24px;color:#333;font-size:16px">${email.body}</p>
        <a href="${esc(email.url)}" style="display:inline-block;background:#4f46e5;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:500;font-size:14px">${email.button}</a>
      </div>
      <div style="padding:16px 32px;background:#f9fafb;border-top:1px solid #eee">
        <p style="margin:0;color:#999;font-size:12px">${email.footer}</p>
      </div>
    </div>
  </div>
</body>
</html>`;
  return { html, text: `${email.heading}\n\n${email.body}\n\n${email.button}: ${email.url}\n\n${email.footer}` };
}

/*
 * Both links carry the token in the fragment, as resumeUrl does, which keeps
 * it out of request logs.
 */

export const sendConfirmEmail = internalAction({
  args: { to: v.string(), token: v.string() },
  handler: async (ctx, { to, token }) => {
    await send(ctx, {
      to,
      subject: "Confirm your email for PageAlert",
      ...renderAccountEmail({
        heading: "Confirm your email",
        body: "Someone signed up to PageAlert with this address. If it was you, confirm it and we'll start sending your alerts here.",
        button: "Confirm email",
        url: `${APP_URL}/verify-email#${token}`,
        footer: "The link works for 24 hours. If you didn't sign up, ignore this email and we won't send you alerts.",
      }),
      kind: "confirm-email",
      toUnconfirmed: true,
    });
  },
});

export const sendPasswordReset = internalAction({
  args: { to: v.string(), token: v.string() },
  handler: async (ctx, { to, token }) => {
    await send(ctx, {
      to,
      subject: "Reset your PageAlert password",
      ...renderAccountEmail({
        heading: "Reset your password",
        body: "Choose a new password for your PageAlert account. This signs you out everywhere else.",
        button: "Choose a new password",
        url: `${APP_URL}/reset-password#${token}`,
        footer: "The link works once, for 1 hour. If you didn't ask for it, ignore this email. Your password hasn't changed.",
      }),
      kind: "reset-password",
      toUnconfirmed: true,
    });
  },
});

/** A stock or price change on a watched product */
export const sendProductAlert = internalAction({
  args: {
    to: v.string(),
    monitorName: v.string(),
    monitorId: v.string(),
    url: v.string(),
    productTitle: v.string(),
    kind: v.union(v.literal("stock"), v.literal("price")),
    headline: v.string(),
    message: v.string(),
  },
  handler: async (ctx, args): Promise<boolean> => {
    const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">
  <div style="max-width:560px;margin:0 auto;padding:40px 20px">
    <div style="background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.1)">
      <div style="background:#047857;padding:24px 32px">
        <h1 style="margin:0;color:#fff;font-size:20px;font-weight:600">${esc(args.headline)}</h1>
        <p style="margin:4px 0 0;color:rgba(255,255,255,0.8);font-size:14px">${esc(args.monitorName)}</p>
      </div>
      <div style="padding:32px">
        <p style="margin:0 0 24px;color:#333;font-size:16px">${esc(args.message)}</p>
        <a href="${safeHref(args.url)}" style="display:inline-block;background:#047857;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:500;font-size:14px;margin-right:8px">View on site</a>
        <a href="${APP_URL}/dashboard/monitors/${args.monitorId}" style="display:inline-block;background:#f4f4f5;color:#333;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:500;font-size:14px">View in PageAlert</a>
      </div>
      <div style="padding:16px 32px;background:#f9fafb;border-top:1px solid #eee">
        <p style="margin:0;color:#999;font-size:12px">
          You're receiving this because you asked to hear about this product's ${args.kind}.
          <a href="${APP_URL}/dashboard/settings" style="color:#999">Manage notifications</a>
        </p>
      </div>
    </div>
  </div>
</body>
</html>`;

    return send(ctx, {
      to: args.to,
      subject: `${args.headline}: ${args.productTitle}`,
      html,
      text: `${args.headline} — ${args.monitorName}\n\n${args.message}\n\nView on site: ${args.url}\nView in PageAlert: ${APP_URL}/dashboard/monitors/${args.monitorId}`,
      kind: args.kind,
      monitorId: args.monitorId,
    });
  },
});

/**
 * The first page read for a monitor whose first scan failed. Without it
 * the person who was told "we'll keep trying" never learns that we did.
 */
export const sendFirstReadAlert = internalAction({
  args: {
    to: v.string(),
    userId: v.string(),
    monitorName: v.string(),
    monitorId: v.string(),
    url: v.string(),
    matchCount: v.number(),
  },
  handler: async (ctx, args) => {
    const safeName = esc(args.monitorName);
    const safeHost = esc(safeHostname(args.url));
    const found =
      args.matchCount > 0
        ? `${args.matchCount} ${args.matchCount === 1 ? "entry matches" : "entries match"} what you asked for already.`
        : "Nothing matches what you asked for yet. We'll email you when something does.";

    const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">
  <div style="max-width:560px;margin:0 auto;padding:40px 20px">
    <div style="background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.1)">
      <div style="background:#4f46e5;padding:24px 32px">
        <h1 style="margin:0;color:#fff;font-size:20px;font-weight:600">Your monitor is working</h1>
        <p style="margin:4px 0 0;color:rgba(255,255,255,0.8);font-size:14px">${safeName}</p>
      </div>
      <div style="padding:32px">
        <p style="margin:0 0 16px;color:#333;font-size:16px">
          <a href="${safeHref(args.url)}" style="color:#4f46e5;text-decoration:none">${safeHost}</a>
          could not be read on our first look, but we have now read it. Your monitor is running.
        </p>
        <p style="margin:0 0 24px;color:#333;font-size:16px">${found}</p>
        <a href="${APP_URL}/dashboard/monitors/${args.monitorId}" style="display:inline-block;background:#4f46e5;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:500;font-size:14px">See what we found</a>
      </div>
      <div style="padding:16px 32px;background:#f9fafb;border-top:1px solid #eee">
        <p style="margin:0;color:#999;font-size:12px"><a href="${APP_URL}/dashboard/settings" style="color:#999">Manage notifications</a></p>
      </div>
    </div>
  </div>
</body>
</html>`;

    await send(ctx, {
      to: args.to,
      subject: `${args.monitorName} is working: we read ${safeHostname(args.url)}`,
      html,
      text: `Your monitor is working — ${args.monitorName}\n\n${safeHostname(args.url)} could not be read on our first look, but we have now read it. Your monitor is running.\n\n${found}\n\nSee what we found: ${APP_URL}/dashboard/monitors/${args.monitorId}`,
      kind: "first-read",
      userId: args.userId,
      monitorId: args.monitorId,
    });
  },
});

/** Send an error alert email */
export const sendErrorAlert = internalAction({
  args: {
    to: v.string(),
    monitorName: v.string(),
    monitorId: v.string(),
    url: v.string(),
    error: v.string(),
  },
  handler: async (ctx, args) => {
    const safeName = esc(args.monitorName);
    const safeHost = esc(safeHostname(args.url));
    const safeError = esc(args.error);

    const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">
  <div style="max-width:560px;margin:0 auto;padding:40px 20px">
    <div style="background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.1)">
      <div style="background:#ef4444;padding:24px 32px">
        <h1 style="margin:0;color:#fff;font-size:20px;font-weight:600">Monitor Error</h1>
        <p style="margin:4px 0 0;color:rgba(255,255,255,0.8);font-size:14px">${safeName}</p>
      </div>
      <div style="padding:32px">
        <p style="margin:0 0 16px;color:#333;font-size:16px">
          Your monitor for <a href="${safeHref(args.url)}" style="color:#4f46e5;text-decoration:none">${safeHost}</a>
          has stopped working after multiple retries.
        </p>
        <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:16px;margin-bottom:24px">
          <p style="margin:0;color:#991b1b;font-size:14px">${safeError}</p>
        </div>
        <a href="${APP_URL}/dashboard/monitors/${args.monitorId}" style="display:inline-block;background:#ef4444;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:500;font-size:14px">Check Monitor</a>
      </div>
      <div style="padding:16px 32px;background:#f9fafb;border-top:1px solid #eee">
        <p style="margin:0;color:#999;font-size:12px"><a href="${APP_URL}/dashboard/settings" style="color:#999">Manage notifications</a></p>
      </div>
    </div>
  </div>
</body>
</html>`;

    await send(ctx, {
      to: args.to,
      subject: `Monitor error: ${args.monitorName}`,
      html,
      text: `Monitor Error — ${args.monitorName}\n\n${args.error}\n\nCheck your monitor: ${APP_URL}/dashboard/monitors/${args.monitorId}`,
      kind: "error",
      monitorId: args.monitorId,
    });
  },
});

/**
 * A monitor has stopped being checked for good — the site blocks automated
 * access even through the proxy. Distinct from sendErrorAlert, whose copy
 * promises further retries that will never come for a parked monitor.
 */
export const sendMonitorStoppedAlert = internalAction({
  args: {
    to: v.string(),
    monitorName: v.string(),
    monitorId: v.string(),
    url: v.string(),
    /** Why checks stopped, from the park in scheduler.ts. */
    reason: v.string(),
    telegramConnected: v.boolean(),
    /** The page may be a product other shops sell: see convertibleToProduct. */
    offerStores: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const safeName = esc(args.monitorName);
    const safeHost = esc(safeHostname(args.url));
    const safeReason = esc(args.reason);
    const monitorHref = `${APP_URL}/dashboard/monitors/${args.monitorId}`;
    const storesHref = `${monitorHref}?find=1`;
    const otherPageHref = `${APP_URL}/dashboard?clone=${args.monitorId}&paste=1`;
    // Mail to the sending address reaches nobody.
    const replyTo = process.env.ADMIN_EMAIL;
    const buttonStyle = "display:inline-block;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:500;font-size:14px";

    const telegramNudge = args.telegramConnected
      ? ""
      : `<div style="padding:16px 32px;background:#f5f3ff;border-top:1px solid #ede9fe">
        <p style="margin:0;color:#5b21b6;font-size:13px">
          Want alerts the moment they happen? <a href="${APP_URL}/dashboard/settings?tab=notifications" style="color:#4f46e5;font-weight:500">Connect Telegram</a> and we'll message you on your phone.
        </p>
      </div>`;

    const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">
  <div style="max-width:560px;margin:0 auto;padding:40px 20px">
    <div style="background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.1)">
      <div style="background:#f59e0b;padding:24px 32px">
        <h1 style="margin:0;color:#fff;font-size:20px;font-weight:600">Checks stopped</h1>
        <p style="margin:4px 0 0;color:rgba(255,255,255,0.85);font-size:14px">${safeName}</p>
      </div>
      <div style="padding:32px">
        <p style="margin:0 0 16px;color:#333;font-size:16px">
          We've stopped checking <a href="${safeHref(args.url)}" style="color:#4f46e5;text-decoration:none">${safeHost}</a>.
          ${safeReason}
        </p>
        <p style="margin:0 0 24px;color:#555;font-size:14px">
          You won't get any more alerts for this monitor until you start it again. If the site has
          changed, or you have a different URL to try, hit Retry.
        </p>
        ${args.offerStores ? `<p style="margin:0 0 16px;color:#333;font-size:14px">Is it something you can buy? We can look for other shops that sell it.</p>
        <a href="${storesHref}" style="${buttonStyle};background:#4f46e5;color:#fff;margin:0 8px 8px 0">Find other stores</a>` : ""}
        <a href="${monitorHref}" style="${buttonStyle};${args.offerStores ? "border:1px solid #d4d4d8;color:#333" : "background:#4f46e5;color:#fff"}">Retry this monitor</a>
        <p style="margin:24px 0 0;color:#555;font-size:14px">
          A different page on the same site sometimes works. <a href="${otherPageHref}" style="color:#4f46e5">Try another page</a>.${replyTo ? " Or reply to this email and we'll take a look." : ""}
        </p>
      </div>
      ${telegramNudge}
      <div style="padding:16px 32px;background:#f9fafb;border-top:1px solid #eee">
        <p style="margin:0;color:#999;font-size:12px"><a href="${APP_URL}/dashboard/settings" style="color:#999">Manage notifications</a></p>
      </div>
    </div>
  </div>
</body>
</html>`;

    const textNudge = args.telegramConnected
      ? ""
      : `\n\nWant alerts the moment they happen? Connect Telegram: ${APP_URL}/dashboard/settings?tab=notifications`;

    await send(ctx, {
      to: args.to,
      subject: `Checks stopped: ${args.monitorName}`,
      html,
      text: `Checks stopped — ${args.monitorName}\n\nWe've stopped checking ${safeHostname(args.url)}. ${args.reason}\n\nYou won't get any more alerts for this monitor until you start it again.${args.offerStores ? `\n\nIs it something you can buy? Find other stores: ${storesHref}` : ""}\n\nRetry: ${monitorHref}\n\nA different page on the same site sometimes works. Try another page: ${otherPageHref}${replyTo ? "\n\nOr reply to this email and we'll take a look." : ""}${textNudge}`,
      replyTo,
      kind: "monitor-stopped",
      monitorId: args.monitorId,
    });
  },
});

/**
 * Day 0 onboarding (welcome) email.
 *
 * The body hands the user one worked example (refurbished Mac Mini M4
 * Pro on Apple Canada's refurb store) plus a "Try this monitor" deep-link
 * that opens the create-monitor sheet pre-populated. The deep-link
 * handler lives in app/(dashboard)/dashboard/page.tsx — see PROWL-038
 * Phase 4e.
 *
 * The processor that triggers this is internally gated by
 * ONBOARDING_EMAILS_ENABLED, so this won't auto-send until James
 * approves the template.
 */
export const sendOnboardingDay0 = internalAction({
  args: { to: v.string(), userId: v.string() },
  handler: async (ctx, args) => {
    // The "try this monitor" deep-link. Apple's refurbished Mac Mini
    // page has volatile stock — items appear and sell out fast, which
    // makes it a perfect, relatable monitoring use case. Currently
    // only ~1 base model is listed; M4 Pro models come and go in waves.
    const tryUrl = "https://www.apple.com/ca/shop/refurbished/mac/mac-mini";
    const tryPrompt = "Mac Mini M4 Pro under $1,500";
    const tryHref = `${APP_URL}/dashboard?try=${encodeURIComponent(tryUrl)}&prompt=${encodeURIComponent(tryPrompt)}`;
    const dashboardHref = `${APP_URL}/dashboard`;
    const unsubscribeLink = await unsubscribeUrl(args.userId, "tips");

    const subject = "Welcome to PageAlert — let's set up your first monitor";

    const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0a0a0b">
  <div style="max-width:560px;margin:0 auto;padding:40px 20px">
    <div style="background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.1)">
      <div style="background:#3b82f6;padding:24px 32px">
        <h1 style="margin:0;color:#fff;font-size:20px;font-weight:600">Welcome to PageAlert</h1>
      </div>
      <div style="padding:32px;line-height:1.55">
        <p style="margin:0 0 16px;color:#0a0a0b;font-size:16px">
          You're in. Thanks for signing up.
        </p>
        <p style="margin:0 0 24px;color:#444;font-size:15px">
          PageAlert watches any web page using AI &mdash; just paste a URL and describe what you're looking for in plain English. We'll check the page on a schedule and notify you the moment your conditions are met. No CSS selectors, no scraping code, no maintenance.
        </p>

        <div style="background:#f4f6fb;border-left:3px solid #3b82f6;padding:16px 20px;border-radius:6px;margin:0 0 28px">
          <p style="margin:0 0 8px;color:#0a0a0b;font-size:14px;font-weight:600">Here's something people are already doing</p>
          <p style="margin:0;color:#444;font-size:14px">
            Apple sells refurbished Macs at a solid discount &mdash; verified, with warranty, same as new. The catch is stock comes and goes fast, especially for popular configs like the Mac Mini M4 Pro. A few of our users have PageAlert watching the refurb page so they get a heads up the moment one appears at their price.
          </p>
        </div>

        <p style="margin:0 0 16px;color:#0a0a0b;font-size:15px;font-weight:600">
          Try this exact monitor &mdash; one click:
        </p>
        <a href="${safeHref(tryHref)}" style="display:inline-block;background:#3b82f6;color:#fff;padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:15px">
          Try this monitor &rarr;
        </a>
        <p style="margin:12px 0 0;color:#888;font-size:12px">
          Opens the create-monitor screen with the URL and prompt pre-filled. Edit anything before you scan.
        </p>

        <div style="margin-top:32px;padding-top:24px;border-top:1px solid #eee">
          <p style="margin:0 0 8px;color:#444;font-size:14px">Want to start from scratch instead?</p>
          <a href="${safeHref(dashboardHref)}" style="color:#3b82f6;text-decoration:none;font-weight:500;font-size:14px">
            Open your dashboard &rarr;
          </a>
        </div>
      </div>
      <div style="padding:16px 32px;background:#f9fafb;border-top:1px solid #eee">
        <p style="margin:0;color:#999;font-size:12px">
          PageAlert &mdash; AI-powered website monitoring. <a href="${APP_URL}" style="color:#999">pagealert.io</a>
          &middot; <a href="${esc(unsubscribeLink)}" style="color:#999">Unsubscribe from tips</a>
        </p>
      </div>
    </div>
  </div>
</body>
</html>`;

    const text = `Welcome to PageAlert!

You're in. Thanks for signing up.

PageAlert watches any web page using AI — just paste a URL and describe what you're looking for in plain English. We'll check the page on a schedule and notify you the moment your conditions are met.

Here's something people are already doing:
Apple sells refurbished Macs at a solid discount — verified, with warranty, same as new. The catch is stock comes and goes fast, especially for popular configs like the Mac Mini M4 Pro. A few of our users have PageAlert watching the refurb page so they get a heads up the moment one appears at their price.

Try this exact monitor in one click:
${tryHref}

Or start from scratch:
${dashboardHref}

— PageAlert
${APP_URL}

Unsubscribe from tips: ${unsubscribeLink}`;

    // Unlike the notification senders, this one rethrows so processDueEmails
    // can mark the queue row failed with the error message.
    await send(ctx, {
      to: args.to,
      subject,
      html,
      text,
      kind: "onboarding-day0",
      from: HELLO_FROM_EMAIL,
      userId: args.userId,
      throwOnError: true,
      headers: unsubscribeHeaders(unsubscribeLink),
    });
  },
});

// ---- Onboarding follow-ups (day 1, 3, 7) ----

type Idea = { title: string; body: string; url: string; prompt: string };

type FollowUp = {
  subject: string;
  heading: string;
  paragraphs: string[];
  ideas: Idea[];
  closing: string;
};

const FOLLOW_UPS: Record<"day1" | "day3" | "day7", FollowUp> = {
  day1: {
    subject: "Need a hand with your first monitor?",
    heading: "Your first monitor takes a minute",
    paragraphs: [
      "You have a PageAlert account but haven't set up a monitor yet.",
      "It takes three steps. Paste the link to a page. Say what you're waiting for, in your own words. Pick how we tell you.",
      "Not sure what to watch? Start with this one and change it to suit you.",
    ],
    ideas: [
      {
        title: "A sold-out gadget back in stock",
        body: "Raspberry Pi boards sell out fast. This page tracks stock at shops in many countries, and PageAlert tells you when one appears.",
        url: "https://rpilocator.com/",
        prompt: "A Raspberry Pi 5 in stock",
      },
    ],
    closing: "Stuck on a page? Reply to this email with the link and what you want to know. We'll help you set it up.",
  },
  day3: {
    subject: "3 things people watch with PageAlert",
    heading: "3 ideas for your next monitor",
    paragraphs: ["These are the kinds of monitors people set up most. Each button opens one ready to go. Change anything before you scan."],
    ideas: [
      {
        title: "A big discount",
        body: "Watch an outlet or sale page and hear when something you like is marked down far enough.",
        url: "https://outlet.arcteryx.com/us/en/c/mens",
        prompt: "Any jacket at least 40% off",
      },
      {
        title: "Something back in stock",
        body: "Sold out? Watch the page and get told when the one you want can be bought again.",
        url: "https://www.apple.com/shop/refurbished/mac",
        prompt: "A MacBook Air with 16GB memory",
      },
      {
        title: "New job posts",
        body: "Point PageAlert at a careers page and hear about matching roles before they fill up.",
        url: "https://news.ycombinator.com/jobs",
        prompt: "New roles that mention remote",
      },
    ],
    closing: "Each check reads the page the way a person would, so there are no settings to tune.",
  },
  day7: {
    subject: "3 more ideas for PageAlert",
    heading: "3 more ideas",
    paragraphs: ["A week in, here are three monitors people don't think of at first."],
    ideas: [
      {
        title: "A new software release",
        body: "Get told when a project ships a new stable version, and skip the betas.",
        url: "https://github.com/vercel/next.js/releases",
        prompt: "A new stable release, not a canary",
      },
      {
        title: "News from a company you follow",
        body: "Watch a newsroom or blog and hear when it posts about the thing you care about.",
        url: "https://www.anthropic.com/news",
        prompt: "A new Claude model is announced",
      },
      {
        title: "Big game sales",
        body: "Hear when a store's sale page lists games at a deep discount. Prices show in your own currency.",
        url: "https://store.steampowered.com/specials",
        prompt: "Games at least 75% off",
      },
    ],
    closing: "Got an idea we haven't thought of? Reply and tell us what you'd like to watch.",
  },
};

function tryHref(idea: Idea): string {
  return `${APP_URL}/dashboard?try=${encodeURIComponent(idea.url)}&prompt=${encodeURIComponent(idea.prompt)}`;
}

function renderFollowUp(email: FollowUp, unsubscribeLink: string): { html: string; text: string } {
  const ideasHtml = email.ideas
    .map(
      (idea) => `
        <div style="background:#f4f6fb;border-left:3px solid #3b82f6;padding:16px 20px;border-radius:6px;margin:0 0 16px">
          <p style="margin:0 0 6px;color:#0a0a0b;font-size:15px;font-weight:600">${esc(idea.title)}</p>
          <p style="margin:0 0 12px;color:#444;font-size:14px">${esc(idea.body)}</p>
          <a href="${esc(safeHref(tryHref(idea)))}" style="display:inline-block;background:#3b82f6;color:#fff;padding:10px 20px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px">Try this monitor &rarr;</a>
        </div>`
    )
    .join("");
  const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0a0a0b">
  <div style="max-width:560px;margin:0 auto;padding:40px 20px">
    <div style="background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.1)">
      <div style="background:#3b82f6;padding:24px 32px">
        <h1 style="margin:0;color:#fff;font-size:20px;font-weight:600">${esc(email.heading)}</h1>
      </div>
      <div style="padding:32px;line-height:1.55">
        ${email.paragraphs.map((p) => `<p style="margin:0 0 16px;color:#444;font-size:15px">${esc(p)}</p>`).join("\n        ")}
        ${ideasHtml}
        <p style="margin:24px 0 0;color:#444;font-size:14px">${esc(email.closing)}</p>
      </div>
      <div style="padding:16px 32px;background:#f9fafb;border-top:1px solid #eee">
        <p style="margin:0;color:#999;font-size:12px">
          PageAlert &mdash; AI-powered website monitoring. <a href="${APP_URL}" style="color:#999">pagealert.io</a>
          &middot; <a href="${esc(unsubscribeLink)}" style="color:#999">Unsubscribe from tips</a>
        </p>
      </div>
    </div>
  </div>
</body>
</html>`;
  const text = [
    email.heading,
    ...email.paragraphs,
    ...email.ideas.map((idea) => `${idea.title}\n${idea.body}\nTry this monitor: ${tryHref(idea)}`),
    email.closing,
    `— PageAlert\n${APP_URL}`,
    `Unsubscribe from tips: ${unsubscribeLink}`,
  ].join("\n\n");
  return { html, text };
}

export const sendOnboardingFollowUp = internalAction({
  args: {
    to: v.string(),
    userId: v.string(),
    step: v.union(v.literal("day1"), v.literal("day3"), v.literal("day7")),
  },
  handler: async (ctx, { to, userId, step }) => {
    const email = FOLLOW_UPS[step];
    // hello@ is send-only, and these emails invite a reply.
    const replyTo = process.env.ADMIN_EMAIL;
    if (!replyTo) throw new Error("ADMIN_EMAIL not configured");
    const unsubscribeLink = await unsubscribeUrl(userId, "tips");
    const { html, text } = renderFollowUp(email, unsubscribeLink);
    await send(ctx, {
      to,
      subject: email.subject,
      html,
      text,
      kind: `onboarding-${step}`,
      from: HELLO_FROM_EMAIL,
      replyTo,
      userId,
      throwOnError: true,
      headers: unsubscribeHeaders(unsubscribeLink),
    });
  },
});

// ---- Win-back ----

const winbackFacts = v.union(
  v.object({ variant: v.literal("broken"), firstName: v.string(), monitorName: v.string(), url: v.string() }),
  v.object({
    variant: v.literal("paused"),
    firstName: v.string(),
    monitorName: v.string(),
    url: v.string(),
    autoPaused: v.boolean(),
    resumeToken: v.optional(v.string()),
  }),
  v.object({ variant: v.literal("none"), firstName: v.string() })
);

/** Written as James, so plain text: a personal note, not a newsletter. */
function winbackCopy(facts: Infer<typeof winbackFacts>): { subject: string; body: string } {
  const hi = facts.firstName ? `Hi ${facts.firstName},` : "Hi,";
  const dashboard = `${APP_URL}/dashboard`;
  if (facts.variant === "broken") {
    const site = safeHostname(facts.url);
    return {
      subject: `${facts.monitorName} on ${site} never worked`,
      body: `${hi}

Quick one. Your monitor ${facts.monitorName} on ${site} isn't doing its job. Either the site blocked us, or we couldn't make sense of the page. That's on me, and I'm sorry you set it up and got nothing back.

Some sites block anything that looks like a bot, and I can't get round that. Others just need a different page or a bit of tweaking.

If you reply with what you were trying to watch, I'll take a look myself. Or try another page here: ${dashboard}`,
    };
  }
  if (facts.variant === "paused") {
    const site = safeHostname(facts.url);
    const why = facts.autoPaused
      ? " We pause monitors when nobody's been in for a while, so we're not checking pages no one cares about."
      : "";
    const restart = facts.resumeToken
      ? `One click restarts it, no login needed: ${resumeUrl(facts.resumeToken)}`
      : `You can restart it from your dashboard: ${dashboard}`;
    return {
      subject: `your ${site} monitor is paused`,
      body: `${hi}

Your monitor ${facts.monitorName} on ${site} is paused.${why}

Nothing's been deleted. ${restart}

I'd rather know than guess, so an honest reply would be really helpful. Was it useful? Did it alert you at the right moment, or too late, or too often? What would make it worth keeping on?

Even "it was a bit meh" is a good answer.`,
    };
  }
  return {
    subject: "what did you want to watch?",
    body: `${hi}

You signed up to PageAlert a while back but didn't set a monitor going. No bother — I'm just curious what you had in mind.

Most people use it for a restock, a price drop on something specific, or a new job post on a careers page. Paste a link, say what you're waiting for in plain words, and it tells you when it happens.

If you reply with the link and what you're after, I'll set it up for you. Or have a go yourself: ${dashboard}`,
  };
}

export const sendWinback = internalAction({
  args: { to: v.string(), userId: v.string(), facts: winbackFacts },
  handler: async (ctx, { to, userId, facts }) => {
    const replyTo = process.env.ADMIN_EMAIL;
    if (!replyTo) throw new Error("ADMIN_EMAIL not configured");
    const unsubscribeLink = await unsubscribeUrl(userId, "tips");
    const { subject, body } = winbackCopy(facts);
    const text = `${body}\n\nCheers,\nJames\n\n--\nUnsubscribe from tips: ${unsubscribeLink}`;
    const html = `${textToHtmlParagraphs(`${body}\n\nCheers,\nJames`)}<p style="color:#999;font-size:12px"><a href="${esc(unsubscribeLink)}" style="color:#999">Unsubscribe from tips</a></p>`;
    await send(ctx, {
      to,
      subject,
      html,
      text,
      kind: `winback-${facts.variant}`,
      from: "James from PageAlert <hello@pagealert.io>",
      replyTo,
      userId,
      throwOnError: true,
      headers: unsubscribeHeaders(unsubscribeLink),
    });
  },
});

// ---- Inactivity auto-pause ----

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/**
 * A day as "12 June 2026". Written out rather than left to
 * toLocaleDateString so the format cannot depend on whatever locale data the
 * runtime happens to carry — and DMY, per house convention.
 */
export function formatDay(ts: number): string {
  const d = new Date(ts);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/**
 * The one-click restart link from the pause email. No login, no signature —
 * see inactivity.ts.
 *
 * The token rides in the fragment, not the query string. A fragment is never
 * sent to the server, so it stays out of request logs, out of Next's
 * searchParams, and out of the pageview URL PostHog captures — the resume page
 * strips it from the address bar, but the provider builds that URL from the
 * params it captured at render, well before any strip could run.
 */
export function resumeUrl(token: string): string {
  return `${APP_URL}/resume#${encodeURIComponent(token)}`;
}

/**
 * We have stopped checking one or more of this user's monitors because they
 * have not been back. One email per user per run, each monitor with its own
 * restart link.
 */
export const sendInactivityPaused = internalAction({
  args: {
    to: v.string(),
    userId: v.string(),
    /** When we last saw them, for the "you haven't been back since" line. */
    lastSeenAt: v.number(),
    monitors: v.array(v.object({
      id: v.string(),
      name: v.string(),
      url: v.string(),
      token: v.string(),
      /** When it last matched, if that was after we last saw them. */
      matchedSinceSeenAt: v.optional(v.number()),
    })),
  },
  handler: async (ctx, args) => {
    const { monitors } = args;
    if (monitors.length === 0) return;
    const single = monitors.length === 1;
    const since = formatDay(args.lastSeenAt);

    const cards = monitors
      .map((m) => {
        // Only said where it is true. Deliberately the match date rather than a
        // count of notifications: error and "checks stopped" notices share that
        // table, so counting them would promise alerts we never sent.
        const alertLine =
          m.matchedSinceSeenAt !== undefined
            ? `<p style="margin:0 0 16px;color:#555;font-size:14px">It found something on ${formatDay(m.matchedSinceSeenAt)}, after you were last here.</p>`
            : "";
        return `
      <div style="border-top:1px solid #eee;padding:24px 32px">
        <p style="margin:0 0 8px;color:#111;font-size:16px;font-weight:600">${esc(m.name)}</p>
        <p style="margin:0 0 16px;color:#333;font-size:15px">
          We've stopped checking <a href="${safeHref(m.url)}" style="color:#4f46e5;text-decoration:none">${esc(safeHostname(m.url))}</a>.
        </p>
        ${alertLine}
        <a href="${resumeUrl(m.token)}" style="display:inline-block;background:#4f46e5;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:500;font-size:14px">Restart this monitor</a>
      </div>`;
      })
      .join("");

    const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">
  <div style="max-width:560px;margin:0 auto;padding:40px 20px">
    <div style="background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.1)">
      <div style="background:#f59e0b;padding:24px 32px">
        <h1 style="margin:0;color:#fff;font-size:20px;font-weight:600">${single ? "Monitor paused" : `${monitors.length} monitors paused`}</h1>
      </div>
      <div style="padding:32px 32px 0">
        <p style="margin:0 0 16px;color:#333;font-size:16px">
          You haven't been back to PageAlert since ${since}, so we've paused ${single ? "your monitor" : "these monitors"}.
          Nothing is deleted. Press the button and ${single ? "it picks" : "they pick"} up where ${single ? "it" : "they"} left off, no need to sign in.
        </p>
      </div>
      ${cards}
      <div style="padding:24px 32px;border-top:1px solid #eee">
        <p style="margin:0;color:#555;font-size:14px">If you're done with ${single ? "it" : "them"}, there's nothing to do.</p>
      </div>
      <div style="padding:16px 32px;background:#f9fafb;border-top:1px solid #eee">
        <p style="margin:0;color:#999;font-size:12px"><a href="${APP_URL}/dashboard" style="color:#999">Open your dashboard</a></p>
      </div>
    </div>
  </div>
</body>
</html>`;

    const textCards = monitors
      .map((m) => {
        const alertLine = m.matchedSinceSeenAt !== undefined ? `\nIt found something on ${formatDay(m.matchedSinceSeenAt)}, after you were last here.` : "";
        return `${m.name} — ${safeHostname(m.url)}${alertLine}\nRestart: ${resumeUrl(m.token)}`;
      })
      .join("\n\n");

    await send(ctx, {
      to: args.to,
      subject: single ? `We paused ${monitors[0]!.name}` : `We paused ${monitors.length} of your monitors`,
      html,
      text:
        `You haven't been back to PageAlert since ${since}, so we've paused ${single ? "your monitor" : "these monitors"}. ` +
        `Nothing is deleted — the link below picks up where it left off, no need to sign in.\n\n${textCards}\n\n` +
        `If you're done with ${single ? "it" : "them"}, there's nothing to do.`,
      kind: "inactivity-paused",
      userId: args.userId,
      monitorId: single ? monitors[0]!.id : undefined,
    });
  },
});
