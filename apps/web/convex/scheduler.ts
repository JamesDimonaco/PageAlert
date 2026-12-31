import { v, type Infer } from "convex/values";
import { effectiveTier } from "./tiers";
import { claimActivation } from "./monitors";
import { internalAction, internalMutation, internalQuery, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import {
  currencyFits,
  formatMinorUnits,
  formatSmsPrice,
  convertibleToProduct,
  fromMinorUnits,
  isGreatWalkForm,
  isProductMonitor,
  listingCurrency,
  MAX_PAGE_CANDIDATES,
  priceChange,
  printedCurrency,
  productItem,
  readFresh,
  stockNotShownNote,
  withProductRead,
  type ExtractedItem,
  type JudgedEntry,
  type PagePicture,
  type PriceChange,
} from "@prowl/shared";
import { alertChannels, deliverAlert } from "./alerts";
import { addEvent, addOutage, goneAtFullRead, notShownBefore, repriced } from "./timeline";
import { claimSlot } from "./admin";
import {
  displayHost,
  filterBlacklisted,
  isBlockedError,
  isProxyFirstHost,
  sprintOfferTo,
  checkFailureKind,
  matchKey,
  newMatchKeys,
  entryTextHash,
  soldOutKeysOf,
  ERROR_RECOVERY_INTERVAL_MS,
  effectiveIntervalMs,
  MAX_RETRIES,
  ERROR_ALERT_COOLDOWN_MS,
  MAX_PROXY_BLOCKS,
  MAX_NEVER_SUCCEEDED_RETRIES,
  PARK_REASON_PROXY_BLOCKED,
  parkMessage,
  PARK_REASON_NEVER_SUCCEEDED,
  PARK_REASON_PAGE_GONE,
  isPageGoneError,
  isEmptyPageError,
  isSlowLoadError,
  isScraperUnreachable,
  isScraperFault,
  scraperFailure,
  MAX_DEFERRED_CHECKS,
  WRONG_PAGE_HOLD_MS,
  SCRAPER_UNREACHABLE_RETRY_MS,
  EMPTY_PAGE,
  alertsOnScore,
  canonicalUrl,
  PROXY_REPROBE_EVERY,
  alertsAfterRead,
  wantsProductRead,
  FIRST_CHECK_DELAY_MS,
  productTitle,
  scanStuck,
} from "./shared";

/** The fields both check paths agree on. Everything item-shaped in here satisfies it. */
type ItemLike = { title?: unknown; name?: unknown; url?: unknown; price?: unknown };

/**
 * One row per entry.
 *
 * Canonical identity made duplicate links to one listing collapse, which is
 * routine — Amazon shows the same product as both a sponsored and an organic
 * result. Left in, the same product is judged twice, burns two of the
 * per-check scoring slots, and an alert saying "1 new match" lists it twice.
 */
function dedupeByKey<T extends ItemLike>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = matchKey(item);
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Inline change detection for Convex runtime
function detectChanges(previousItems: Record<string, unknown>[], currentItems: Record<string, unknown>[]) {
  const getTitle = (item: Record<string, unknown>) => String(item.title ?? item.name ?? "").toLowerCase();

  const prevByTitle = new Map(previousItems.map((i) => [getTitle(i), i]));
  const currByTitle = new Map(currentItems.map((i) => [getTitle(i), i]));

  const added = currentItems.filter((i) => !prevByTitle.has(getTitle(i)));
  const removed = previousItems.filter((i) => !currByTitle.has(getTitle(i)));

  const priceChanges: PriceChange[] = [];
  for (const [titleKey, currItem] of currByTitle) {
    const prevItem = prevByTitle.get(titleKey);
    if (!prevItem) continue;
    const cp = typeof currItem.price === "number" ? currItem.price : NaN;
    const pp = typeof prevItem.price === "number" ? prevItem.price : NaN;
    if (Number.isFinite(cp) && Number.isFinite(pp) && cp !== pp) {
      const change = cp - pp;
      priceChanges.push({
        title: String(currItem.title ?? ""),
        oldPrice: pp, newPrice: cp, change,
        changePercent: pp !== 0 ? Math.round((change / pp) * 1000) / 10 : 0,
        ...(typeof currItem.currency === "string" ? { currency: currItem.currency } : {}),
      });
    }
  }

  return summarizeChanges(added, removed, priceChanges);
}

function summarizeChanges(added: ItemLike[], removed: ItemLike[], priceChanges: PriceChange[]) {
  const parts: string[] = [];
  if (added.length > 0) parts.push(`${added.length} new`);
  if (removed.length > 0) parts.push(`${removed.length} removed`);
  const drops = priceChanges.filter((p) => p.change < 0).length;
  const ups = priceChanges.filter((p) => p.change > 0).length;
  if (drops > 0) parts.push(`${drops} price drop${drops !== 1 ? "s" : ""}`);
  if (ups > 0) parts.push(`${ups} price increase${ups !== 1 ? "s" : ""}`);

  return { added, removed, priceChanges, summary: parts.length > 0 ? parts.join(", ") : "No changes" };
}

const MAX_CONCURRENT_CHECKS = 10;

/**
 * How late the oldest due check may run before the operator hears. Every
 * slot full is normal for a busy minute. The oldest due monitor is always
 * picked first, so one 15 minutes late means 15 full minutes running.
 */
const DISPATCH_LATE_ALERT_MS = 15 * 60_000;
/** A backlog does not clear in an hour, and a ping every hour says nothing new. */
const DISPATCH_LATE_COOLDOWN_MS = 6 * 60 * 60_000;
/**
 * Due monitors counted for the alert. Each read is a whole monitor document,
 * and the count runs before any check is sent, so it stays far inside what
 * one mutation may read.
 */
const BACKLOG_COUNT_CAP = 100;

/** How long after creating a product its owner may still be on the progress screen. */
const PRODUCT_SCAN_WATCHED_MS = 15 * 60 * 1000;

/** Reads that may try to confirm a held price before it is dropped. Each one is paid for. */
const MAX_CONFIRM_ATTEMPTS = 3;

// Web push payloads are capped around 4KB once encrypted, and going over makes
// the send throw rather than truncate — the alert would vanish silently.
const MAX_PUSH_BODY = 500;
function truncateForPush(body: string): string {
  return body.length <= MAX_PUSH_BODY ? body : `${body.slice(0, MAX_PUSH_BODY - 1)}…`;
}

// How long a monitor's schema is trusted before the AI re-reads the page to
// catch its structure drifting away from what the schema was built from
const AI_REEXTRACT_AFTER_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Decide whether a scheduled check should re-run the AI extract.
 *
 * Re-extraction costs an Anthropic call per monitor, so a changed page is not
 * on its own a reason to spend one. The two paths that do warrant the AI have
 * their own triggers and do not come through here: an explicit rescan from the
 * monitor page, and the post-failure retry in runScheduledChecks. Everything
 * else waits for the drift refresh.
 *
 * Measured in elapsed time, not checks, so the bill doesn't scale with how
 * often a monitor is checked — the earlier count-based rule meant an hourly
 * monitor re-extracted six times as often as a six-hourly one for no gain.
 * Unlike the per-tier cooldown this replaces (#49), it applies to free too.
 */
function shouldEscalateToAI(monitor: { lastAiExtractAt?: number; _creationTime: number }): boolean {
  // Rows with no stamp fall back to their creation time — without that, an
  // absent value would read as "due". Rows still carrying a stamp from the
  // pre-#49 cooldown are months stale and do all refresh shortly after this
  // ships; that is one AI call each, spread across their own cadences, and
  // those schemas are four months old anyway.
  const lastExtract = monitor.lastAiExtractAt ?? monitor._creationTime;
  return Date.now() - lastExtract >= AI_REEXTRACT_AFTER_MS;
}

/** Query monitors that are due for a check */
export const getMonitorsDue = internalQuery({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();

    // Compound index: status="active" + nextCheckAt <= now
    // Only reads active monitors that are actually due, not the whole table
    const active = await ctx.db
      .query("monitors")
      .withIndex("by_status_nextCheckAt", (q) =>
        q.eq("status", "active").gte("nextCheckAt", 0).lte("nextCheckAt", now)
      )
      .take(MAX_CONCURRENT_CHECKS);

    // Errored monitors get a slow retry lane. Without this an outage that
    // outlasts MAX_RETRIES parks every monitor permanently — which is exactly
    // what happened when the scraper went down on 19 May 2026. One slot is
    // always held for recovery so a busy active queue can't starve it.
    // The lower bound keeps out monitors with no due time at all (legacy
    // anonymous scans), which sort before every number in the index.
    const recovering = await ctx.db
      .query("monitors")
      .withIndex("by_status_nextCheckAt", (q) =>
        q.eq("status", "error").gte("nextCheckAt", 0).lte("nextCheckAt", now)
      )
      .take(MAX_CONCURRENT_CHECKS);

    const activeSlots = MAX_CONCURRENT_CHECKS - Math.min(recovering.length, 1);
    const picked = active.slice(0, activeSlots);
    return [...picked, ...recovering.slice(0, MAX_CONCURRENT_CHECKS - picked.length)];
  },
});

/**
 * Stuck scans released per run. Each is due at once and sorts ahead of every
 * check that falls due later, so a backlog takes at most 4 of the
 * scheduler's 10 checks a minute.
 */
const MAX_RELEASES_PER_RUN = 20;

/**
 * Hand scans the browser abandoned back to the scheduler. A scan runs in the
 * user's tab, and getMonitorsDue never picks "scanning", so a closed tab
 * left the monitor unchecked for good. Ends the scan as saveScanResult
 * would: paused if the user asked, otherwise due now. A scan inside
 * STUCK_SCAN_MS may still be running in a tab, so it is left to finish.
 */
export const releaseStuckScans = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const scanning = await ctx.db.query("monitors").withIndex("by_status", (q) => q.eq("status", "scanning")).take(200);
    // Legacy anonymous scans have no due time and must not gain one.
    const stuck = scanning.filter((m) => !m.isAnonymous && scanStuck(m, now)).slice(0, MAX_RELEASES_PER_RUN);
    for (const m of stuck) {
      if (m.pauseAfterScan) {
        await ctx.db.patch(m._id, { status: "paused", pauseAfterScan: undefined, updatedAt: now });
        continue;
      }
      await ctx.db.patch(m._id, {
        status: "active",
        nextCheckAt: now,
        updatedAt: now,
        // No due time means the Retry was on a parked monitor. Same reasoning
        // as the resume in monitors.ts: with its spent budget, the next
        // failure re-parks it and sends another "checks stopped" email.
        ...(m.nextCheckAt === undefined ? { retryCount: 0, proxyBlockCount: 0 } : {}),
      });
    }
  },
});

