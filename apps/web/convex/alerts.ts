import { itemIdentity } from "@prowl/shared";
import type { ActionCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { alertLink, rateLink, type LinkChannel } from "./alertLinks";
import { mintToken, webUrl } from "./shared";

/** Items an alert names and links. The email lists the most. */
const MAX_ALERT_ITEMS = 5;

/**
 * The link to the page, or to one item. Undefined where that item has no link.
 * `rate` asks if the match was good. Email only: anyone in a channel could vote.
 */
export type AlertLinks = {
  page: string;
  item: (index: number) => string | undefined;
  rate?: { good: string; bad: string };
};

/**
 * Which channels an alert goes out on. No list means every channel, except
 * texts. Those are opt-in per monitor: every monitor made before the field
 * existed has no list, so the shared rule would start texting for all of
 * them the moment a user verified a number.
 */
export function alertChannels(notificationChannels: string[] | undefined) {
  return {
    shouldSend: (channel: string) => !notificationChannels || notificationChannels.includes(channel),
    shouldSendSms: notificationChannels?.includes("sms") === true,
    hasAnyChannel: !notificationChannels || notificationChannels.length > 0,
  };
}

/**
 * One alert, worded for each channel. The channel senders take different
 * arguments, so each target gets a function that makes its own call.
 */
export type AlertMessages = {
  /** Sent to PostHog as `alert_sent`'s type. */
  type: "match" | "stock" | "price";
  title: string;
  inAppMessage: string;
  pushBody: string;
  /** What was found, in the order the messages list it. */
  items?: Record<string, unknown>[];
  email: (to: string, links: AlertLinks) => Promise<unknown>;
  telegram: (chatId: string, links: AlertLinks) => Promise<unknown>;
  discord: (webhookUrl: string, links: AlertLinks) => Promise<unknown>;
  /** Left out where an alert has never been texted. */
  sms?: (phone: string) => Promise<unknown>;
};

/**
 * Store the alert so its links can go through us. If that fails the links go
 * straight to the shop: a lost click must never cost anyone an alert.
 */
async function storeAlert(ctx: ActionCtx, monitor: Doc<"monitors">, alert: AlertMessages) {
  const items = (alert.items ?? []).slice(0, MAX_ALERT_ITEMS).map((i) => {
    const url = webUrl(i.url);
    return { key: itemIdentity(i), title: String(i.title ?? i.name ?? "Item"), ...(url ? { url } : {}), ...(typeof i.matchScore === "number" ? { matchScore: i.matchScore } : {}) };
  });
  let tokens: { token: string; rateToken: string } | null = null;
  try {
    const minted = { token: mintToken(), rateToken: mintToken() };
    await ctx.runMutation(internal.alertLinks.store, { ...minted, monitorId: monitor._id, type: alert.type, items });
    tokens = minted;
  } catch (e) {
    console.error(`[alerts] could not store the alert for ${monitor._id}:`, e instanceof Error ? e.message : e);
  }
  return (via: LinkChannel): AlertLinks => ({
    page: tokens ? alertLink(tokens.token, via) : monitor.url,
    ...(tokens && via === "email" && items.length > 0
      ? { rate: { good: rateLink(tokens.rateToken, "good"), bad: rateLink(tokens.rateToken, "bad") } }
      : {}),
    item: (index) => {
      const url = items[index]?.url;
      return url && tokens ? alertLink(tokens.token, via, index) : url;
    },
  });
}

/**
 * Send one alert on every channel the monitor allows. The caller has already
 * checked mute. A failing channel is logged and skipped, so one bad webhook
 * cannot stop the rest. `alert_sent` is counted only if a channel delivered.
 */
export async function deliverAlert(ctx: ActionCtx, monitor: Doc<"monitors">, alert: AlertMessages): Promise<void> {
  const { shouldSend, shouldSendSms, hasAnyChannel } = alertChannels(monitor.notificationChannels);
  if (!hasAnyChannel) return;
  const linksFor = await storeAlert(ctx, monitor, alert);
  let delivered = false;
  const told: string[] = [];
  const logFailure = (channel: string) => (e: unknown) =>
    console.error(`[alerts] ${alert.type} ${channel} failed for ${monitor._id}:`, e instanceof Error ? e.message : e);
  const send = (channel: string, attempt: Promise<unknown>) =>
    attempt.then((sent) => {
      delivered = true;
      // A sender returns false when it held the message back.
      if (channel !== "in-app" && sent !== false) told.push(channel);
    }, logFailure(channel));
  const setting = (channel: "telegram" | "discord" | "sms") =>
    ctx.runQuery(internal.scheduler.getNotificationSetting, { userId: monitor.userId, channel });

  await send("in-app", ctx.runMutation(internal.userNotifications.create, {
    userId: monitor.userId,
    monitorId: monitor._id,
    channel: "in_app",
    title: alert.title,
    message: alert.inAppMessage,
  }));

  if (shouldSend("push")) {
    await send("push", ctx.runAction(internal.push.sendToUser, {
      userId: monitor.userId,
      monitorId: monitor._id,
      title: alert.title,
      body: alert.pushBody,
      kind: alert.type,
    }));
  }

  if (shouldSend("email") && monitor.userEmail) {
    await send("email", alert.email(monitor.userEmail, linksFor("email")));
  }

  if (shouldSend("telegram")) {
    const telegram = await setting("telegram");
    if (telegram?.enabled && telegram.target) await send("telegram", alert.telegram(telegram.target, linksFor("telegram")));
  }

  if (shouldSend("discord")) {
    const discord = await setting("discord");
    if (discord?.enabled && discord.target) await send("discord", alert.discord(discord.target, linksFor("discord")));
  }

  // The allowance check lives inside sms.ts, so a refusal there is silent by
  // design — the other channels have already gone.
  if (alert.sms && shouldSendSms) {
    const sms = await setting("sms");
    if (sms?.enabled && sms.target) await send("sms", alert.sms(sms.target));
  }

  if (told.length > 0) {
    await ctx.runMutation(internal.timeline.noteTold, { monitorId: monitor._id, type: alert.type, channels: told }).catch(logFailure("timeline"));
  }

  if (!delivered) return;
  await ctx.scheduler.runAfter(0, internal.analytics.capture, {
    distinctId: monitor.userId,
    event: "alert_sent",
    properties: { type: alert.type, monitor_id: monitor._id },
  });
}
