import { ConvexError, v, type Infer } from "convex/values";
import { action, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  DAY_MS,
  DEFAULT_AGENT_MATCHES,
  MAX_AGENT_MATCHES,
  MAX_AGENT_MONITORS,
  SEARCH_REGIONS,
  guessAlertOn,
  isComparisonSite,
  isProductMonitor,
  itemIdentity,
  toAgentItem,
  toMinorUnits,
  type AgentItem,
  type ProductListing,
} from "@prowl/shared";
import { reserveFallback, scraperDown } from "./admin";
import { requireKeyOwner } from "./apiKeys";
import {
  claimFirstScanProxyForUser,
  createMonitorForUser,
  removeMonitorsForUser,
  saveScanErrorForUser,
  saveScanResultForUser,
  updateMonitorForUser,
} from "./monitors";
import { createFolderForUser, setMonitorFolder, setProductFolder } from "./folders";
import { addListingsForUser, createProductForUser, setPausedForUser, updateCriteriaForUser } from "./monitorGroups";
import { findListings } from "./productSearch";
import { alertOnValidator, checkIntervalValidator } from "./schema";
import { displayHost, isPausedOrPausing, matchKey, pausePending, previewUserPrefix, wantsProductAlerts } from "./shared";
import { spendScan } from "./tiers";

/**
 * What the MCP route calls, one function per tool step. Each takes the raw API
 * key and resolves the owner itself, so nothing here trusts a userId from the
 * caller.
 *
 * Errors are ConvexErrors carrying a ToolError on purpose: Convex hides a
 * plain Error's message from clients in production, and an agent told only
 * "Server Error" cannot tell a creation limit from a bad URL.
 */

export type ToolErrorCode = "blocked" | "limit_reached" | "not_found" | "invalid_url" | "failed";
/** What every MCP tool returns on failure. `retry` says whether the same call may work later. */
export type ToolError = { code: ToolErrorCode; message: string; retry: boolean };

/**
 * Sort a helper's error message into a code. The helpers are shared with the
 * web app and throw plain messages, so the message is all there is to go on.
 * Retry is true only when the message says the problem passes with time:
 * a rolling or daily limit, a service that is down "right now", or a failed
 * search that was not counted.
 */
function toolError(message: string): ToolError {
  const retry = /another in|tomorrow|right now|try again|didn't work/i.test(message);
  if (/not found/i.test(message)) return { code: "not_found", message, retry: false };
  if (/limit reached|plan allows|used all/i.test(message)) return { code: "limit_reached", message, retry };
  // Before the URL rule: "Paste a URL instead, or try again tomorrow" is advice, not a bad URL.
  if (retry) return { code: "failed", message, retry };
  if (/\burls?\b|\blinks?\b|hostname/i.test(message)) return { code: "invalid_url", message, retry: false };
  return { code: "failed", message, retry };
}

function asToolError(e: unknown): never {
  if (e instanceof ConvexError && typeof e.data === "object") throw e;
  if (e instanceof ConvexError) throw new ConvexError(toolError(String(e.data)));
  throw new ConvexError(toolError(e instanceof Error ? e.message : "Something went wrong"));
}

/** Spend one of the user's daily scans, the same ones the web app's rescans use. */
async function spendScanOrThrow(ctx: MutationCtx, userId: string): Promise<void> {
  const spend = await spendScan(ctx, userId).catch(asToolError);
  if (!spend.success) throw new ConvexError(toolError(spend.error));
}

/** Scan history rows looked through for matches. Most checks find nothing, so this is a lookback, not a page size. */
const MATCH_LOOKBACK_RESULTS = 50;

async function ownedMonitor(ctx: QueryCtx, userId: string, monitorId: string) {
  const id = ctx.db.normalizeId("monitors", monitorId);
  const monitor = id ? await ctx.db.get(id) : null;
  if (!monitor || monitor.userId !== userId) throw new ConvexError(toolError("Monitor not found"));
  return monitor;
}

type AlertOn = Infer<typeof alertOnValidator>;

/** Stock and price alerts read from the prompt, for an agent that sent none. */
function guessedAlertOn(prompt: string): AlertOn | undefined {
  const guess = guessAlertOn(prompt);
  const currency = guess.priceBelow?.currency;
  const amount = guess.priceBelow && currency ? toMinorUnits(guess.priceBelow.amount, currency) : null;
  const alertOn: AlertOn = {
    ...(guess.backInStock ? { backInStock: true } : {}),
    ...(amount !== null && currency ? { priceBelow: { amount, currency } } : guess.priceDrop ? { priceDrop: true } : {}),
  };
  return Object.keys(alertOn).length > 0 ? alertOn : undefined;
}