/** Record the result of a scheduled check */
export const recordCheckResult = internalMutation({
  args: {
    monitorId: v.id("monitors"),
    hasNewMatches: v.boolean(),
    matchCount: v.number(),
    totalItems: v.number(),
    matches: v.array(v.any()),
    items: v.optional(v.array(v.any())),
    schema: v.optional(v.any()),
    error: v.optional(v.string()),
    // Set when this failure was a Scrapfly-confirmed anti-bot block (not an
    // outage or spent credit budget) — see MAX_PROXY_BLOCKS in shared.ts
    confirmedProxyBlock: v.optional(v.boolean()),
    // Fingerprint of the page content this check observed
    contentFingerprint: v.optional(v.string()),
    // Page content identical to last scan — bookkeeping only, no result row
    unchanged: v.optional(v.boolean()),
    // Set only by the full-extract path, where matches are real items with
    // identities. The quick-check path diffs on candidateKeys instead.
    trackMatchKeys: v.optional(v.boolean()),
    // Every entry the keyword filter picked this check, judged or not.
    candidateKeys: v.optional(v.array(v.string())),
    /** The page had more entries than the scraper sends, so one missing here may still be on it. */
    candidatesCut: v.optional(v.boolean()),
    candidatePrices: v.optional(v.array(v.object({ key: v.string(), price: v.number() }))),
    /** Every priced listing on the page, from a quick check. */
    entryPrices: v.optional(v.array(v.object({ url: v.string(), prices: v.array(v.number()), currency: v.optional(v.string()) }))),
    /** What this check's product read changed, for History. recordProductRead has stored the price. */
    productChange: v.optional(v.object({
      title: v.string(),
      oldPrice: v.number(),
      newPrice: v.number(),
      change: v.number(),
      changePercent: v.number(),
      currency: v.optional(v.string()),
    })),
    soldOutKeys: v.optional(v.array(v.string())),
    soldOutTextHashes: v.optional(v.array(v.string())),
    // Entries judged on this check, verdict included. Kept apart from `items`,
    // which is the AI's model of the page and is what change detection diffs.
    scoredCandidates: v.optional(v.array(v.any())),
    // Whether this check went through the proxy — drives proxyPreferred.
    usedProxy: v.optional(v.boolean()),
    // The AI re-read the page on this check. Set even when the extract came
    // back too weak to use, because the call was still paid for.
    aiExtracted: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const monitor = await ctx.db.get(args.monitorId);
    if (!monitor || (monitor.status !== "active" && monitor.status !== "error")) {
      // Paused while the check ran. A resume goes by this time, so it moves on.
      if (monitor?.status === "paused" && monitor.nextCheckAt !== undefined) {
        await ctx.db.patch(monitor._id, { nextCheckAt: Date.now() + effectiveIntervalMs(monitor) });
      }
      return { parked: false, parkReason: null, newMatchKeys: [] as string[], resultId: null };
    }

    const now = Date.now();
    // Backfills rows older than the field on their next check, pass or fail,
    // so the known-host lookup in monitors.claimFirstScanProxy can see them.
    const hostStamp = monitor.host === undefined ? { host: displayHost(monitor.url) } : {};

    if (args.error) {
      const retryCount = (monitor.retryCount ?? 0) + 1;
      // Stamped on the failure path too: the AI was asked, whatever came back.
      // Without it a monitor whose extract always fails stays permanently past
      // its refresh deadline and re-attempts on every recovery check.
      const aiStamp = args.aiExtracted ? { lastAiExtractAt: now } : {};
      const proxyBlockCount = (monitor.proxyBlockCount ?? 0) + (args.confirmedProxyBlock ? 1 : 0);

      // Every park stops rescheduling the same way: nextCheckAt: undefined sorts
      // before getMonitorsDue's .gte("nextCheckAt", 0) bound, so the monitor is
      // left alone until the user retries it by hand. They differ only in the
      // reason, which travels with the park so every channel tells one story.
      // Still "gone" on the 6h recovery check, after the retry ladder ended
      // on it: a removed listing does not come back, and on a shop that
      // blocks us each recovery check would be a paid proxy call. Not on the
      // ladder itself, which is 10 minutes end to end.
      const pageGone = isPageGoneError(args.error) && isPageGoneError(monitor.lastError ?? "") && retryCount > MAX_RETRIES;
      const parkReason = pageGone
        ? PARK_REASON_PAGE_GONE
        : args.confirmedProxyBlock && proxyBlockCount >= MAX_PROXY_BLOCKS
          ? PARK_REASON_PROXY_BLOCKED
          // Never worked once, and has had long enough to. checkCount counts
          // successes only, so this cannot reach a monitor that has ever
          // returned a page — which is what makes it safe to decide on the
          // count alone, with no guess about why the checks are failing.
          : !monitor.checkCount && retryCount >= MAX_NEVER_SUCCEEDED_RETRIES
            ? PARK_REASON_NEVER_SUCCEEDED
            : null;

      if (parkReason) {
        await addOutage(ctx, monitor, "stopped", parkMessage(parkReason));
        await ctx.db.patch(args.monitorId, {
          status: "error",
          lastError: parkMessage(parkReason),
          retryCount,
          proxyBlockCount,
          nextCheckAt: undefined,
          updatedAt: now,
          ...aiStamp,
          ...hostStamp,
        });
        return { parked: true, parkReason, newMatchKeys: [] as string[], resultId: null };
      }

      if (retryCount >= MAX_RETRIES) {
        await addOutage(ctx, monitor, "failed", args.error);
        await ctx.db.patch(args.monitorId, {
          status: "error",
          lastError: args.error,
          retryCount,
          proxyBlockCount,
          // Keep it scheduled, slowly. A monitor that dies during an outage
          // has to be able to come back on its own once the outage ends.
          nextCheckAt: now + ERROR_RECOVERY_INTERVAL_MS,
          updatedAt: now,
          ...aiStamp,
          ...hostStamp,
        });
      } else {
        const backoffMs = Math.pow(4, retryCount) * 30_000;
        await ctx.db.patch(args.monitorId, {
          lastError: args.error,
          retryCount,
          proxyBlockCount,
          nextCheckAt: now + backoffMs,
          updatedAt: now,
          ...aiStamp,
          ...hostStamp,
        });
      }
      return { parked: false, parkReason: null, newMatchKeys: [] as string[], resultId: null };
    }

    // Remember whether this site needs the proxy at all. A direct success
    // clears the flag, which is also how the periodic re-probe takes effect.
    // Computed before the reschedule below, or the check that first flips a
    // site to proxy-preferred would still book itself an un-floored slot.
    const lastError = monitor.lastError ?? "";
    // The proxy read a page direct found empty or slow. Both happen to sites
    // that do not need it: one slow load once put a 15-minute monitor on the
    // 6-hour floor for two days. So this counts only the second time running.
    const softRescue =
      args.usedProxy === true && ((isBlockedError(lastError) && isSlowLoadError(lastError)) || isEmptyPageError(lastError));
    const nextProxyPreferred =
      args.usedProxy === true
        ? (isBlockedError(lastError) && !isSlowLoadError(lastError)) ||
          (softRescue && monitor.proxyRescuedOnce === true) ||
          monitor.proxyPreferred === true ||
          isProxyFirstHost(monitor.url)
        : args.usedProxy === false
          ? false
          : monitor.proxyPreferred;

    // Success
    const updates: Record<string, unknown> = {
      status: "active",
      matchCount: args.matchCount,
      checkCount: (monitor.checkCount ?? 0) + 1,
      retryCount: 0,
      proxyBlockCount: 0,
      lastCheckedAt: now,
      nextCheckAt: now + effectiveIntervalMs({
        checkInterval: monitor.checkInterval,
        proxyPreferred: nextProxyPreferred,
      }),
      updatedAt: now,
      lastError: undefined,
    };
    if (nextProxyPreferred !== monitor.proxyPreferred) {
      updates.proxyPreferred = nextProxyPreferred;
    }
    if (monitor.deferredChecks !== undefined) updates.deferredChecks = undefined;
    if (softRescue && !nextProxyPreferred) {
      updates.proxyRescuedOnce = true;
    } else if (args.usedProxy !== undefined && monitor.proxyRescuedOnce !== undefined) {
      updates.proxyRescuedOnce = undefined;
    }
    Object.assign(updates, hostStamp);

    // A successful first scan counts as a check, so a monitor reaching here
    // with none has either only ever failed (the first scan did not get in and
    // a retry just has) or is a listing in a product, which is first-scanned
    // here by design. Activation was never claimed for that user. The person
    // told "we'll keep trying" has heard nothing since, so they get an email.
    // A product's owner who could still be watching the scan in the app does
    // not; one whose listing only got in after retries does.
    // Legacy anonymous monitors are outside this: their owner is an anon_ id with no
    // account to activate and no dashboard to send them to.
    if (!monitor.checkCount && !monitor.isAnonymous) {
      const watched = monitor.groupId !== undefined && now - monitor.createdAt < PRODUCT_SCAN_WATCHED_MS;
      const how = watched ? "got their first product read" : "got their first read after a failed first scan";
      await claimActivation(ctx, monitor, args.matchCount, how, false);
      // Same rule as the alerts: no list means every channel.
      const channels = monitor.notificationChannels;
      if (!watched && monitor.userEmail && !monitor.muted && (!channels || channels.includes("email"))) {
        await ctx.scheduler.runAfter(0, internal.emails.sendFirstReadAlert, {
          to: monitor.userEmail,
          userId: monitor.userId,
          monitorName: monitor.name,
          monitorId: monitor._id,
          url: monitor.url,
          matchCount: args.matchCount,
        });
      }
    }

    // Restart the drift clock whenever the AI read the page, whatever brought
    // it here and whatever came back. Stamping only on a usable schema would
    // leave a monitor that keeps extracting badly permanently past its
    // refresh deadline, re-extracting on every single check.
    if (args.aiExtracted) {
      updates.lastAiExtractAt = now;
    }

    if (args.schema) {
      updates.schema = args.schema;
      updates.freshReads = [];
    }
    if (monitor.timelineFrom === undefined) updates.timelineFrom = monitor.checkCount ?? 0;

    // A full read records no seen entries, price or stock: only a quick check
    // does. With none yet, that check comes next, not a whole interval later.
    // On a proxy-first site that is one proxy fetch earlier than the floor
    // allows, once per monitor.
    // First full read only: a page that never yields a reading would
    // otherwise book an early check after every full read, forever.
    const read = { ...monitor, schema: args.schema ?? monitor.schema };
    const alertOn = args.aiExtracted ? alertsAfterRead(read) : monitor.alertOn;
    updates.alertOn = alertOn;
    const firstCheckDue =
      monitor.candidateKeys === undefined || (monitor.lastSeen === undefined && wantsProductRead({ ...read, alertOn }));
    if (args.aiExtracted && !monitor.lastAiExtractAt && firstCheckDue) {
      updates.nextCheckAt = now + FIRST_CHECK_DELAY_MS;
    }

    if (args.contentFingerprint) {
      updates.contentFingerprint = args.contentFingerprint;
    }

    // Which of this check's matches the user has not been told about. Computed
    // here because this is the last point that still holds the pre-check
    // monitor doc.
    let newKeys: string[] = [];
    // A quick check that finds none of the entries the last one saw, on a
    // page under half its usual size, read the wrong page: a consent wall or
    // a soft block. Forgetting the entries there made each one "new" when
    // the page came back: twelve false alerts in a fortnight. So the seen
    // set is held, and what this read showed is added to it, until the page
    // is its size again or has stayed small for WRONG_PAGE_HOLD_MS. A page
    // that kept its size and lost them is believed at once, and a later
    // reappearance is a real event worth an alert.
    const seenBefore = monitor.candidateKeys ?? [];
    const small =
      args.candidateKeys !== undefined && seenBefore.length > 0 && args.totalItems * 2 < (monitor.pageEntries ?? 0);
    const held =
      small &&
      (monitor.wrongPageSince === undefined
        ? newMatchKeys(seenBefore, args.candidateKeys!).length === args.candidateKeys!.length
        : now - monitor.wrongPageSince < WRONG_PAGE_HOLD_MS);
    if (held) {
      updates.candidateKeys = [...new Set([...seenBefore, ...args.candidateKeys!])];
      updates.matchCount = monitor.matchCount;
      if (monitor.wrongPageSince === undefined) updates.wrongPageSince = now;
    } else if (args.candidateKeys) {
      updates.candidateKeys = args.candidateKeys;
      updates.unlistedKeys = undefined;
      updates.pageEntries = args.totalItems;
      if (monitor.wrongPageSince !== undefined) updates.wrongPageSince = undefined;
    }
    if (args.candidatePrices && !held) {
      updates.candidatePrices = args.candidatePrices;
    }
    // Held, the entries waiting for a restock are added to like the seen
    // set: the wrong page has none of them, and they must still be rechecked.
    if (args.soldOutKeys) {
      updates.soldOutKeys = held ? [...new Set([...(monitor.soldOutKeys ?? []), ...args.soldOutKeys])] : args.soldOutKeys;
    }
    if (args.soldOutTextHashes) {
      updates.soldOutTextHashes = held
        ? [...new Set([...(monitor.soldOutTextHashes ?? []), ...args.soldOutTextHashes])]
        : args.soldOutTextHashes;
    }

    // An extract that saw no items at all is a render that went wrong, not a
    // page that emptied. Keeping the old baseline there stops the items coming
    // back as "12 new matches" the user has already been told about. A page
    // that genuinely holds items but matches none of them does clear it.
    if (args.trackMatchKeys && (args.matches.length > 0 || args.totalItems > 0)) {
      const currentKeys = (args.matches as Record<string, unknown>[]).map(matchKey);
      newKeys = newMatchKeys(monitor.matchedKeys, currentKeys);
      // A product page with a stock alert reports its restock through it.
      // Under "in stock only" the restock is also a new match, so announced
      // as one it would alert twice, whichever read saw it first. Otherwise
      // a new product match is a price change, and price alerts alone report
      // no restock, so the match is kept: a price drop may alert twice, but
      // no alert is lost.
      const page = { ...monitor, schema: args.schema ?? monitor.schema };
      const stockAlerted =
        wantsProductRead(page) && monitor.alertOn?.backInStock === true && page.schema?.matchConditions?.inStockOnly === true;
      const product = stockAlerted ? productItem(page.schema, monitor.url) : null;
      if (product) newKeys = newKeys.filter((k) => k !== matchKey(product as Record<string, unknown>));
      updates.matchedKeys = [...new Set(currentKeys.filter(Boolean))];
      updates.passedKeys = updates.matchedKeys;
      // What this read counts as a match is seen by the quick checks too, or
      // the next one finds it new and announces it a second time. Only onto a
      // baseline that exists: with none, the next quick check seeds one silently.
      if (monitor.candidateKeys !== undefined) {
        const unlisted = newMatchKeys(monitor.candidateKeys, updates.matchedKeys as string[]);
        updates.candidateKeys = [...monitor.candidateKeys, ...unlisted];
        updates.unlistedKeys = [...(monitor.unlistedKeys ?? []), ...unlisted];
      }
    } else if (!args.trackMatchKeys && args.matches.length > 0 && monitor.matchedKeys !== undefined) {
      // What a quick check alerted on is announced too. Left out, the next
      // full read would find it missing here and announce it again.
      updates.matchedKeys = [...new Set([...monitor.matchedKeys, ...(args.matches as Record<string, unknown>[]).map(matchKey)])];
    }

    if (!args.trackMatchKeys && args.matches.length > 0) {
      const passed = (args.matches as Record<string, unknown>[]).map(matchKey);
      updates.passedKeys = [...new Set([...(monitor.passedKeys ?? monitor.matchedKeys ?? []), ...passed])];
    }

    const checkCount = (monitor.checkCount ?? 0) + 1;
    if (monitor.lastError !== undefined) await addOutage(ctx, monitor, "recovered");
    // Full reads list every current match. With no baseline to say which are
    // new, the new ones are those the page was not already showing. One that
    // went has its key in the baseline still.
    const went = new Set(monitor.freshReads?.filter((read) => read.gone).map((read) => read.key));
    const found = !args.hasNewMatches || args.unchanged
      ? []
      : !args.trackMatchKeys
        ? args.matches
        : monitor.matchedKeys === undefined
          ? notShownBefore(monitor, args.matches)
          : args.matches.filter((match) => newKeys.includes(matchKey(match)) || went.has(matchKey(match)));
    await addEvent(ctx, monitor._id, { kind: "found", items: found, checkCount });
    if (args.schema) {
      await addEvent(ctx, monitor._id, { kind: "gone", items: await goneAtFullRead(ctx, monitor, args.schema), checkCount });
      await addEvent(ctx, monitor._id, { kind: "price", prices: repriced(monitor, { schema: args.schema, freshReads: [] }, found), checkCount });
    }

    // Keyed off new matches, not the running count. The count is "entries on
    // the page meeting your conditions", which stays non-zero for as long as
    // the listing is up. A full re-read lists every current match, so it
    // counts only when one of them is new.
    if (args.hasNewMatches && !args.unchanged && (!args.trackMatchKeys || newKeys.length > 0)) {
      updates.lastMatchAt = now;
    }

    // A quick check's prices and matches, so the monitor page agrees with the
    // alert. Not from a held read: that was the wrong page.
    const judged = (args.scoredCandidates ?? []) as ScoredCandidate[];
    // Entries the last quick check saw and this one did not. A product's listing
    // never alerts on its page's entries, so its owner is not told of one going.
    const left =
      args.candidateKeys && !args.candidatesCut && monitor.groupId === undefined
        ? filterBlacklisted(newMatchKeys([...args.candidateKeys, ...(monitor.unlistedKeys ?? [])], seenBefore).map((url) => ({ url })), monitor.blacklistedItems ?? []).map(({ url }) => url)
        : [];
    const fresh =
      !args.schema && !held && (args.entryPrices || judged.length > 0 || left.length > 0)
        ? readFresh(monitor, {
            entries: args.entryPrices ?? [],
            judged: judgedEntries(judged, args.matches as Record<string, unknown>[]),
            productRead: wantsProductRead(monitor),
            left,
          })
        : null;
    if (fresh) {
      updates.freshReads = fresh.reads;
      await addEvent(ctx, monitor._id, { kind: "gone", items: fresh.gone, checkCount });
      await addEvent(ctx, monitor._id, { kind: "price", prices: repriced(monitor, { freshReads: fresh.reads }, found), checkCount });
    }

    await ctx.db.patch(args.monitorId, updates);

    // Unchanged page: monitor bookkeeping is done, skip the scrapeResults
    // insert — no new data to record and no changes to detect
    if (args.unchanged) return { parked: false, parkReason: null, newMatchKeys: [] as string[], resultId: null };

    // Compute changes from the previous scrape result
    const productChanges = args.productChange ? [args.productChange] : [];
    let changes =
      fresh || args.productChange
        ? summarizeChanges(fresh?.added ?? [], [], [...productChanges, ...(fresh?.priceChanges ?? [])])
        : undefined;
    if (args.items && args.items.length > 0) {
      const prevResult = await ctx.db
        .query("scrapeResults")
        .withIndex("by_monitorId_scrapedAt", (q) => q.eq("monitorId", args.monitorId))
        .order("desc")
        .first();

      if (prevResult?.items && Array.isArray(prevResult.items)) {
        changes = detectChanges(
          prevResult.items as Record<string, unknown>[],
          args.items as Record<string, unknown>[]
        );
      }
    }

    const resultId = await ctx.db.insert("scrapeResults", {
      monitorId: args.monitorId,
      matches: args.matches,
      items: args.items,
      scoredCandidates: args.scoredCandidates,
      totalItems: args.totalItems,
      hasNewMatches: args.hasNewMatches,
      ...(args.trackMatchKeys ? { newMatchKeys: newKeys } : {}),
      scrapedAt: now,
      changes,
    });

    return { parked: false, parkReason: null, newMatchKeys: newKeys, resultId };
  },
});

