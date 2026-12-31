/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as account from "../account.js";
import type * as admin from "../admin.js";
import type * as adminEmails from "../adminEmails.js";
import type * as adminMonitors from "../adminMonitors.js";
import type * as alertLinks from "../alertLinks.js";
import type * as alerts from "../alerts.js";
import type * as analytics from "../analytics.js";
import type * as announcements from "../announcements.js";
import type * as apiKeys from "../apiKeys.js";
import type * as backfill from "../backfill.js";
import type * as connectedApps from "../connectedApps.js";
import type * as contact from "../contact.js";
import type * as crons from "../crons.js";
import type * as discord from "../discord.js";
import type * as emailEvents from "../emailEvents.js";
import type * as emails from "../emails.js";
import type * as feedback from "../feedback.js";
import type * as folders from "../folders.js";
import type * as http from "../http.js";
import type * as inactivity from "../inactivity.js";
import type * as logs from "../logs.js";
import type * as mcp from "../mcp.js";
import type * as monitorChannels from "../monitorChannels.js";
import type * as monitorGroups from "../monitorGroups.js";
import type * as monitors from "../monitors.js";
import type * as notificationSettings from "../notificationSettings.js";
import type * as notifications from "../notifications.js";
import type * as onboarding from "../onboarding.js";
import type * as pictures from "../pictures.js";
import type * as priceWatch from "../priceWatch.js";
import type * as productSearch from "../productSearch.js";
import type * as pulse from "../pulse.js";
import type * as push from "../push.js";
import type * as pushSubscriptions from "../pushSubscriptions.js";
import type * as rateLimits from "../rateLimits.js";
import type * as reviews from "../reviews.js";
import type * as scheduler from "../scheduler.js";
import type * as shared from "../shared.js";
import type * as sms from "../sms.js";
import type * as telegram from "../telegram.js";
import type * as telegramWebhook from "../telegramWebhook.js";
import type * as tiers from "../tiers.js";
import type * as timeline from "../timeline.js";
import type * as unsubscribe from "../unsubscribe.js";
import type * as userNotifications from "../userNotifications.js";
import type * as whatsNew from "../whatsNew.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  account: typeof account;
  admin: typeof admin;
  adminEmails: typeof adminEmails;
  adminMonitors: typeof adminMonitors;
  alertLinks: typeof alertLinks;
  alerts: typeof alerts;
  analytics: typeof analytics;
  announcements: typeof announcements;
  apiKeys: typeof apiKeys;
  backfill: typeof backfill;
  connectedApps: typeof connectedApps;
  contact: typeof contact;
  crons: typeof crons;
  discord: typeof discord;
  emailEvents: typeof emailEvents;
  emails: typeof emails;
  feedback: typeof feedback;
  folders: typeof folders;
  http: typeof http;
  inactivity: typeof inactivity;
  logs: typeof logs;
  mcp: typeof mcp;
  monitorChannels: typeof monitorChannels;
  monitorGroups: typeof monitorGroups;
  monitors: typeof monitors;
  notificationSettings: typeof notificationSettings;
  notifications: typeof notifications;
  onboarding: typeof onboarding;
  pictures: typeof pictures;
  priceWatch: typeof priceWatch;
  productSearch: typeof productSearch;
  pulse: typeof pulse;
  push: typeof push;
  pushSubscriptions: typeof pushSubscriptions;
  rateLimits: typeof rateLimits;
  reviews: typeof reviews;
  scheduler: typeof scheduler;
  shared: typeof shared;
  sms: typeof sms;
  telegram: typeof telegram;
  telegramWebhook: typeof telegramWebhook;
  tiers: typeof tiers;
  timeline: typeof timeline;
  unsubscribe: typeof unsubscribe;
  userNotifications: typeof userNotifications;
  whatsNew: typeof whatsNew;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  betterAuth: import("../betterAuth/_generated/component.js").ComponentApi<"betterAuth">;
};