/** Said when stock or price alerts are on but the page reads as a listing, so they will not run. */
const NOT_A_PRODUCT_NOTE =
  "Stock and price alerts only run on a product page. This page reads as a listing, so only match alerts will fire.";

/**
 * A comparison page lists shops' offers, so stock and price alerts never run
 * on it. They are refused rather than saved, or list_monitors would show
 * alerts that never fire.
 */
const COMPARISON_PAGE_ALERTS =
  "This is a price comparison page, so stock and price alerts can't run on it. " +
  "Put the target in the prompt instead, e.g. 'lowest in-stock price under $300'.";

function isoOrNull(time: number | undefined): string | null {
  return time === undefined ? null : new Date(time).toISOString();
}

/** A monitor as list_monitors and update_monitor show it. */
function agentMonitor(m: Doc<"monitors">, folder: string | null) {
  return {
    id: m._id,
    name: m.name,
    url: m.url,
    shop: displayHost(m.url),
    prompt: m.prompt,
    status: m.status,
    checkInterval: m.checkInterval,
    alertOn: m.alertOn ?? null,
    productId: m.groupId ?? null,
    lastCheckedAt: isoOrNull(m.lastCheckedAt),
    matchCount: m.matchCount,
    // checkCount counts successful checks only, so zero means we have never
    // once read this page.
    neverSucceeded: (m.checkCount ?? 0) === 0,
    folder,
  };
}

/** A product's listings are filed with the product. */
async function folderNameOf(ctx: QueryCtx, m: Doc<"monitors">): Promise<string | null> {
  const folderId = m.groupId ? (await ctx.db.get(m.groupId))?.folderId : m.folderId;
  return folderId ? ((await ctx.db.get(folderId))?.name ?? null) : null;
}

export const listMonitors = query({
  args: { apiKey: v.string() },
  handler: async (ctx, { apiKey }) => {
    const { userId } = await requireKeyOwner(ctx, apiKey);
    const monitors = await ctx.db
      .query("monitors")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .order("desc")
      .take(MAX_AGENT_MONITORS);
    const folders = await ctx.db.query("folders").withIndex("by_userId", (q) => q.eq("userId", userId)).collect();
    const folderName = new Map(folders.map((f) => [f._id, f.name]));
    const products = await ctx.db.query("monitorGroups").withIndex("by_userId", (q) => q.eq("userId", userId)).collect();
    const productFolder = new Map(products.map((p) => [p._id, p.folderId]));
    return monitors.map((m) => {
      const folderId = m.groupId ? productFolder.get(m.groupId) : m.folderId;
      return agentMonitor(m, (folderId && folderName.get(folderId)) ?? null);
    });
  },
});

async function ownedProduct(ctx: QueryCtx, userId: string, productId: string) {
  const id = ctx.db.normalizeId("monitorGroups", productId);
  const product = id ? await ctx.db.get(id) : null;
  if (!product || product.userId !== userId) throw new ConvexError(toolError("Product not found"));
  return product;
}

/** A product and what each of its watched shop pages last read. */
export const getProduct = query({
  args: { apiKey: v.string(), productId: v.string() },
  handler: async (ctx, { apiKey, productId }) => {
    const { userId } = await requireKeyOwner(ctx, apiKey);
    return agentProduct(ctx, await ownedProduct(ctx, userId, productId));
  },
});

/** The windows a listing's price range is given over, the longest last. */
const PRICE_WINDOWS = [
  ["last30Days", 30],
  ["last90Days", 90],
] as const;

/**
 * Price changes one listing's range is worked out from at most. A page whose
 * price flips on every read writes a row each time, and get_product reads up
 * to 24 listings in one transaction, so past this only the newest count.
 */
const MAX_PRICE_ROWS = 300;

/**
 * A listing's lowest and highest price over the last 30 and 90 days, in its
 * current currency, and when its history starts. Null with no price read.
 * Rows are changes, so the price on a window's first day is the last row
 * before it.
 */