/**
 * Put a check off without recording an outcome, for one that never reached
 * the scraper. False once it has been put off MAX_DEFERRED_CHECKS times
 * running: the caller then records the failure.
 *
 * `hold` is for a fault the scraper reports as its own, which only a browser
 * that will not launch raises and no page can cause. It has no limit and
 * leaves the count alone, so the monitor carries on from where it was once
 * checks work.
 */
export const deferCheck = internalMutation({
  args: { monitorId: v.id("monitors"), hold: v.optional(v.boolean()) },
  handler: async (ctx, { monitorId, hold }) => {
    const monitor = await ctx.db.get(monitorId);
    // Paused or parked while the check ran: leave it that way.
    if (!monitor || monitor.nextCheckAt === undefined || (monitor.status !== "active" && monitor.status !== "error")) return true;
    if (hold) {
      await ctx.db.patch(monitorId, { nextCheckAt: Date.now() + SCRAPER_UNREACHABLE_RETRY_MS });
      return true;
    }
    const deferredChecks = (monitor.deferredChecks ?? 0) + 1;
    if (deferredChecks > MAX_DEFERRED_CHECKS) return false;
    await ctx.db.patch(monitorId, { nextCheckAt: Date.now() + SCRAPER_UNREACHABLE_RETRY_MS, deferredChecks });
    return true;
  },
});

/** The backlog, when the oldest due check is DISPATCH_LATE_ALERT_MS late and no alert went out in the cooldown. */
export const claimDispatchLateAlert = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const due = () =>
      ctx.db
        .query("monitors")
        .withIndex("by_status_nextCheckAt", (q) => q.eq("status", "active").gte("nextCheckAt", 0).lte("nextCheckAt", now));
    const oldest = await due().first();
    if (!oldest || now - oldest.nextCheckAt! < DISPATCH_LATE_ALERT_MS) return null;
    if (!(await claimSlot(ctx, "admin:dispatch-late", DISPATCH_LATE_COOLDOWN_MS))) return null;
    return { due: (await due().take(BACKLOG_COUNT_CAP)).length, lateMs: now - oldest.nextCheckAt! };
  },
});

/** The main scheduler action — called by cron */
export const runScheduledChecks = internalAction({
  args: {},
  handler: async (ctx) => {
    const scraperUrl = process.env.SCRAPER_URL;
    const scraperKey = process.env.SCRAPER_API_KEY;

    if (!scraperUrl || !scraperKey) {
      console.error("[scheduler] SCRAPER_URL or SCRAPER_API_KEY not configured");
      return;
    }

    const monitors = await ctx.runQuery(internal.scheduler.getMonitorsDue);
    if (monitors.length === 0) return;

    console.log(`[scheduler] ${monitors.length} monitor(s) due for check`);
    if (monitors.length >= MAX_CONCURRENT_CHECKS) {
      // Every slot filled means more was due than could be dispatched. Sustained,
      // it means real intervals are stretching past what the plan promises.
      console.warn(
        `[scheduler] dispatch saturated at ${MAX_CONCURRENT_CHECKS}/min — checks are running late`
      );
      const late = await ctx.runMutation(internal.scheduler.claimDispatchLateAlert, {});
      if (late) {
        const count = late.due >= BACKLOG_COUNT_CAP ? `${late.due}+` : String(late.due);
        await ctx.scheduler.runAfter(0, internal.admin.notify, {
          text: `PageAlert: checks are running late. ${count} monitors are due, the oldest ${Math.floor(late.lateMs / 60_000)} minutes overdue. The scheduler sends ${MAX_CONCURRENT_CHECKS} a minute.`,
        });
      }
    }

    // Run checks concurrently (up to MAX_CONCURRENT_CHECKS)
    const results = await Promise.allSettled(
      monitors.map(async (monitor) => {
        const startTime = Date.now();
        // The recovery lane keeps counting past MAX_RETRIES. Cap it here: the
        // scraper rejects retryAttempt > 10 with a 400, which would park the
        // monitor for good, and forceFullExtract below keys off the exact value.
        const retryCount = Math.min(monitor.retryCount ?? 0, MAX_RETRIES);
        // This site has only ever answered through the proxy, so the direct
        // attempt is a guaranteed failure plus a wasted 2-minute backoff before
        // the alert. Probe direct occasionally in case the site drops its WAF.
        const proxyFirst = isProxyFirstHost(monitor.url);
        // The proxy cannot post a Great Walk's search, so it is always direct.
        const greatWalk = isGreatWalkForm(monitor.url);
        // Never on a retry: a direct one there is a near-certain second failure.
        const reprobeDirect =
          !greatWalk && monitor.proxyPreferred === true && !proxyFirst && retryCount === 0 && ((monitor.checkCount ?? 0) + 1) % PROXY_REPROBE_EVERY === 0;
        // A "gone" answer may have come through the proxy from a shop that
        // blocks us, so the retry that confirms it goes the same way.
        const lastGone = isPageGoneError(monitor.lastError ?? "");
        // An empty page may be a site that is down, which no proxy fixes, so
        // it gets one paid attempt and no more.
        const lastEmpty = isEmptyPageError(monitor.lastError ?? "") && retryCount === 1;
        const wantProxy =
          !greatWalk &&
          (proxyFirst ||
            (monitor.proxyPreferred === true && !reprobeDirect) ||
            (retryCount >= 1 && (isBlockedError(monitor.lastError ?? "") || lastGone || lastEmpty)));

        // An escalation is a reach for the proxy after a block; a
        // proxy-preferred check is routine traffic for a site we already know
        // needs it. Only the first kind counts against the burst cap.
        const escalation = !proxyFirst && monitor.proxyPreferred !== true;
        // A fleet-wide failure is ours, not the sites'. Escalating during a
        // scraper outage bought 113 proxy calls in one hour on 2026-09-05 and
        // fixed nothing.
        const claimProxy = async (): Promise<boolean> =>
          !(await ctx.runQuery(internal.admin.isScraperDown, {})) &&
          (await ctx.runMutation(internal.admin.reserveFallbackCall, { escalation }));
        let useProxy = wantProxy && (await claimProxy());
        let strategyLabel = "quick-check";
        try {
          const tier = await ctx.runQuery(internal.scheduler.getUserTier, { userId: monitor.userId });
          // On the 3rd attempt only, skip quick-check and go straight to full
          // extract with proxy — the AI may handle challenge content better.
          // Paid tiers only; free stays on the deterministic path with proxy.
          // Not on the 6h recovery lane (retryCount above that), or a dead URL
          // would cost an AI call four times a day forever.
          // Nor after a "gone" answer: it skips the block check, so it reads a
          // 403 or 404 page, finds nothing, and calls that a success.
          const forceFullExtract = retryCount === 2 && tier !== "free" && !lastGone;

          let checkResult: CheckOutcome;

          if (forceFullExtract) {
            strategyLabel = "forced-extract";
            checkResult = await runFullExtract(ctx, monitor, scraperUrl, scraperKey, retryCount, {
              skipQuickCheck: true,
              skipBlockCheck: true,
              useProxy,
            });
          } else {
            checkResult = await runQuickCheck(ctx, monitor, scraperUrl, scraperKey, retryCount, useProxy).catch(async (e: unknown) => {
              // A refused re-probe only says the site still needs the proxy.
              // Counted as a failure, it told the owner of a working monitor
              // that the site was blocking us.
              // By how the message starts: an AI error can say "blocked" too.
              const reason = e instanceof Error ? e.message : "";
              const refused = reason.startsWith("Site is blocking automated access") || isSlowLoadError(reason) || isEmptyPageError(reason);
              if (!reprobeDirect || !refused || !(await claimProxy())) throw e;
              console.log(`[scheduler] Re-probe of ${monitor._id} refused, using the proxy: ${reason.slice(0, 100)}`);
              useProxy = true;
              // The refusal's picture has replaced the page's, so ask for that again.
              return runQuickCheck(ctx, { ...monitor, picture: undefined }, scraperUrl, scraperKey, retryCount, useProxy);
            });
          }
          strategyLabel = checkResult.strategy;

          // Log successful check — use monitor's last known item count when totalItems is unknown
          const knownItems = (monitor.schema as { items?: unknown } | undefined)?.items;
          const displayTotalItems = checkResult.totalItems ?? (Array.isArray(knownItems) ? knownItems.length : 0);
          const strategy = `${strategyLabel}${useProxy ? "+proxy" : ""}`;
          await ctx.runMutation(internal.logs.createInternal, {
            userId: monitor.userId,
            monitorId: monitor._id,
            monitorName: monitor.name,
            url: monitor.url,
            prompt: monitor.prompt,
            status: "success",
            durationMs: Date.now() - startTime,
            itemCount: displayTotalItems,
            matchCount: checkResult.matchCount,
            retryAttempt: retryCount > 0 ? retryCount : undefined,
            strategy,
          }).catch(() => {});

          // Re-fetch monitor to pick up any user changes (muted, channels) during the long-running check
          const freshMonitor = await ctx.runQuery(internal.monitors.getInternal, { id: monitor._id });
          if (!freshMonitor || freshMonitor.muted) {
            if (!freshMonitor) console.log(`[scheduler] Monitor ${monitor._id} deleted during check, skipping notifications`);
            // Data already recorded above — just skip notifications
          } else {
            // Both paths now name the entries the user has not been told
            // about, so an alert means a genuinely new listing rather than a
            // page that merely still says what it said last time.
            const newCount = checkResult.newMatchKeys?.length ?? 0;

            // A listing in a product alerts only on its stock and price. Its
            // page often shows related items, and each would read as a match.
            if (newCount > 0 && freshMonitor.groupId === undefined) {
              // Only the items the user has not seen. On the quick-check path
              // there is nothing to narrow to, so this is the whole match set.
              const newKeys = new Set(checkResult.newMatchKeys ?? []);
              // Positions are kept because a feedback button carries an index
              // into the stored result row, not the entry itself — the filter
              // below would otherwise renumber them.
              const newWithIndex = (checkResult.matches as Record<string, unknown>[])
                .map((m, index) => ({ m, index }))
                .filter(({ m }) => newKeys.has(matchKey(m)));
              const newMatches = newWithIndex.map(({ m }) => m);
              const plural = newCount !== 1 ? "es" : "";
              const stockNote = stockNotShownNote(newMatches as ExtractedItem[], freshMonitor.schema?.matchConditions);
              const note = stockNote ? ` ${stockNote}` : "";
              const base = {
                monitorName: freshMonitor.name,
                monitorId: freshMonitor._id,
                url: freshMonitor.url,
                matchCount: newCount,
                totalItems: displayTotalItems,
                ...(stockNote ? { stockNote } : {}),
              };

              await ctx.scheduler.runAfter(0, internal.admin.notify, {
                text: `Match: ${freshMonitor.name} found ${newCount} new on ${displayHost(freshMonitor.url)} (${freshMonitor.userEmail ?? "no email"})`,
              });

              await deliverAlert(ctx, freshMonitor, {
                type: "match",
                title: `${freshMonitor.name} — ${newCount} new match${plural}`,
                inAppMessage: `Found ${newCount} new match${plural} out of ${displayTotalItems} items on ${freshMonitor.url}.${note}`,
                pushBody: `${newCount} new match${plural} out of ${displayTotalItems} items on ${displayHost(freshMonitor.url)}.${note}`,
                items: newMatches,
                email: (to, links) =>
                  ctx.runAction(internal.emails.sendMatchAlert, {
                    ...base,
                    to,
                    openUrl: links.page,
                    rate: links.rate,
                    matches: newMatches.map((m, i) => ({ ...m, url: links.item(i) })),
                    ...sprintOfferTo(tier, freshMonitor),
                  }),
                telegram: (chatId, links) =>
                  ctx.runAction(internal.telegram.sendMatchAlert, {
                    ...base,
                    url: links.page,
                    chatId,
                    matches: newWithIndex.slice(0, TELEGRAM_ALERT_ITEMS).map(({ m, index }, i) => ({
                      index,
                      url: links.item(i),
                      title: String(m.title ?? m.name ?? "Item"),
                      matchScore: typeof m.matchScore === "number" ? m.matchScore : undefined,
                    })),
                    resultId: checkResult.resultId ?? undefined,
                  }),
                discord: (webhookUrl, links) =>
                  ctx.runAction(internal.discord.sendMatchAlert, { ...base, url: links.page, webhookUrl }),
                sms: (phone) =>
                  ctx.runAction(internal.sms.sendMatchAlert, {
                    userId: freshMonitor.userId,
                    phone,
                    monitorName: freshMonitor.name,
                    monitorId: freshMonitor._id,
                    matchCount: newCount,
                  }),
              });
            }
          }
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Unknown error";
          console.error(`[scheduler] Monitor ${monitor._id} failed:`, msg);

          // Our outage, not the site's. It says nothing about the owner's
          // page, so it costs the monitor no retry and sends no alert. The
          // health poll (admin.checkScraperHealth) tells us if it lasts.
          if (isScraperUnreachable(msg) && (await ctx.runMutation(internal.scheduler.deferCheck, { monitorId: monitor._id }))) {
            return;
          }
          // The scraper says the fault is its own, so it can last as long as
          // a bad deploy does. Put off without limit; the operator hears.
          // The scraper checks its browser before it pays for a proxy fetch,
          // so the call reserved for this check was never made.
          if (isScraperFault(msg)) {
            await ctx.runMutation(internal.scheduler.deferCheck, { monitorId: monitor._id, hold: true });
            if (useProxy) await ctx.runMutation(internal.admin.releaseFallbackCall, { escalation });
            const send = await ctx.runMutation(internal.admin.claimAlertSlot, { key: "admin:scraper-fault", minIntervalMs: 60 * 60 * 1000 });
            if (send) {
              await ctx.scheduler.runAfter(0, internal.admin.notify, {
                text: `PageAlert: the scraper reports a fault of its own. Checks are put off, not counted. ${msg.slice(0, 300)}`,
              });
            }
            return;
          }

          const isTimeout =
            (e instanceof Error && e.name === "TimeoutError") ||
            msg.includes("timed out") || msg.includes("Timeout");

          // Log failed check
          const isBlocked = isBlockedError(msg);
          const failureKind = checkFailureKind(msg, isTimeout);
          const isFallbackProviderError = failureKind === "proxy_provider";
          // A block only counts against the monitor when Scrapfly itself
          // confirmed it (ERR::ASP::* via useProxy) — a Scrapfly outage or a
          // spent credit budget must never park a user's monitor.
          // Only counted on the 6h recovery lane. The fast ladder retries at 2min
          // and 8min, so counting there would park a monitor inside a single
          // Cloudflare spike — both blocks have to be hours apart to mean
          // anything.
          const confirmedProxyBlock =
            useProxy && isBlocked && !isFallbackProviderError && retryCount >= MAX_RETRIES;
          if (isFallbackProviderError) {
            const send = await ctx.runMutation(internal.admin.claimAlertSlot, { key: "admin:fallback-provider", minIntervalMs: 60 * 60 * 1000 });
            if (send) await ctx.scheduler.runAfter(0, internal.admin.notify, { text: `Scrapfly is failing: ${msg.slice(0, 300)}` });
          }
          if (failureKind === "ai_billing") {
            const send = await ctx.runMutation(internal.admin.claimAlertSlot, { key: "admin:ai-credit", minIntervalMs: 60 * 60 * 1000 });
            if (send) await ctx.scheduler.runAfter(0, internal.admin.notify, { text: `Anthropic is rejecting calls: ${msg.slice(0, 300)}` });
          }
          const failStrategy = `${strategyLabel}${useProxy ? "+proxy" : ""}`;
          // Only on the fast ladder: a monitor already in error retries every
          // 6h for up to a week, and each repeat would say nothing new.
          if (retryCount < MAX_RETRIES) await ctx.scheduler.runAfter(0, internal.analytics.capture, {
            distinctId: monitor.userId,
            event: "check_failed",
            properties: {
              kind: failureKind,
              domain: displayHost(monitor.url),
              strategy: failStrategy,
              retry: String(retryCount),
              error: msg.slice(0, 200),
            },
          });
          await ctx.runMutation(internal.logs.createInternal, {
            userId: monitor.userId,
            monitorId: monitor._id,
            monitorName: monitor.name,
            url: monitor.url,
            prompt: monitor.prompt,
            status: failureKind === "timeout" ? "timeout" : "error",
            durationMs: Date.now() - startTime,
            error: msg,
            retryAttempt: retryCount > 0 ? retryCount : undefined,
            blocked: failureKind === "blocked" || undefined,
            blockReason: failureKind === "blocked" ? msg.slice(0, 200) : undefined,
            strategy: failStrategy,
          }).catch(() => {});

          // Notify once, on the transition into error. Recovery-lane retries
          // keep failing with retryCount past MAX_RETRIES and must stay quiet.
          const nextRetryCount = (monitor.retryCount ?? 0) + 1;
          const willError = nextRetryCount >= MAX_RETRIES && monitor.status !== "error";
          // A monitor that flaps back into error within a week still gets its
          // in-app notice, which costs nothing and keeps a record of the
          // outage, but nothing that lands in an inbox or on a phone.
          const errorAlertCoolingDown =
            Date.now() - (monitor.lastErrorAlertAt ?? 0) < ERROR_ALERT_COOLDOWN_MS;

          const outcome = await ctx.runMutation(internal.scheduler.recordCheckResult, {
            monitorId: monitor._id,
            hasNewMatches: false,
            matchCount: 0,
            totalItems: 0,
            matches: [],
            error: msg,
            confirmedProxyBlock,
          });
          // Parking almost always happens while the monitor is already in
          // "error", which willError deliberately stays quiet about. Without
          // this the monitor stops being checked and nobody is told.
          const parked = outcome?.parked === true;
          const parkReason = outcome?.parkReason ?? null;

          // Re-fetch for fresh muted/channel state
          if (parked || willError) {
            const freshErrMonitor = await ctx.runQuery(internal.monitors.getInternal, { id: monitor._id });
            // A park still gets through mute: mute stops "what we found",
            // and this says we have stopped looking.
            if (freshErrMonitor && (parked || !freshErrMonitor.muted)) {
              const coolingDown = !parked && errorAlertCoolingDown;
              const channels = alertChannels(freshErrMonitor.notificationChannels);
              const hasAnyChannel = channels.hasAnyChannel;

              // Looked up before the sends so the email knows whether to nudge
              // the user towards Telegram. Not gated on shouldSend: a user who
              // already has Telegram must not be told to go connect it.
              const telegramSetting = await ctx.runQuery(internal.scheduler.getNotificationSetting, {
                userId: freshErrMonitor.userId,
                channel: "telegram",
              });
              const telegramConnected = !!(telegramSetting?.enabled && telegramSetting.target);

              // A product's listings tend to fail together, when the fault is
              // ours or the network's. The product sends one error alert for
              // them, claimed only by a listing that can deliver it. A park is
              // final, so each listing still sends its own. Both are named
              // after the product and the listing's site.
              const canDeliver = async () => {
                if (channels.shouldSend("email") && freshErrMonitor.userEmail) return true;
                if (channels.shouldSend("telegram") && telegramConnected) return true;
                if (channels.shouldSend("push")) {
                  const subs = await ctx.runQuery(internal.pushSubscriptions.listForUser, { userId: freshErrMonitor.userId });
                  if (subs.length > 0) return true;
                }
                if (!channels.shouldSend("discord")) return false;
                const discord = await ctx.runQuery(internal.scheduler.getNotificationSetting, {
                  userId: freshErrMonitor.userId,
                  channel: "discord",
                });
                return !!(discord?.enabled && discord.target);
              };
              const groupId = freshErrMonitor.groupId;
              const productName =
                groupId === undefined
                  ? null
                  : parked
                    ? await ctx.runQuery(internal.monitorGroups.nameOf, { id: groupId })
                    : !coolingDown && (await canDeliver())
                      ? await ctx.runMutation(internal.monitorGroups.claimErrorAlert, { id: groupId })
                      : null;
              const quiet = coolingDown || (groupId !== undefined && !parked && productName === null);
              const alertName = productName
                ? `${productName} on ${displayHost(freshErrMonitor.url)}`
                : freshErrMonitor.name;
              const shouldSend = (channel: string) => !quiet && channels.shouldSend(channel);
              // When this was the product's last working page, nothing
              // watches the product now, and the user should hear it.
              const productDown =
                groupId !== undefined && (await ctx.runQuery(internal.monitorGroups.workingListings, { id: groupId })) === 0
                  ? ` None of ${productName ?? (await ctx.runQuery(internal.monitorGroups.nameOf, { id: groupId })) ?? "this product"}'s shop pages is working now.`
                  : "";
              const errorText = `${msg}${productDown}`;

              if (!parked && !quiet) {
                await ctx.runMutation(internal.scheduler.markErrorAlertSent, {
                  monitorId: freshErrMonitor._id,
                }).catch(() => {});
              }

              // In-app notification (unless all channels explicitly disabled)
              if (parked || hasAnyChannel) await ctx.runMutation(internal.userNotifications.create, {
                userId: freshErrMonitor.userId,
                monitorId: freshErrMonitor._id,
                channel: "in_app",
                title: `${freshErrMonitor.name} — ${parked ? "Checks stopped" : "Error"}`,
                message: parked ? `${freshErrMonitor.lastError ?? msg}${productDown}` : errorText,
              }).catch(() => {});

              // A park overrides channel selection on push for the same reason
              // it does on email below: it is the last thing we will ever say
              // about this monitor, so it should not be silently suppressed.
              if (parked || shouldSend("push")) {
                await ctx.runAction(internal.push.sendToUser, {
                  userId: freshErrMonitor.userId,
                  monitorId: freshErrMonitor._id,
                  title: `${alertName} — ${parked ? "Checks stopped" : "Error"}`,
                  body: truncateForPush(parked ? `${freshErrMonitor.lastError ?? msg}${productDown}` : errorText),
                  kind: "error",
                }).catch(() => {});
              }

              // Email is the one channel a park overrides selection on: it is the
              // only one every user has. Telegram and Discord stay opt-in below,
              // so a park still reaches everyone without spamming a channel
              // someone deliberately turned off for this monitor.
              if ((parked || shouldSend("email")) && freshErrMonitor.userEmail) {
                if (parked) {
                  await ctx.runAction(internal.emails.sendMonitorStoppedAlert, {
                    to: freshErrMonitor.userEmail,
                    monitorName: alertName,
                    monitorId: freshErrMonitor._id,
                    url: freshErrMonitor.url,
                    reason: parkReason ?? PARK_REASON_PROXY_BLOCKED,
                    telegramConnected,
                    offerStores: convertibleToProduct(freshErrMonitor),
                  }).catch(() => {});
                } else {
                  await ctx.runAction(internal.emails.sendErrorAlert, {
                    to: freshErrMonitor.userEmail,
                    monitorName: alertName,
                    monitorId: freshErrMonitor._id,
                    url: freshErrMonitor.url,
                    error: errorText,
                  }).catch(() => {});
                }
              }

              // Telegram
              if (shouldSend("telegram") && telegramSetting?.enabled && telegramSetting.target) {
                if (parked) {
                  await ctx.runAction(internal.telegram.sendMonitorStoppedAlert, {
                    chatId: telegramSetting.target,
                    monitorName: alertName,
                    monitorId: freshErrMonitor._id,
                    url: freshErrMonitor.url,
                    reason: parkReason ?? PARK_REASON_PROXY_BLOCKED,
                  }).catch(() => {});
                } else {
                  await ctx.runAction(internal.telegram.sendErrorAlert, {
                    chatId: telegramSetting.target,
                    monitorName: alertName,
                    monitorId: freshErrMonitor._id,
                    url: freshErrMonitor.url,
                    error: errorText,
                  }).catch(() => {});
                }
              }

              // Discord
              if (shouldSend("discord")) {
                const discordSetting = await ctx.runQuery(internal.scheduler.getNotificationSetting, {
                  userId: freshErrMonitor.userId,
                  channel: "discord",
                });
                if (discordSetting?.enabled && discordSetting.target) {
                  if (parked) {
                    await ctx.runAction(internal.discord.sendMonitorStoppedAlert, {
                      webhookUrl: discordSetting.target,
                      monitorName: alertName,
                      monitorId: freshErrMonitor._id,
                      url: freshErrMonitor.url,
                      reason: parkReason ?? PARK_REASON_PROXY_BLOCKED,
                    }).catch(() => {});
                  } else {
                    await ctx.runAction(internal.discord.sendErrorAlert, {
                      webhookUrl: discordSetting.target,
                      monitorName: alertName,
                      monitorId: freshErrMonitor._id,
                      url: freshErrMonitor.url,
                      error: errorText,
                    }).catch(() => {});
                  }
                }
              }
            }
          }
        }
      })
    );

    const succeeded = results.filter((r) => r.status === "fulfilled").length;
    const failed = results.filter((r) => r.status === "rejected").length;
    if (failed > 0) {
      console.log(`[scheduler] Done: ${succeeded} ok, ${failed} failed`);
    }
  },
});