async function priceHistory(ctx: QueryCtx, m: Doc<"monitors">) {
  const rows = () => ctx.db.query("priceReads");
  const first = await rows().withIndex("by_monitorId", (q) => q.eq("monitorId", m._id)).first();
  if (!first) return null;
  const now = Date.now();
  const longest = now - PRICE_WINDOWS[PRICE_WINDOWS.length - 1]![1] * DAY_MS;
  const recent = await rows()
    .withIndex("by_monitorId", (q) => q.eq("monitorId", m._id).gte("readAt", longest))
    .order("desc")
    .take(MAX_PRICE_ROWS);
  const before =
    recent.length < MAX_PRICE_ROWS
      ? await rows().withIndex("by_monitorId", (q) => q.eq("monitorId", m._id).lt("readAt", longest)).order("desc").first()
      : null;
  // Newest first. Setting a price alert clears the last read's currency, so
  // the newest row stands in for it until the next read.
  const newest = [...recent, ...(before ? [before] : [])];
  const currency = m.lastSeen?.currency ?? newest[0]?.currency;
  const ranges = PRICE_WINDOWS.map(([name, days]) => {
    const end = newest.findIndex((r) => r.readAt < now - days * DAY_MS);
    const prices = newest
      .slice(0, end === -1 ? undefined : end + 1)
      .filter((r) => r.currency === currency)
      .map((r) => r.price);
    return [name, prices.length > 0 ? { min: Math.min(...prices), max: Math.max(...prices) } : null] as const;
  });
  return { since: new Date(first.readAt).toISOString(), ...Object.fromEntries(ranges) };
}

/** A product as get_product and update_product show it. */
async function agentProduct(ctx: QueryCtx, product: Doc<"monitorGroups">) {
  const folder = product.folderId ? ((await ctx.db.get(product.folderId))?.name ?? null) : null;
  // Listings are capped (see monitorGroups.ts), so this read is too.
  const watched = (await Promise.all(product.listings.map((l) => (l.monitorId ? ctx.db.get(l.monitorId) : null)))).filter(
    (m) => m !== null
  );
  // A listing in error or paused is not being read, so its last stock and
  // price are stale and left out of the summary.
  const working = watched.filter((m) => m.status === "active" || m.status === "scanning");
  const inStock = working.filter((m) => m.lastSeen?.inStock === true);
  // A price in another currency than the region's cannot be compared.
  const currency = SEARCH_REGIONS.find((r) => r.code === product.region)?.currency;
  const cheapest = inStock
    .filter((m) => m.lastSeen?.price !== undefined && m.lastSeen.currency === currency)
    .sort((x, y) => x.lastSeen!.price! - y.lastSeen!.price!)[0];
  return {
    id: product._id,
    name: product.name,
    region: product.region,
    alertOn: product.alertOn,
    checkInterval: product.checkInterval,
    folder,
    summary: {
      listings: watched.length,
      working: working.length,
      inStock: inStock.length,
      cheapestInStock: cheapest
        ? { price: cheapest.lastSeen!.price!, currency: cheapest.lastSeen!.currency!, shop: displayHost(cheapest.url), url: cheapest.url }
        : null,
    },
    listings: await Promise.all(watched.map(async (m) => ({
      monitorId: m._id,
      shop: displayHost(m.url),
      url: m.url,
      status: m.status,
      inStock: m.lastSeen?.inStock ?? null,
      price: m.lastSeen?.price ?? null,
      currency: m.lastSeen?.currency ?? null,
      lastCheckedAt: isoOrNull(m.lastCheckedAt),
      lastError: m.lastError ?? null,
      priceHistory: await priceHistory(ctx, m),
    }))),
  };
}

/**
 * A monitor's matched items, newest first, each dated from the oldest row it
 * appears in. A full extract stores every current match, not only the new
 * ones, so an item on the page for a week is in every row.
 */
async function datedMatches(ctx: QueryCtx, monitorId: Id<"monitors">): Promise<(AgentItem & { matchedAt: number })[]> {
  const results = await ctx.db
    .query("scrapeResults")
    .withIndex("by_monitorId_scrapedAt", (q) => q.eq("monitorId", monitorId))
    .order("desc")
    .take(MATCH_LOOKBACK_RESULTS);
  const byIdentity = new Map<string, AgentItem & { matchedAt: number }>();
  for (const result of results) {
    if (!result.hasNewMatches) continue;
    for (const raw of result.matches) {
      const item = toAgentItem(raw);
      if (!item) continue;
      // From the raw item: a price given as text would key on title alone.
      const key = itemIdentity(raw as { url?: unknown; title?: unknown; price?: unknown });
      const seen = byIdentity.get(key);
      if (seen) seen.matchedAt = result.scrapedAt;
      else byIdentity.set(key, { ...item, matchedAt: result.scrapedAt });
    }
  }
  return [...byIdentity.values()].sort((a, b) => b.matchedAt - a.matchedAt);
}