/** One listing entry the scraper's keyword filter picked out of the page. */
type QuickCheckCandidate = {
  title: string;
  url: string | null;
  price: number | null;
  snippet: string;
};

type ScoredCandidate = QuickCheckCandidate & {
  /** Null means the judgement never came back — distinct from having scored badly. */
  matchScore: number | null;
  matchReason: string;
  /** Only when stock was asked for. Price is in minor units. */
  stock?: { inStock: boolean | null; price: number | null; currency: string | null };
};

/** What readFresh needs from the entries a check judged and those it alerted on. */
function judgedEntries(scored: ScoredCandidate[], matches: Record<string, unknown>[]): JudgedEntry[] {
  const matched = new Set(matches.map(matchKey));
  return scored.map((c) => ({
    title: c.title,
    url: c.url,
    price: c.price,
    snippet: c.snippet,
    matched: matched.has(matchKey(c)),
    turnedDown: !alertsOnScore(c.matchScore),
    ...(c.stock ? { inStock: c.stock.inStock } : {}),
    currency: printedCurrency(c.snippet, c.price),
  }));
}

/**
 * Entries on the page now that the AI passed, leaving out any read as sold
 * out. The count the user sees, so never the keyword filter's hits.
 */
function passingCount(keys: string[], passed: Set<string>, soldOut: string[] = []): number {
  const out = new Set(soldOut);
  return keys.filter((k) => passed.has(k) && !out.has(k)).length;
}

/** Entries judged in one check. The rest keep their place in the seen set and wait their turn. */
const MAX_SCORED_PER_CHECK = 25;

/**
 * Sold-out entries judged again in one check, out of MAX_SCORED_PER_CHECK.
 * Capped so a page full of sold-out matches leaves room for new entries.
 */
const MAX_SOLD_OUT_RECHECKS = 5;

/**
 * Entries named individually in a Telegram alert. Each one carries its own
 * pair of feedback buttons, and a keyboard taller than this stops being
 * something anyone reads on a phone.
 */
const TELEGRAM_ALERT_ITEMS = 3;

type CheckOutcome = {
  hasMatch: boolean;
  matchCount: number;
  matches: unknown[];
  totalItems: number | null;
  strategy: string;
  /** Matched entries the user has not been told about. Both check paths supply it. */
  newMatchKeys?: string[];
  /** The stored result row these matches live in — what a feedback button points at. */
  resultId?: string | null;
};

/** Store the picture in a scraper's answer, if it sent one. The check goes on without it if that fails. */
async function keepPicture(
  ctx: Pick<ActionCtx, "runMutation" | "storage">,
  monitor: Doc<"monitors">,
  answer: string | { picture?: PagePicture },
  failed: boolean
): Promise<void> {
  try {
    const { picture } = (typeof answer === "string" ? JSON.parse(answer) : answer) as { picture?: PagePicture };
    if (!picture) return;
    const jpeg = Uint8Array.from(atob(picture.jpeg), (c) => c.charCodeAt(0));
    const file = await ctx.storage.store(new Blob([jpeg], { type: "image/jpeg" }));
    await ctx
      .runMutation(internal.pictures.save, {
        monitorId: monitor._id, url: monitor.url, name: monitor.name, prompt: monitor.prompt, file, of: picture.of, failed, drawn: picture.drawn,
      })
      .catch(async (e: unknown) => {
        // Nothing points at it, so nothing else would ever delete it.
        await ctx.storage.delete(file);
        throw e;
      });
  } catch (e) {
    console.warn(`[scheduler] No picture kept for ${monitor._id}:`, e instanceof Error ? e.message : e);
  }
}

/** Hash of the text last pictured, or "" when any new picture is wanted: a failure's may show the same words. */
const picturedText = ({ picture }: Doc<"monitors">): string => (picture && !picture.failed ? picture.of : "");