/**
 * The items a monitor alerted on since a time, each dated from its latest
 * alert, so a restock counts from the restock. A full read's row lists every
 * current match, so only those it recorded as new count. Full-read rows from
 * before that was recorded are skipped: there is no telling what was new.
 */
async function alertedSince(ctx: QueryCtx, monitorId: Id<"monitors">, from: number): Promise<(AgentItem & { matchedAt: number })[]> {
  const results = await ctx.db
    .query("scrapeResults")
    .withIndex("by_monitorId_scrapedAt", (q) => q.eq("monitorId", monitorId).gte("scrapedAt", from))
    .order("desc")
    .take(MAX_RECENT_ROWS);
  const byIdentity = new Map<string, AgentItem & { matchedAt: number }>();
  for (const result of results) {
    if (!result.hasNewMatches || (result.items !== undefined && result.newMatchKeys === undefined)) continue;
    const fresh = result.newMatchKeys ? new Set(result.newMatchKeys) : null;
    for (const raw of result.matches) {
      if (fresh && !fresh.has(matchKey(raw))) continue;
      const item = toAgentItem(raw);
      if (!item) continue;
      // From the raw item: a price given as text would key on title alone.
      const key = itemIdentity(raw as { url?: unknown; title?: unknown; price?: unknown });
      // Newest row first, so the first sighting is the latest alert.
      if (!byIdentity.has(key)) byIdentity.set(key, { ...item, matchedAt: result.scrapedAt });
    }
  }
  return [...byIdentity.values()];
}

export const getMatches = query({
  args: { apiKey: v.string(), monitorId: v.string(), limit: v.optional(v.number()) },
  handler: async (ctx, { apiKey, monitorId, limit }) => {
    const { userId } = await requireKeyOwner(ctx, apiKey);
    const monitor = await ownedMonitor(ctx, userId, monitorId);
    const max = Math.min(Math.max(Math.floor(limit ?? DEFAULT_AGENT_MATCHES), 1), MAX_AGENT_MATCHES);
    return (await datedMatches(ctx, monitor._id))
      .slice(0, max)
      .map((m) => ({ ...m, matchedAt: new Date(m.matchedAt).toISOString() }));
  },
});

/**
 * Monitors read by one recent-matches call, and result rows read per monitor.
 * Rows average about 2KB on prod (measured 2026-11-13), so a call reads about
 * 8MB at most. A row that scored 25 entries is larger. 200 rows is two days
 * of a 15-minute monitor.
 */
const MAX_RECENT_MATCH_MONITORS = 20;
const MAX_RECENT_ROWS = 200;

/**
 * New matches across all of a user's monitors since a time, newest first.
 * Picks monitors by lastMatchAt, which only moves on a new match; matchCount
 * is a per-check total and says nothing about what is new. A product's
 * listings are left out, because they never send match alerts.
 */
export const getRecentMatches = query({
  args: { apiKey: v.string(), since: v.string(), limit: v.optional(v.number()) },
  handler: async (ctx, { apiKey, since, limit }) => {
    const { userId } = await requireKeyOwner(ctx, apiKey);
    const max = Math.min(Math.max(Math.floor(limit ?? DEFAULT_AGENT_MATCHES), 1), MAX_AGENT_MATCHES);
    const from = Date.parse(since);
    if (Number.isNaN(from)) throw new ConvexError(toolError("since must be an ISO 8601 time, e.g. 2026-11-13T00:00:00Z."));
    // The plan's monitor limit bounds this read.
    const monitors = (
      await ctx.db.query("monitors").withIndex("by_userId", (q) => q.eq("userId", userId)).collect()
    )
      .filter((m) => m.groupId === undefined && m.lastMatchAt !== undefined && m.lastMatchAt >= from)
      .sort((a, b) => b.lastMatchAt! - a.lastMatchAt!)
      .slice(0, MAX_RECENT_MATCH_MONITORS);
    const perMonitor = await Promise.all(monitors.map((m) => alertedSince(ctx, m._id, from)));
    const recent = monitors.flatMap((monitor, i) =>
      perMonitor[i]!.map((match) => ({ ...match, monitorId: monitor._id, monitorName: monitor.name }))
    );
    return recent
      .sort((a, b) => b.matchedAt - a.matchedAt)
      .slice(0, max)
      .map((m) => ({ ...m, matchedAt: new Date(m.matchedAt).toISOString() }));
  },
});