async function runQuickCheck(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ctx: { runMutation: (ref: any, args: any) => Promise<any>; storage: ActionCtx["storage"] },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  monitor: any,
  scraperUrl: string,
  scraperKey: string,
  retryAttempt = 0,
  useProxy = false
): Promise<CheckOutcome> {
  // No schema means the first extract never succeeded. A quick-check with
  // empty conditions matches any accessible page, so do the extract instead.
  if (!monitor.schema) {
    return runFullExtract(ctx, monitor, scraperUrl, scraperKey, retryAttempt, { useProxy, skipQuickCheck: true });
  }

  // A stale schema may describe another page (the URL was edited), so its
  // product title cannot be trusted until the drift refresh below re-reads it.
  const driftDue = shouldEscalateToAI(monitor);
  const readsProduct = wantsProductRead(monitor) && !driftDue;

  const matchConditions = monitor.schema?.matchConditions ?? {};

  const res = await fetch(`${scraperUrl}/api/quick-check`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": scraperKey,
    },
    body: JSON.stringify({
      url: monitor.url,
      about: `${monitor.name} ${monitor.prompt}`,
      matchConditions,
      pictureUnless: picturedText(monitor),
      ...(retryAttempt > 0 ? { retryAttempt } : {}),
      ...(useProxy ? { useProxy: true } : {}),
      ...(readsProduct ? { productTitle: productTitle(monitor) } : {}),
      ...(driftDue ? { includeText: true } : {}),
    }),
    // Longer than the scraper's own waits: up to 75s for the proxy, 20s for a browser slot, 30s to load the page.
    signal: AbortSignal.timeout(useProxy ? 135_000 : 90_000),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    await keepPicture(ctx, monitor, body, true);
    throw new Error(scraperFailure(res.status, body, "Scraper error"));
  }

  const result = await res.json();
  await keepPicture(ctx, monitor, result, !result.accessible);

  if (!result.accessible) {
    const reason = result.blocked
      ? `Site is blocking automated access: ${result.blockReason ?? "anti-bot protection detected"}. Try a different URL or check if the site requires login.`
      : `${EMPTY_PAGE}. The page may be down or require JavaScript that couldn't load.`;
    throw new Error(reason);
  }

  const contentHash: string | undefined = result.contentHash;

  // The product's entry went into the seen set on the first check and is
  // never judged again below, so a restock would go unseen. Re-read it
  // whenever its own text changes. Placed before the unchanged short-circuit
  // so a monitor that has just switched an alert on takes its baseline
  // even on a page that has not moved.
  let productChange: PriceChange | undefined;
  const held = monitor.lastSeen?.pendingPrice !== undefined || monitor.lastSeen?.pendingCurrency !== undefined;
  if (readsProduct && result.product && (held || result.product.hash !== monitor.productFingerprint)) {
    if (result.product.matched === false) {
      console.warn(`[scheduler] Quick check ${monitor._id}: product title not on the page, reading around the first price`);
    }
    productChange = await readProduct(ctx, monitor, result.product, scraperUrl, scraperKey);
  }

  // Cheap short-circuit: content identical to the last scan — record the
  // check happened and stop. No result row, no match notifications. Not
  // once a wrong-page hold has run out: the read after that ends it, and an
  // unchanged page would otherwise never get one. Not when this read has
  // just confirmed a held price either: History has yet to record it. Nor
  // before the seen set exists: left unset, the page's first change would
  // only fill it, and whatever had just appeared would never alert.
  const holdRanOut = monitor.wrongPageSince !== undefined && Date.now() - monitor.wrongPageSince >= WRONG_PAGE_HOLD_MS;
  if (contentHash && contentHash === monitor.contentFingerprint && monitor.candidateKeys !== undefined && !holdRanOut && !productChange) {
    await ctx.runMutation(internal.scheduler.recordCheckResult, {
      monitorId: monitor._id,
      hasNewMatches: false,
      matchCount: monitor.matchCount ?? 0,
      totalItems: 0,
      matches: [],
      unchanged: true,
      usedProxy: useProxy,
    });
    console.log(`[scheduler] Quick check ${monitor._id}: content unchanged, skipping`);
    return { hasMatch: false, matchCount: monitor.matchCount ?? 0, matches: [], totalItems: null, strategy: "unchanged" };
  }

  // Content changed (or no fingerprint stored yet). The AI only re-reads the
  // page on the drift refresh — see shouldEscalateToAI.
  if (driftDue) {
    console.log(`[scheduler] Quick check ${monitor._id}: schema is stale, running AI drift re-extract`);
    return runFullExtract(ctx, monitor, scraperUrl, scraperKey, retryAttempt, {
      // Page was fetched and accessible moments ago — skip the redundant pre-check
      skipQuickCheck: true,
      useProxy,
      contentHash,
      // Same scrape the extract would make. The scraper sends none for a
      // very long page, or if it predates includeText, and the extract then
      // fetches the page itself.
      ...(typeof result.text === "string" ? { scrapedText: result.text } : {}),
    });
  }

  // A scraper still answering the previous response shape — this Convex
  // deploy landing before the scraper's. Reading that as "no entries match"
  // would blank the seen set, and every listing on the page would then read
  // as a new arrival the moment the scraper caught up, alerting on all of
  // them. Record the check and change nothing.
  if (!Array.isArray(result.candidates)) {
    console.error(`[scheduler] Quick check ${monitor._id}: scraper returned no candidates field — deploy the scraper before Convex`);
    await ctx.runMutation(internal.scheduler.recordCheckResult, {
      monitorId: monitor._id,
      hasNewMatches: false,
      matchCount: monitor.matchCount ?? 0,
      totalItems: 0,
      matches: [],
      unchanged: true,
      usedProxy: useProxy,
    });
    return { hasMatch: false, matchCount: monitor.matchCount ?? 0, matches: [], totalItems: null, strategy: "awaiting-scraper" };
  }

  // Entries the keyword filter picked, each one a single listing rather than
  // the whole page. See matchPageSegments in @prowl/shared.
  const candidates = result.candidates as QuickCheckCandidate[];
  const totalEntries = typeof result.totalEntries === "number" ? result.totalEntries : candidates.length;
  const blacklist = (monitor.blacklistedItems ?? []) as string[];
  const visible = dedupeByKey(filterBlacklisted(candidates, blacklist));
  const candidatesCut = candidates.length === MAX_PAGE_CANDIDATES;

  const candidateKeys = visible.map(matchKey).filter(Boolean);
  // Entries already seen last check are not worth judging again, whatever the
  // verdict was. Seeding on a monitor with no baseline returns nothing, so
  // this shipping does not alert anyone about listings already on the page.
  // A product's listing never alerts on its page's entries, so none is judged.
  const listsProduct = monitor.groupId !== undefined;
  const unseenKeys = new Set(listsProduct ? [] : newMatchKeys(monitor.candidateKeys, candidateKeys));

  // A seen entry is never judged again, so one that was sold out would never
  // alert on its restock. When the prompt asks for stock, sold-out entries
  // whose own text has changed are judged again, up to MAX_SOLD_OUT_RECHECKS
  // a check, in turn, and new entries take the rest of the slots. Unchanged
  // text cannot be a restock, so it costs nothing. A product page with a
  // stock alert is left out: that alert already reports the restock.
  const asksStock = matchConditions.inStockOnly === true;
  const stockAlerted = readsProduct && monitor.alertOn?.backInStock === true;
  const lastSoldOut: string[] = asksStock && !stockAlerted && !listsProduct ? (monitor.soldOutKeys ?? []) : [];
  const readSoldOutText = new Set<string>(monitor.soldOutTextHashes ?? []);
  const byKey = new Map(visible.map((c) => [matchKey(c), c]));
  const recheck = lastSoldOut
    .filter((k) => byKey.has(k) && !unseenKeys.has(k) && !readSoldOutText.has(entryTextHash(byKey.get(k)!)))
    .slice(0, MAX_SOLD_OUT_RECHECKS)
    .map((k) => byKey.get(k)!);
  const unseen = visible
    .filter((c) => unseenKeys.has(matchKey(c)))
    .slice(0, MAX_SCORED_PER_CHECK - recheck.length);

  // A seen entry is judged once, so an offer whose price later moves into
  // the user's range would never alert. One that has not passed is judged
  // again when its price changes, in the slots left over, if the prompt
  // bounds the price. Left out: a product's listing, which never alerts on
  // its page's entries; a product page whose product read already alerts on
  // price; and the sold-out queue, which the rechecks above judge.
  // Rows from before passedKeys fall back to the last full read's matches.
  const alertedKeys = new Set<string>(monitor.passedKeys ?? monitor.matchedKeys ?? []);
  const lastPrice = new Map<string, number>(
    ((monitor.candidatePrices ?? []) as { key: string; price: number }[]).map((p) => [p.key, p.price])
  );
  const queuedSoldOut = new Set(lastSoldOut);
  const boundsPrice = matchConditions.priceMax !== undefined || (matchConditions.priceMin ?? 0) > 0;
  const repricedAll =
    listsProduct || readsProduct || !boundsPrice
      ? []
      : visible.filter((c) => {
          const k = matchKey(c);
          const was = lastPrice.get(k);
          return !unseenKeys.has(k) && !alertedKeys.has(k) && !queuedSoldOut.has(k) && c.price !== null && was !== undefined && was !== c.price;
        });
  const repriced = repricedAll.slice(0, MAX_SCORED_PER_CHECK - recheck.length - unseen.length);

  // New entries past the per-check cap stay out of the seen set so the next
  // check picks them up. Recording them as seen alongside the ones actually
  // judged would drop them silently and for good.
  const judged = new Set(unseen.map(matchKey));
  const seenAfterCheck = candidateKeys.filter((k) => !unseenKeys.has(k) || judged.has(k));

  /**
   * Each entry's price now, except a repriced one this check did not judge,
   * which keeps its old price so the change is still there next check.
   */
  const pricesAfterCheck = (notJudged: Set<string>) =>
    visible.flatMap((c) => {
      const key = matchKey(c);
      const price = notJudged.has(key) ? lastPrice.get(key) : c.price;
      return key && typeof price === "number" ? [{ key, price }] : [];
    });

  if (unseen.length === 0 && recheck.length === 0 && repriced.length === 0) {
    // On the page the full read saw, its count stands: it also counted
    // matches with no link, which are never candidates here.
    const asRead = monitor.candidateKeys === undefined && contentHash !== undefined && contentHash === monitor.contentFingerprint;
    const matchCount = asRead ? (monitor.matchCount ?? 0) : passingCount(candidateKeys, alertedKeys, monitor.soldOutKeys);
    await ctx.runMutation(internal.scheduler.recordCheckResult, {
      monitorId: monitor._id,
      hasNewMatches: false,
      matchCount,
      totalItems: totalEntries,
      matches: [],
      contentFingerprint: contentHash,
      candidateKeys: seenAfterCheck,
      candidatesCut,
      candidatePrices: pricesAfterCheck(new Set()),
      entryPrices: result.entryPrices,
      productChange,
      usedProxy: useProxy,
    });
    console.log(`[scheduler] Quick check ${monitor._id}: ${visible.length} candidate(s), none new`);
    return { hasMatch: false, matchCount, matches: [], totalItems: totalEntries, strategy: "quick-check", newMatchKeys: [] };
  }

  // Only new entries, sold-out rechecks and price changes reach the AI, and
  // only their own text does. A page that has not changed costs nothing.
  const scored = await scoreQuickCheckCandidates([...unseen, ...recheck, ...repriced], monitor, scraperUrl, scraperKey, asksStock);
  // A repriced entry was already judged once. Unjudged now, it must not slip
  // through as an unscored new entry would, and waits for the next check.
  const repricedKeys = new Set(repriced.map(matchKey));
  const repricedUnjudged = new Set(scored.filter((c) => repricedKeys.has(matchKey(c)) && c.matchScore === null).map(matchKey));
  const rechecked = new Set(recheck.map(matchKey));
  // Read as sold out: never alerts, whatever it scored. A recheck needs a
  // read that says it is back, so a failed or blank read leaves it sold out.
  const soldOutStill = (c: ScoredCandidate) =>
    asksStock && (c.stock?.inStock === false || (rechecked.has(matchKey(c)) && c.stock?.inStock !== true));
  // With stock asked for, a new entry the scorer did not judge could be sold
  // out. It stays unseen so the next check judges it, as past the per-check cap.
  const unjudged = new Set(
    asksStock ? scored.filter((c) => c.matchScore === null && unseenKeys.has(matchKey(c))).map(matchKey) : []
  );
  const currency = listingCurrency(monitor.schema);
  // Carries the stock read the way a full read's items do, so the alert can
  // say when stock was asked for and not shown.
  const matches = scored
    .filter((c) => alertsOnScore(c.matchScore) && !soldOutStill(c) && !unjudged.has(matchKey(c)) && !repricedUnjudged.has(matchKey(c)))
    .map((c) => ({
      ...c,
      ...(asksStock ? { inStock: c.stock?.inStock ?? null } : {}),
      // The check may read only a "$", so the alert's currency comes from the last full read.
      ...(currency && currencyFits(printedCurrency(c.snippet, c.price), currency) ? { currency } : {}),
    }));
  // Queued whatever it scored: the scorer marks an entry down for being sold
  // out when the prompt wants stock, so a low score cannot tell an unwanted
  // entry from a wanted one that is sold out.
  const soldOut = scored.filter(soldOutStill).map(matchKey);
  // Those not judged this time go first, so the next check takes them.
  const judgedNow = new Set(scored.map(matchKey));
  const soldOutKeys = [...lastSoldOut.filter((k) => byKey.has(k) && !judgedNow.has(k)), ...soldOut];
  // Any stock read that came back records the entry's text, so it waits for
  // that text to change. A failed read records none, so it is tried again.
  const scoredByKey = new Map(scored.map((c) => [matchKey(c), c]));
  const soldOutTextHashes = soldOutKeys.flatMap((k) => {
    const text = entryTextHash(byKey.get(k)!);
    const read = scoredByKey.get(k);
    return (read ? read.stock !== undefined : readSoldOutText.has(text)) ? [text] : [];
  });

  const keptSoldOut = asksStock && !stockAlerted ? soldOutKeys : monitor.soldOutKeys;
  const matchCount = passingCount(candidateKeys, new Set([...alertedKeys, ...matches.map(matchKey)]), keptSoldOut);
  const repricedLater = new Set([...repricedAll.slice(repriced.length).map(matchKey), ...repricedUnjudged]);
  // An entry left for the next check needs that check to look, and an
  // unchanged page stops one early. So this page is not recorded as read.
  const leftForNext =
    unjudged.size > 0 ||
    judged.size < unseenKeys.size ||
    repricedLater.size > 0 ||
    soldOutTextHashes.length < soldOutKeys.length;
  const outcome = await ctx.runMutation(internal.scheduler.recordCheckResult, {
    monitorId: monitor._id,
    hasNewMatches: matches.length > 0,
    matchCount,
    totalItems: totalEntries,
    matches,
    // Deliberately not `items`: that field is the AI's model of the whole
    // page, and change detection diffs it against the previous check. Handing
    // it this check's handful of new entries would read as the rest of the
    // page having been removed.
    scoredCandidates: scored,
    contentFingerprint: leftForNext ? undefined : contentHash,
    candidateKeys: seenAfterCheck.filter((k) => !unjudged.has(k)),
    candidatesCut,
    candidatePrices: pricesAfterCheck(repricedLater),
    entryPrices: result.entryPrices,
    productChange,
    // Left alone while a stock alert covers the restock, so the queue is
    // still there if that alert is turned off.
    ...(asksStock && !stockAlerted ? { soldOutKeys, soldOutTextHashes } : {}),
    usedProxy: useProxy,
  });

  console.log(
    `[scheduler] Quick check ${monitor._id}: ${visible.length} candidate(s), ${unseen.length} new, ${recheck.length} sold out rechecked, ${repriced.length} repriced, ${matches.length} above threshold`
  );

  return {
    hasMatch: matches.length > 0,
    matchCount,
    matches,
    totalItems: totalEntries,
    strategy: "quick-check",
    newMatchKeys: matches.map(matchKey),
    resultId: outcome?.resultId ?? null,
  };
}