export const createMonitor = mutation({
  args: {
    apiKey: v.string(),
    url: v.string(),
    prompt: v.string(),
    name: v.string(),
    checkInterval: v.optional(checkIntervalValidator),
    alertOn: v.optional(alertOnValidator),
    folderId: v.optional(v.string()),
  },
  handler: async (ctx, { apiKey, checkInterval, alertOn, folderId, ...args }): Promise<Id<"monitors">> => {
    const owner = await requireKeyOwner(ctx, apiKey);
    const comparison = isComparisonSite(args.url);
    if (comparison && wantsProductAlerts(alertOn)) throw new ConvexError(toolError(COMPARISON_PAGE_ALERTS));
    const id = await createMonitorForUser(ctx, owner, {
      ...args,
      // Same default as the web form. Free has no hourly checks, so there it is lowered to 6h.
      checkInterval: checkInterval ?? "1h",
      alertOn: alertOn ?? (comparison ? undefined : guessedAlertOn(args.prompt)),
    }).catch(asToolError);
    // A throw here rolls back the monitor too.
    if (folderId !== undefined) await setMonitorFolder(ctx, owner.userId, id, folderId).catch(asToolError);
    // The route runs the first scan next, so it is paid for here. A refusal
    // rolls back the monitor, which nothing else would scan for hours.
    await spendScanOrThrow(ctx, owner.userId);
    return id;
  },
});

export const updateMonitor = mutation({
  args: {
    apiKey: v.string(),
    monitorId: v.string(),
    name: v.optional(v.string()),
    prompt: v.optional(v.string()),
    checkInterval: v.optional(checkIntervalValidator),
    alertOn: v.optional(alertOnValidator),
    paused: v.optional(v.boolean()),
    /** Null takes the monitor out of its folder. */
    folderId: v.optional(v.union(v.string(), v.null())),
    // Accepted only to refuse it with a reason. Left out of the args, it would
    // be rejected as an unknown field with a message no agent can act on.
    url: v.optional(v.string()),
  },
  handler: async (ctx, { apiKey, monitorId, url, paused, folderId, ...fields }) => {
    const { userId } = await requireKeyOwner(ctx, apiKey);
    const monitor = await ownedMonitor(ctx, userId, monitorId);
    // A product's listings share its alerts and interval. One changed alone
    // would alert unlike the rest, and the product page would not show it.
    if (monitor.groupId && (fields.alertOn !== undefined || fields.checkInterval !== undefined)) {
      throw new ConvexError(
        toolError(`This monitor is part of a product, which sets its alerts and check interval. Use update_product on ${monitor.groupId}.`)
      );
    }
    const comparison = isComparisonSite(monitor.url);
    if (comparison && wantsProductAlerts(fields.alertOn)) throw new ConvexError(toolError(COMPARISON_PAGE_ALERTS));
    if (url !== undefined) {
      throw new ConvexError<ToolError>({
        code: "invalid_url",
        message: "A monitor's URL can't change. Delete it and create a new one.",
        retry: false,
      });
    }
    // The scan saves its reading of the old prompt when it ends, so a new
    // prompt now would not take. A pause waits for the scan instead.
    if (fields.prompt !== undefined && monitor.status === "scanning") {
      throw new ConvexError(toolError("The first scan is still running. Try again in a minute."));
    }
    // Resuming a monitor that is not paused, or about to be, changes nothing.
    const status =
      paused === true ? ("paused" as const)
      : paused === false && isPausedOrPausing(monitor, Date.now()) ? ("active" as const)
      : undefined;
    await updateMonitorForUser(ctx, userId, monitor._id, { ...fields, status }).catch(asToolError);
    // The web app asks the user to rescan after a new prompt; an agent has no
    // rescan. Due now, the next check re-reads the page with the new prompt.
    // The old prompt's seen set and sold-out queue go too: the quick check
    // after the re-read then seeds them silently, rather than announcing what
    // the re-read already did.
    if (fields.prompt !== undefined && fields.prompt.trim() !== monitor.prompt) {
      await ctx.db.patch(monitor._id, {
        lastAiExtractAt: 0,
        contentFingerprint: undefined,
        candidateKeys: undefined,
        passedKeys: undefined,
        candidatePrices: undefined,
        soldOutKeys: undefined,
        soldOutTextHashes: undefined,
      });
    }
    if (folderId !== undefined) {
      // A product's listings are filed with the product, so filing a listing
      // files its product.
      const filing = monitor.groupId
        ? setProductFolder(ctx, userId, monitor.groupId, folderId)
        : setMonitorFolder(ctx, userId, monitor._id, folderId);
      await filing.catch(asToolError);
    }
    // Saved before such alerts were refused. Cleared on the next update, as
    // the agent is already changing this monitor.
    const cleared = comparison && wantsProductAlerts(monitor.alertOn);
    if (cleared) await ctx.db.patch(monitor._id, { alertOn: undefined });
    const saved = (await ctx.db.get(monitor._id))!;
    const note = cleared
      ? `Cleared its stock and price alerts. ${COMPARISON_PAGE_ALERTS}`
      : pausePending(saved, Date.now())
        ? "Its scan is still running. It pauses when the scan ends."
      : wantsProductAlerts(saved.alertOn) && !isProductMonitor(saved)
        ? NOT_A_PRODUCT_NOTE
        : null;
    return { ...agentMonitor(saved, await folderNameOf(ctx, saved)), ...(note ? { note } : {}) };
  },
});