/**
 * Ask the scraper to judge entries against the user's own words.
 *
 * A scoring failure must not silence a monitor, so entries come back with a
 * null score, which the caller lets through: the keyword filter already
 * vouched for them, and the judgement narrows further, it does not grant the
 * match. When the prompt asks for stock, the caller holds new ones back for
 * the next check instead: unjudged, they could be sold out.
 */
async function scoreQuickCheckCandidates(
  candidates: QuickCheckCandidate[],
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  monitor: any,
  scraperUrl: string,
  scraperKey: string,
  readStock = false
): Promise<ScoredCandidate[]> {
  const unscored: ScoredCandidate[] = candidates.map((c) => ({ ...c, matchScore: null, matchReason: "" }));
  try {
    const res = await fetch(`${scraperUrl}/api/score`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": scraperKey },
      body: JSON.stringify({
        prompt: monitor.prompt,
        name: monitor.name,
        userId: monitor.userId,
        candidates,
        ...(readStock ? { readStock: true } : {}),
      }),
      // Opus scores with a little thinking: about 9s at p90 in the 15/11/2026
      // eval. A timeout leaves every entry unscored, so the margin is wide.
      signal: AbortSignal.timeout(90_000),
    });
    if (!res.ok) {
      console.warn(`[scheduler] Scoring failed for ${monitor._id} (${res.status}) — alerting unscored`);
      return unscored;
    }
    const body = await res.json();
    return Array.isArray(body.scored) && body.scored.length === candidates.length
      ? (body.scored as ScoredCandidate[])
      : unscored;
  } catch (e) {
    console.warn(`[scheduler] Scoring errored for ${monitor._id}: ${(e as Error).message} — alerting unscored`);
    return unscored;
  }
}

/** Texts remembered per monitor. Coolblue rotates about 12, and a countdown never repeats one. */
const MAX_PRODUCT_READINGS = 30;

/**
 * The last reading of the product's text, if it said what is already known.
 *
 * A text that said anything else is read again rather than replayed: one
 * misread would otherwise send the same false alert each time it came round.
 * So is any text while a price or currency waits to be confirmed.
 */
function knownReading(monitor: Doc<"monitors">, hash: string) {
  const seen = monitor.lastSeen ?? {};
  if (seen.pendingPrice !== undefined || seen.pendingCurrency !== undefined) return undefined;
  return monitor.productReadings?.find(
    (r) =>
      r.hash === hash &&
      r.inStock === (seen.inStock ?? null) &&
      r.price === (seen.price ?? null) &&
      r.currency === (seen.currency ?? null)
  );
}

/**
 * Read stock and price for a single-product monitor's one product.
 *
 * A failed read still stores the fingerprint, as an unknown reading, so the
 * next attempt waits for the next change. Retrying on every check instead
 * would bill a call per check for as long as the failure lasts. The cost is
 * that a restock landing on a failed read is only seen on the next change.
 */
async function readProduct(
  ctx: Pick<ActionCtx, "runMutation">,
  monitor: Doc<"monitors">,
  product: { excerpt: string; hash: string },
  scraperUrl: string,
  scraperKey: string
): Promise<PriceChange | undefined> {
  const known = knownReading(monitor, product.hash);
  if (known) {
    // Recorded like a paid read: it moves the fingerprint on, and puts the
    // price and stock back where a full read has cleared them.
    const { hash, ...reading } = known;
    await ctx.runMutation(internal.scheduler.recordProductRead, { monitorId: monitor._id, url: monitor.url, productFingerprint: hash, ...reading });
    return undefined;
  }
  const [scored] = await scoreQuickCheckCandidates(
    [{ title: productTitle(monitor), url: monitor.url, price: null, snippet: product.excerpt }],
    monitor,
    scraperUrl,
    scraperKey,
    true
  );
  if (!scored?.stock) {
    console.warn(`[scheduler] Product read for ${monitor._id} came back without stock — retrying on the next change`);
  }
  const { change } = await ctx.runMutation(internal.scheduler.recordProductRead, {
    monitorId: monitor._id,
    url: monitor.url,
    productFingerprint: product.hash,
    matched: scored !== undefined && scored.matchScore !== null && alertsOnScore(scored.matchScore),
    failed: !scored?.stock,
    ...(scored?.stock ?? { inStock: null, price: null, currency: null }),
  });
  return change;
}

async function runFullExtract(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ctx: { runMutation: (ref: any, args: any) => Promise<any>; storage: ActionCtx["storage"] },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  monitor: any,
  scraperUrl: string,
  scraperKey: string,
  retryAttempt = 0,
  opts: {
    /** Skip the accessibility pre-check (caller just fetched the page) */
    skipQuickCheck?: boolean;
    /** Tell the scraper to attempt extraction even on anti-bot challenge pages */
    skipBlockCheck?: boolean;
    useProxy?: boolean;
    /** Fingerprint already computed by the caller's quick-check */
    contentHash?: string;
    /** Page text the caller's quick-check fetched, so the extract skips its own fetch */
    scrapedText?: string;
  } = {}
): Promise<CheckOutcome> {
  const { skipQuickCheck = false, skipBlockCheck = false, useProxy = false } = opts;
  let contentHash = opts.contentHash;
  const strategy = skipBlockCheck ? "forced-extract" : "ai-extract";

  // Skip the accessibility pre-check when forced (e.g., on retry after anti-bot detection)
  // — go straight to the AI extract which may handle partial/challenge content better
  if (!skipQuickCheck) {
    // First check page is accessible before burning AI credits
    const quickRes = await fetch(`${scraperUrl}/api/quick-check`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": scraperKey,
      },
      body: JSON.stringify({
        url: monitor.url,
        about: `${monitor.name} ${monitor.prompt}`,
        matchConditions: monitor.schema?.matchConditions ?? {},
        ...(retryAttempt > 0 ? { retryAttempt } : {}),
        ...(useProxy ? { useProxy: true } : {}),
      }),
      signal: AbortSignal.timeout(90_000),
    });

    if (quickRes.ok) {
      const quickResult = await quickRes.json();
      if (!quickResult.accessible) {
        // Soft failure — don't count as retry, just skip the re-extract
        console.log(`[scheduler] Skipping re-extract for ${monitor._id}: page inaccessible`);
        await ctx.runMutation(internal.scheduler.recordCheckResult, {
          monitorId: monitor._id,
          hasNewMatches: false,
          matchCount: monitor.matchCount ?? 0,
          totalItems: 0,
          matches: [],
          // No error field — this is informational, not a retry-worthy failure
        });
        return { hasMatch: false, matchCount: 0, matches: [], totalItems: null, strategy };
      }
      contentHash = quickResult.contentHash ?? contentHash;
    }
  } else {
    console.log(`[scheduler] Skipping quick-check for ${monitor._id} (retry ${retryAttempt}, forced full extract)`);
  }

  // Page is accessible — do the full AI extraction
  const res = await fetch(`${scraperUrl}/api/extract`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": scraperKey,
    },
    body: JSON.stringify({
      url: monitor.url,
      about: `${monitor.name} ${monitor.prompt}`,
      prompt: monitor.prompt,
      userId: monitor.userId,
      pictureUnless: picturedText(monitor),
      ...(retryAttempt > 0 ? { retryAttempt } : {}),
      ...(skipBlockCheck ? { skipBlockCheck: true } : {}),
      ...(useProxy ? { useProxy: true } : {}),
      ...(opts.scrapedText !== undefined ? { scrapedText: opts.scrapedText } : {}),
    }),
    signal: AbortSignal.timeout(120_000),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    await keepPicture(ctx, monitor, body, true);
    throw new Error(scraperFailure(res.status, body, "AI extract failed"));
  }

  const result = await res.json();
  // A forced read goes on past a block.
  await keepPicture(ctx, monitor, result, result.blocked === true);
  contentHash = result.contentHash ?? contentHash;

  // If low confidence + no items, keep existing schema
  const confidence = result.schema?.insights?.confidence ?? 100;
  if (confidence <= 10 && (result.totalItems ?? 0) === 0) {
    // With no schema to fall back on this is a real failure: recording it
    // as success would mark the monitor active with nothing to watch.
    if (!monitor.schema) {
      throw new Error("AI could not find anything to watch on this page - try a more specific prompt");
    }
    // Soft failure — don't count as retry. Keep the old fingerprint so the
    // next drift refresh gets another go at it.
    console.log(`[scheduler] Re-extract ${monitor._id}: low confidence (${confidence}%), keeping existing schema`);
    await ctx.runMutation(internal.scheduler.recordCheckResult, {
      monitorId: monitor._id,
      hasNewMatches: false,
      matchCount: monitor.matchCount ?? 0,
      totalItems: 0,
      matches: [],
      aiExtracted: true,
      // No error field — informational, not retry-worthy
    });
    return { hasMatch: false, matchCount: 0, matches: [], totalItems: null, strategy };
  }

  const allMatches = result.matches ?? [];
  const totalItems = result.totalItems ?? 0;

  // Filter out blacklisted items so they don't count as matches or trigger emails
  const blacklist = monitor.blacklistedItems ?? [];
  const filteredMatches = dedupeByKey(filterBlacklisted(allMatches as Record<string, unknown>[], blacklist));
  const matchCount = filteredMatches.length;

  const outcome = await ctx.runMutation(internal.scheduler.recordCheckResult, {
    monitorId: monitor._id,
    hasNewMatches: matchCount > 0,
    matchCount,
    totalItems,
    matches: filteredMatches,
    items: result.schema?.items ?? [],
    schema: result.schema,
    contentFingerprint: contentHash,
    trackMatchKeys: true,
    soldOutKeys: soldOutKeysOf(result.schema, monitor.soldOutKeys),
    usedProxy: useProxy,
    aiExtracted: true,
  });

  console.log(`[scheduler] Full re-extract ${monitor._id}: ${totalItems} items, ${matchCount} matches (${allMatches.length - matchCount} blacklisted)`);

  return {
    hasMatch: matchCount > 0,
    matchCount,
    matches: filteredMatches,
    totalItems,
    strategy,
    newMatchKeys: outcome?.newMatchKeys ?? [],
    resultId: outcome?.resultId ?? null,
  };
}

/** Internal: resolve a user's tier — gates the post-failure full extract */
export const getUserTier = internalQuery({
  args: { userId: v.string() },
  handler: async (ctx, args) => {
    const record = await ctx.db
      .query("userTiers")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .unique();
    return effectiveTier(record);
  },
});

/** Internal query to get a user's notification setting for a specific channel */
export const getNotificationSetting = internalQuery({
  args: {
    userId: v.string(),
    channel: v.union(v.literal("email"), v.literal("telegram"), v.literal("discord"), v.literal("sms")),
  },
  handler: async (ctx, args) => {
    return ctx.db
      .query("notificationSettings")
      .withIndex("by_userId_channel", (q) =>
        q.eq("userId", args.userId).eq("channel", args.channel)
      )
      .unique();
  },
});

const productAlertValidator = v.union(
  v.object({ kind: v.literal("stock") }),
  v.object({
    kind: v.literal("price"),
    reason: v.union(v.literal("drop"), v.literal("below")),
    // Absent when a target is already met on the first read.
    oldPrice: v.optional(v.number()),
    newPrice: v.number(),
    currency: v.string(),
    target: v.optional(v.number()),
  }),
);
type ProductAlert = Infer<typeof productAlertValidator>;

/**
 * Store a product read and decide whether it is news.
 *
 * Stock alerts only on a known out of stock followed by a known in stock.
 * Price alerts compare against the last known price. A read in another
 * currency is ignored, unless the next read agrees, which makes it the new
 * baseline without an alert:
 * "any drop" on any fall, "below a target" when the price is at or below
 * the target and was not last time, so it does not repeat while it stays
 * low. A target already met on the first read alerts once.
 *
 * Otherwise no baseline never alerts, so switching an option on cannot fire
 * straight away. An unreadable value keeps the last known one. Scheduling the send
 * here ties it to the write: a check that fails after this point cannot
 * lose the alert.
 */
export const recordProductRead = internalMutation({
  args: {
    monitorId: v.id("monitors"),
    // The URL the read was taken from. A read that finishes after the URL
    // was edited describes the old page and is dropped.
    url: v.string(),
    productFingerprint: v.string(),
    inStock: v.union(v.boolean(), v.null()),
    price: v.union(v.number(), v.null()),
    currency: v.union(v.string(), v.null()),
    /** The AI scored the product as a match. */
    matched: v.optional(v.boolean()),
    /** No reading came back, so there is nothing to remember about the text. */
    failed: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<{ alerts: ProductAlert[]; change?: PriceChange }> => {
    const monitor = await ctx.db.get(args.monitorId);
    if (!monitor || monitor.url !== args.url) return { alerts: [] };

    const previous = monitor.lastSeen ?? {};
    const on = monitor.alertOn ?? {};
    const alerts: ProductAlert[] = [];
    // Undefined leaves it as it is; null clears it.
    let lastPriceDrop: Doc<"monitors">["lastPriceDrop"] | null | undefined;

    if (on.backInStock === true && previous.inStock === false && args.inStock === true) {
      alerts.push({ kind: "stock" });
    }

    // A held price or currency whose confirming read did not settle it is
    // read again, up to MAX_CONFIRM_ATTEMPTS times, then dropped.
    const attempts = (previous.pendingAttempts ?? 0) + 1;
    const { pendingPrice, pendingCurrency } = previous;
    const stillHeld =
      (pendingPrice !== undefined || pendingCurrency !== undefined) && attempts < MAX_CONFIRM_ATTEMPTS
        ? {
            ...(pendingPrice !== undefined ? { pendingPrice } : {}),
            ...(pendingCurrency !== undefined ? { pendingCurrency } : {}),
            pendingAttempts: attempts,
          }
        : {};
    // Kept as they are unless this read has a usable price.
    let priceFields: {
      price?: number;
      currency?: string;
      pendingPrice?: number;
      pendingAttempts?: number;
      pendingCurrency?: string;
    } =
      previous.price !== undefined && previous.currency !== undefined
        ? { price: previous.price, currency: previous.currency, ...stillHeld }
        : {};
    if (args.price !== null && args.currency !== null && previous.currency !== undefined && previous.currency !== args.currency) {
      if (previous.pendingCurrency === args.currency) {
        // Two reads in a row agree, so the site has switched currency. The
        // new price is the baseline, with no alert: the two can't be compared.
        priceFields = { price: args.price, currency: args.currency };
        lastPriceDrop = null;
      } else {
        // One such read is usually a misread or a geo-priced page. Taken as
        // the baseline, it would make the next read in the usual currency
        // look like a first read, and repeat an alert the user already had.
        console.warn(`[scheduler] ${monitor._id}: price read in ${args.currency}, not ${previous.currency}; keeping the last price`);
        if (pendingCurrency === undefined) priceFields = { ...priceFields, pendingCurrency: args.currency };
      }
    } else if (args.price !== null && args.currency !== null) {
      const newPrice = args.price;
      const currency = args.currency;
      const oldPrice = previous.price;
      // A fall of more than half is more often a misread (a monthly payment,
      // a deposit, an accessory's price) than a sale. It waits for the same
      // price on the next read before it counts. A different price on that
      // read drops the hold, and a second wild one is not held again.
      const unconfirmed = oldPrice !== undefined && newPrice < oldPrice / 2 && previous.pendingPrice !== newPrice;
      if (unconfirmed) {
        priceFields = { price: oldPrice, currency, ...(previous.pendingPrice === undefined ? { pendingPrice: newPrice } : {}) };
      } else {
        priceFields = { price: newPrice, currency };
        if (oldPrice !== undefined && newPrice < oldPrice) {
          lastPriceDrop = { from: oldPrice, to: newPrice, currency, at: Date.now() };
        } else if (oldPrice !== undefined && newPrice > oldPrice) {
          lastPriceDrop = null;
        }
        const price = { kind: "price" as const, oldPrice, newPrice, currency };
        const target = on.priceBelow;
        // The scan judged the same prompt and has already sent the match.
        const toldByScan = monitor.alertsFollowPrompt === true && monitor.matchCount > 0;
        if (on.priceDrop === true && oldPrice !== undefined && newPrice < oldPrice) {
          alerts.push({ ...price, reason: "drop" });
        } else if (target && target.currency !== currency) {
          console.warn(`[scheduler] ${monitor._id}: target is in ${target.currency} but the price read in ${currency}, not compared`);
        } else if (target && newPrice <= target.amount && (oldPrice === undefined ? !toldByScan : oldPrice > target.amount)) {
          alerts.push({ ...price, reason: "below", target: target.amount });
        }
      }
    }

    // A held price is not accepted yet, so priceFields still has the old one.
    if (priceFields.price !== undefined && priceFields.currency !== undefined) {
      const changed = priceFields.price !== previous.price || priceFields.currency !== previous.currency;
      const first =
        !changed &&
        (await ctx.db.query("priceReads").withIndex("by_monitorId", (q) => q.eq("monitorId", args.monitorId)).first()) === null;
      if (changed || first) {
        await ctx.db.insert("priceReads", {
          monitorId: args.monitorId,
          price: priceFields.price,
          currency: priceFields.currency,
          readAt: Date.now(),
        });
      }
    }

    const { price: oldPrice, currency: oldCurrency } = previous;
    const { price: newPrice, currency } = priceFields;
    const from = oldPrice !== undefined && oldCurrency === currency && oldPrice !== newPrice ? fromMinorUnits(oldPrice, oldCurrency!) : null;
    const to = newPrice !== undefined && currency !== undefined ? fromMinorUnits(newPrice, currency) : null;
    const change = from !== null && to !== null ? priceChange(productTitle(monitor), from, to, currency) : undefined;

    const checkCount = (monitor.checkCount ?? 0) + 1;
    if (change) await addEvent(ctx, monitor._id, { kind: "price", prices: [change], checkCount });
    if (args.inStock !== null && previous.inStock !== undefined && args.inStock !== previous.inStock) {
      await addEvent(ctx, monitor._id, { kind: args.inStock ? "in_stock" : "out_of_stock", checkCount });
    }

    const inStock = args.inStock ?? previous.inStock;
    // Only what this read made out: the last known price can be older than the full read on show.
    const accepted = args.price !== null && args.price === newPrice && args.currency === currency;
    await ctx.db.patch(args.monitorId, {
      freshReads: withProductRead(monitor, {
        ...(accepted ? { price: newPrice, currency } : {}),
        ...(args.inStock !== null ? { inStock: args.inStock } : {}),
        matched: args.matched,
      }),
      // A held price or currency needs a confirming read. Keeping the old
      // fingerprint makes the next check read again, even if the page has not
      // changed. Every other read advances it, so a failed confirmation is
      // paid for a bounded number of times, not on every check.
      productFingerprint:
        priceFields.pendingPrice !== undefined || priceFields.pendingCurrency !== undefined
          ? monitor.productFingerprint
          : args.productFingerprint,
      ...(args.failed
        ? {}
        : {
            productReadings: [
              ...(monitor.productReadings ?? []).filter((r) => r.hash !== args.productFingerprint),
              { hash: args.productFingerprint, inStock: args.inStock, price: args.price, currency: args.currency },
            ].slice(-MAX_PRODUCT_READINGS),
          }),
      lastSeen: { ...(inStock !== undefined ? { inStock } : {}), ...priceFields },
      ...(lastPriceDrop !== undefined ? { lastPriceDrop: lastPriceDrop ?? undefined } : {}),
    });

    for (const alert of alerts) {
      await ctx.scheduler.runAfter(0, internal.scheduler.sendProductAlert, { monitorId: args.monitorId, alert });
    }
    return { alerts, ...(change ? { change } : {}) };
  },
});

function money(minor: number, currency: string): string {
  return formatMinorUnits(minor, currency) ?? `${minor} ${currency}`;
}

/** Long enough to recognise; short enough that the price and site always fit in a push or a Telegram line. */
const MAX_TITLE_IN_MESSAGE = 120;

/** The wording of one alert: a headline, one sentence, and the news for an SMS. */
function productAlertText(alert: ProductAlert, fullTitle: string, host: string) {
  const title = fullTitle.length > MAX_TITLE_IN_MESSAGE ? `${fullTitle.slice(0, MAX_TITLE_IN_MESSAGE - 1)}…` : fullTitle;
  if (alert.kind === "stock") {
    return { headline: "Back in stock", message: `${title} is back in stock on ${host}.`, what: "back in stock" };
  }
  const now = money(alert.newPrice, alert.currency);
  const nowForSms = formatSmsPrice(alert.newPrice, alert.currency);
  const was = alert.oldPrice !== undefined ? money(alert.oldPrice, alert.currency) : null;
  if (alert.reason === "below" && alert.target !== undefined) {
    return {
      headline: "Below your target price",
      message: `${title} is now ${now} on ${host}, below your ${money(alert.target, alert.currency)} target.${was ? ` It was ${was}.` : ""}`,
      what: `now ${nowForSms}, below your target`,
    };
  }
  return { headline: "Price drop", message: `${title} is now ${now} on ${host}, down from ${was}.`, what: `price drop to ${nowForSms}` };
}

/** Tell the owner about a stock or price change, on the same channels a match alert uses. */
export const sendProductAlert = internalAction({
  args: { monitorId: v.id("monitors"), alert: productAlertValidator },
  handler: async (ctx, args) => {
    const monitor = await ctx.runQuery(internal.monitors.getInternal, { id: args.monitorId });
    if (!monitor || monitor.muted) return;

    const title = productTitle(monitor);
    const host = displayHost(monitor.url);
    const { headline, message, what } = productAlertText(args.alert, title, host);
    const kind = args.alert.kind;
    const base = { monitorId: monitor._id, headline, message };

    await ctx.scheduler.runAfter(0, internal.admin.notify, {
      text: `${headline}: ${monitor.name} on ${host} (${monitor.userEmail ?? "no email"})`,
    });

    await deliverAlert(ctx, monitor, {
      type: kind,
      title: `${monitor.name} — ${headline.toLowerCase()}`,
      inAppMessage: message,
      pushBody: truncateForPush(message),
      email: (to, links) =>
        ctx.runAction(internal.emails.sendProductAlert, { ...base, url: links.page, to, kind, monitorName: monitor.name, productTitle: title }),
      telegram: (chatId, links) => ctx.runAction(internal.telegram.sendProductAlert, { ...base, url: links.page, chatId }),
      discord: (webhookUrl, links) => ctx.runAction(internal.discord.sendProductAlert, { ...base, url: links.page, webhookUrl }),
      sms: (phone) =>
        ctx.runAction(internal.sms.sendProductAlert, {
          userId: monitor.userId,
          phone,
          monitorId: monitor._id,
          what,
          productTitle: title,
        }),
    });
  },
});

export const markErrorAlertSent = internalMutation({
  args: { monitorId: v.id("monitors") },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.monitorId, { lastErrorAlertAt: Date.now() });
  },
});