export const deleteMonitor = mutation({
  args: { apiKey: v.string(), monitorId: v.string() },
  handler: async (ctx, { apiKey, monitorId }) => {
    const { userId } = await requireKeyOwner(ctx, apiKey);
    const monitor = await ownedMonitor(ctx, userId, monitorId);
    await removeMonitorsForUser(ctx, userId, [monitor._id]).catch(asToolError);
    return { deleted: monitor._id };
  },
});

/**
 * A search result as an agent sees it. Price and stock are left out: read
 * from search results, they are often another listing's, and agents trusted
 * them even when named searchPrice. A product's first read is the one to trust.
 */
type SearchedListing = Omit<ProductListing, "price" | "currency" | "inStock">;

/**
 * Search shops for a product, as the web app's "Find a product" does: the
 * same daily allowance, and a failed search is given back.
 */
export const findProduct = action({
  args: { apiKey: v.string(), query: v.string(), region: v.string() },
  handler: async (ctx, { apiKey, ...args }): Promise<SearchedListing[]> => {
    const owner = await ctx.runMutation(api.apiKeys.verify, { key: apiKey });
    if (!owner) throw new ConvexError("Invalid API key");
    // The region is not saved as the user's default: that is what they last picked by hand.
    const { listings } = await findListings(ctx, owner.userId, { ...args, saveRegion: false }).catch(asToolError);
    return listings.map(({ site, url, title, label }: ProductListing) => ({ site, url, title, label }));
  },
});

/** Watch one product across the shop pages an agent picked, with one set of stock and price alerts. */
export const createProduct = mutation({
  args: {
    apiKey: v.string(),
    title: v.string(),
    region: v.string(),
    urls: v.array(v.string()),
    alertOn: alertOnValidator,
    checkInterval: v.optional(checkIntervalValidator),
    folderId: v.optional(v.string()),
  },
  handler: async (ctx, { apiKey, title, region, urls, alertOn, checkInterval, folderId }) => {
    const owner = await requireKeyOwner(ctx, apiKey);
    const { groupId, monitorIds } = await createProductForUser(ctx, owner, {
      name: title,
      region,
      alertOn,
      notificationChannels: undefined,
      checkInterval: checkInterval ?? "1h",
      listings: urls.map((url) => ({ site: displayHost(url), url, title, label: "same" as const, watch: true })),
    }).catch(asToolError);
    if (folderId !== undefined) await setProductFolder(ctx, owner.userId, groupId, folderId).catch(asToolError);
    return { productId: groupId, monitorIds };
  },
});

/**
 * Change a product as the web app's product page does: its alerts and
 * interval on every listing, pause, folder, and which shop pages it watches.
 * Removals go first, so they free room for additions.
 */
export const updateProduct = mutation({
  args: {
    apiKey: v.string(),
    productId: v.string(),
    checkInterval: v.optional(checkIntervalValidator),
    alertOn: v.optional(alertOnValidator),
    paused: v.optional(v.boolean()),
    /** Null takes the product out of its folder. */
    folderId: v.optional(v.union(v.string(), v.null())),
    addUrls: v.optional(v.array(v.string())),
    removeMonitorIds: v.optional(v.array(v.string())),
  },
  handler: async (ctx, { apiKey, productId, checkInterval, alertOn, paused, folderId, addUrls, removeMonitorIds }) => {
    const owner = await requireKeyOwner(ctx, apiKey);
    const { userId } = owner;
    const product = await ownedProduct(ctx, userId, productId);
    if (checkInterval !== undefined || alertOn !== undefined) {
      await updateCriteriaForUser(ctx, userId, product, {
        alertOn: alertOn ?? product.alertOn,
        notificationChannels: product.notificationChannels,
        checkInterval: checkInterval ?? product.checkInterval,
      }).catch(asToolError);
    }
    if (removeMonitorIds?.length) {
      const listed = new Set(product.listings.map((l) => l.monitorId).filter((id) => id !== undefined));
      const ids = [...new Set(removeMonitorIds)].map((raw) => {
        const id = ctx.db.normalizeId("monitors", raw);
        if (!id || !listed.has(id)) throw new ConvexError(toolError(`Monitor ${raw} not found in this product`));
        return id;
      });
      await removeMonitorsForUser(ctx, userId, ids).catch(asToolError);
    }
    if (addUrls?.length) await addListingsForUser(ctx, owner, product._id, addUrls).catch(asToolError);
    // After additions, so new listings pause too.
    if (paused !== undefined) await setPausedForUser(ctx, userId, product._id, paused).catch(asToolError);
    if (folderId !== undefined) await setProductFolder(ctx, userId, product._id, folderId).catch(asToolError);
    return agentProduct(ctx, (await ctx.db.get(product._id))!);
  },
});

/** A folder by name: the user's existing one with that name, or a new one. */
export const createFolder = mutation({
  args: { apiKey: v.string(), name: v.string() },
  handler: async (ctx, { apiKey, name }) => {
    const { userId } = await requireKeyOwner(ctx, apiKey);
    const folderId = await createFolderForUser(ctx, userId, name).catch(asToolError);
    const folder = await ctx.db.get(folderId);
    return { folderId, name: folder!.name };
  },
});

/** One scan for a preview. The route calls it before it reads the page. */
export const consumeScan = mutation({
  args: { apiKey: v.string() },
  handler: async (ctx, { apiKey }) => {
    const { userId } = await requireKeyOwner(ctx, apiKey);
    await spendScanOrThrow(ctx, userId);
  },
});

/** Proxy reads a preview may spend per user per UTC day. Each one costs proxy credit. */
const PREVIEW_PROXY_DAILY_LIMIT = 5;
/**
 * Proxy reads all previews together may spend in an hour. Previews have
 * their own bucket rather than the monitors' escalation budget, so a few busy
 * agents cannot leave real monitors without their proxy retries.
 */
const PREVIEW_PROXY_HOURLY_LIMIT = 20;

const PREVIEW_HOUR_PREFIX = "previewProxy:hour:";

/**
 * Claim one proxy attempt for a preview the site blocked. Counted per user
 * per UTC day, and drawn from the fleet's proxy budget like a first scan's.
 */
export const claimPreviewProxy = mutation({
  args: { apiKey: v.string() },
  handler: async (ctx, { apiKey }): Promise<{ granted: true } | { granted: false; reason: string }> => {
    const { userId } = await requireKeyOwner(ctx, apiKey);
    const now = new Date().toISOString();
    const counter = (name: string) => ctx.db.query("counters").withIndex("by_name", (q) => q.eq("name", name)).unique();
    const userName = `${previewUserPrefix(userId)}${now.slice(0, 10)}`;
    const hourName = `${PREVIEW_HOUR_PREFIX}${now.slice(0, 13)}`;
    const user = await counter(userName);
    if ((user?.value ?? 0) >= PREVIEW_PROXY_DAILY_LIMIT) {
      return { granted: false, reason: `This account has used its ${PREVIEW_PROXY_DAILY_LIMIT} proxy previews for today.` };
    }
    const hour = await counter(hourName);
    // The monthly budget is the one about money; the hourly one is previews' own.
    if ((hour?.value ?? 0) >= PREVIEW_PROXY_HOURLY_LIMIT || (await scraperDown(ctx)) || !(await reserveFallback(ctx, false))) {
      return { granted: false, reason: "The proxy is not available right now." };
    }
    for (const [row, name, prefix] of [[user, userName, previewUserPrefix(userId)], [hour, hourName, PREVIEW_HOUR_PREFIX]] as const) {
      if (row) {
        await ctx.db.patch(row._id, { value: row.value + 1 });
        continue;
      }
      await ctx.db.insert("counters", { name, value: 1 });
      // Only the current day's and hour's rows are still read. Names end in an
      // ISO date or hour, so the earlier ones sort before this one.
      const stale = await ctx.db
        .query("counters")
        .withIndex("by_name", (q) => q.gte("name", prefix).lt("name", name))
        .take(48);
      for (const old of stale) await ctx.db.delete(old._id);
    }
    return { granted: true };
  },
});

export const saveScanResult = mutation({
  args: {
    apiKey: v.string(),
    id: v.id("monitors"),
    schema: v.any(),
    matches: v.array(v.any()),
    contentFingerprint: v.optional(v.string()),
  },
  handler: async (ctx, { apiKey, matches, ...args }): Promise<{ note?: string }> => {
    const { userId } = await requireKeyOwner(ctx, apiKey);
    const monitor = await ownedMonitor(ctx, userId, args.id);
    await saveScanResultForUser(ctx, userId, { ...args, matches, matchCount: matches.length }).catch(asToolError);
    return wantsProductAlerts(monitor.alertOn) && !isProductMonitor({ ...monitor, schema: args.schema })
      ? { note: isComparisonSite(monitor.url) ? COMPARISON_PAGE_ALERTS : NOT_A_PRODUCT_NOTE }
      : {};
  },
});

/**
 * The dashboard's knownHost claim: a site known to need the proxy (Costco, or
 * one other live monitors read through it) skips a direct first scan that
 * would only come back empty or blocked.
 */
export const claimFirstScanProxy = mutation({
  args: { apiKey: v.string(), id: v.id("monitors") },
  handler: async (ctx, { apiKey, id }) => {
    const { userId } = await requireKeyOwner(ctx, apiKey);
    await ownedMonitor(ctx, userId, id);
    return await claimFirstScanProxyForUser(ctx, userId, { id, knownHost: true }).catch(asToolError);
  },
});

export const saveScanError = mutation({
  args: { apiKey: v.string(), id: v.id("monitors"), error: v.string() },
  handler: async (ctx, { apiKey, ...args }) => {
    const { userId } = await requireKeyOwner(ctx, apiKey);
    await ownedMonitor(ctx, userId, args.id);
    await saveScanErrorForUser(ctx, userId, args).catch(asToolError);
  },
});

/**
 * Notification rows one recent-alerts call reads at most. One alert writes
 * one in-app row, plus one per other channel on older rows, so this covers
 * a busy user's day.
 */
const MAX_ALERT_ROWS = 500;

/**
 * Every alert in the user's in-app list since a time, newest first: new
 * matches, product restocks and price moves, and errors. Each alert writes
 * one, but so does an error the cooldown kept off the other channels, and a
 * user with every channel off gets none.
 */
export const getRecentAlerts = query({
  args: { apiKey: v.string(), since: v.string(), limit: v.optional(v.number()) },
  handler: async (ctx, { apiKey, since, limit }) => {
    const { userId } = await requireKeyOwner(ctx, apiKey);
    const max = Math.min(Math.max(Math.floor(limit ?? DEFAULT_AGENT_MATCHES), 1), MAX_AGENT_MATCHES);
    const from = Date.parse(since);
    if (Number.isNaN(from)) throw new ConvexError(toolError("since must be an ISO 8601 time, e.g. 2026-11-13T00:00:00Z."));
    const alerts: Doc<"notifications">[] = [];
    let read = 0;
    // Newest first by creation, which is when sentAt was stamped, so the
    // first older row ends the read.
    for await (const row of ctx.db.query("notifications").withIndex("by_userId", (q) => q.eq("userId", userId)).order("desc")) {
      if (row._creationTime < from || ++read > MAX_ALERT_ROWS) break;
      if (row.channel === "in_app" && row.sentAt >= from) alerts.push(row);
    }
    const top = alerts.sort((a, b) => b.sentAt - a.sentAt).slice(0, max);
    const monitors = new Map<Id<"monitors">, Doc<"monitors"> | null>();
    for (const a of top) if (!monitors.has(a.monitorId)) monitors.set(a.monitorId, await ctx.db.get(a.monitorId));
    return top.map((a) => ({
      at: new Date(a.sentAt).toISOString(),
      title: a.title,
      message: a.message,
      monitorId: a.monitorId,
      productId: monitors.get(a.monitorId)?.groupId ?? null,
    }));
  },
});
