import { defineSchema, defineTable } from "convex/server";
import { v, type Infer } from "convex/values";

/** The email a user can turn off. Tips: onboarding emails. Updates: product announcements. */
export const emailCategory = v.union(v.literal("tips"), v.literal("updates"));
export type EmailCategory = Infer<typeof emailCategory>;

/**
 * Stock and price alerts on a product monitor (isProductMonitor in
 * @prowl/shared). Absent means match alerts only. priceDrop and priceBelow
 * are one choice: any drop, or below a target. The target carries its own
 * currency, so it is never compared with a price in another one.
 */
export const alertOnValidator = v.object({
  backInStock: v.optional(v.boolean()),
  priceDrop: v.optional(v.boolean()),
  priceBelow: v.optional(v.object({ amount: v.number(), currency: v.string() })),
});
export type AlertOn = Infer<typeof alertOnValidator>;

export const checkIntervalValidator = v.union(
  v.literal("5m"),
  v.literal("15m"),
  v.literal("30m"),
  v.literal("1h"),
  v.literal("6h"),
  v.literal("24h")
);
export type CheckInterval = Infer<typeof checkIntervalValidator>;

export const notificationChannelsValidator = v.array(v.union(
  v.literal("email"),
  v.literal("telegram"),
  v.literal("discord"),
  v.literal("push"),
  v.literal("sms")
));

export const listingLabelValidator = v.union(v.literal("same"), v.literal("similar"), v.literal("accessory"));

/** One product page in a product (monitorGroups). Price is in minor units of `currency`. */
export const groupListingValidator = v.object({
  site: v.string(),
  url: v.string(),
  title: v.string(),
  price: v.optional(v.number()),
  currency: v.optional(v.string()),
  inStock: v.optional(v.boolean()),
  label: listingLabelValidator,
  state: v.union(v.literal("suggested"), v.literal("watching"), v.literal("dismissed")),
  monitorId: v.optional(v.id("monitors")),
});

/** PriceCard in shared's price-watch.ts. */
export const priceCardValidator = v.object({
  title: v.string(),
  url: v.union(v.string(), v.null()),
  price: v.optional(v.number()), // minor units
  buyable: v.optional(v.boolean()),
});

/** What a monitor's timeline can say happened. */
export const eventKind = v.union(
  v.literal("found"),
  v.literal("gone"),
  v.literal("price"),
  v.literal("in_stock"),
  v.literal("out_of_stock"),
  v.literal("failed"),
  v.literal("stopped"),
  v.literal("recovered"),
  v.literal("edited"),
);

export const alertType = v.union(v.literal("match"), v.literal("stock"), v.literal("price"));

/**
 * An item named in an alert. `key` is its identity (itemIdentity in
 * @prowl/shared). `url` is left out where the page gave no usable link.
 */
export const alertItem = v.object({
  key: v.string(),
  title: v.string(),
  url: v.optional(v.string()),
  matchScore: v.optional(v.number()),
});

/** Why a match was bad. Only "wrong_item" hides it: the others can come right. */
export const badMatchReason = v.union(
  v.literal("wrong_item"),
  v.literal("wrong_price"),
  v.literal("sold_out"),
  v.literal("other")
);

export default defineSchema({
  monitors: defineTable({
    userId: v.string(), // Better Auth user subject ID from ctx.auth
    userEmail: v.optional(v.string()),
    name: v.string(),
    url: v.string(),
    prompt: v.string(),
    status: v.union(
      v.literal("scanning"),
      v.literal("active"),
      v.literal("paused"),
      v.literal("error")
    ),
    checkInterval: checkIntervalValidator,
    // The interval the owner chose, while a plan drop holds the monitor slower.
    // A plan rise puts it back; an owner's own interval change clears it.
    slowedFrom: v.optional(checkIntervalValidator),
    schema: v.optional(v.any()),
    blacklistedItems: v.optional(v.array(v.string())),
    // SHA-256 of the page text from the last completed scan — used to skip
    // all downstream work (and AI) when the page hasn't changed
    contentFingerprint: v.optional(v.string()),
    // When the AI last re-read this page. Drives the drift refresh — see
    // AI_REEXTRACT_AFTER_MS in scheduler.ts. Absent on rows predating it.
    lastAiExtractAt: v.optional(v.number()),
    lastCheckedAt: v.optional(v.number()),
    lastMatchAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    matchCount: v.number(),
    checkCount: v.optional(v.number()),
    /** checkCount when monitorEvents began to be kept: 0, or higher on a monitor older than them. */
    timelineFrom: v.optional(v.number()),
    /** The page as a check last saw it. */
    picture: v.optional(v.object({
      file: v.id("_storage"),
      at: v.number(),
      /** Hash of the page's text then. The scraper takes no new one while it is the same. */
      of: v.string(),
      /** That check could not read the page, so it shows what was there instead. */
      failed: v.boolean(),
      /** PagePicture's, in shared. */
      drawn: v.optional(v.boolean()),
    })),
    retryCount: v.optional(v.number()),
    // When the last error alert went out, so a flapping monitor sends one per
    // ERROR_ALERT_COOLDOWN_MS rather than one per flap. Not set by the park notice.
    lastErrorAlertAt: v.optional(v.number()),
    // Confirmed Scrapfly (proxy) blocks in a row — see MAX_PROXY_BLOCKS in shared.ts
    proxyBlockCount: v.optional(v.number()),
    // Identities of the items matching last time, so a match alert can fire on
    // genuinely new items rather than only on the zero-to-something transition.
    // See matchKey/newMatchKeys in shared.ts. Undefined means "no baseline yet".
    matchedKeys: v.optional(v.array(v.string())),
    // Entries the keyword filter picked on the last check, scored or not.
    // Tracked apart from matchedKeys so an entry the AI judged a poor match is
    // still remembered as seen — otherwise it reads as new every check and
    // buys another scoring call forever.
    candidateKeys: v.optional(v.array(v.string())),
    // Those of candidateKeys that only a full read has seen. A quick check
    // may not be able to list them, so one missing there has not gone.
    unlistedKeys: v.optional(v.array(v.string())),
    // How many entries the page held at the last quick check that was
    // believed. A read with under half of them and none of candidateKeys is
    // the wrong page (a consent wall, a soft block), and replaces neither.
    pageEntries: v.optional(v.number()),
    // When the run of such reads began. See WRONG_PAGE_HOLD_MS.
    wrongPageSince: v.optional(v.number()),
    // Entries the AI passed as matches: by the first scan, the last full read,
    // or a quick check since. Unlike matchedKeys, a first scan sets it rather
    // than clearing it. It is what matchCount counts.
    passedKeys: v.optional(v.array(v.string())),
    // The price each seen entry last showed, where it showed one. A seen entry
    // that has not alerted is judged again when its price changes.
    candidatePrices: v.optional(v.array(v.object({ key: v.string(), price: v.number() }))),
    // What routine checks have learned about the listings since `schema` was
    // last read from the page. The monitor page shows the two together: see
    // currentItems in @prowl/shared. A new schema clears it.
    freshReads: v.optional(v.array(v.object({
      key: v.string(),
      price: v.optional(v.number()),
      currency: v.optional(v.string()),
      inStock: v.optional(v.union(v.boolean(), v.null())),
      turnedDown: v.optional(v.boolean()),
      gone: v.optional(v.boolean()),
      text: v.optional(v.string()),
      found: v.optional(v.object({ title: v.string(), url: v.string(), currency: v.optional(v.string()) })),
    }))),
    // Entries judged sold out while the prompt asks for stock, by a quick
    // check or an AI read. The quick check judges a few again each time, so a
    // restock still alerts. Oldest turn first: see MAX_SOLD_OUT_RECHECKS.
    soldOutKeys: v.optional(v.array(v.string())),
    // Hashes of the text each queued entry had when last read as sold out.
    // An entry is rechecked only once its own text changes.
    soldOutTextHashes: v.optional(v.array(v.string())),
    // A name the user files it under, such as "PC build". Holds no settings.
    folderId: v.optional(v.id("folders")),
    // This site only ever answers through the proxy, so skip the direct attempt
    // that would fail anyway. Re-probed periodically — see PROXY_REPROBE_EVERY.
    proxyPreferred: v.optional(v.boolean()),
    // The proxy read this page once after direct found it empty or slow.
    // That happens to healthy sites too, so only a second time running sets
    // proxyPreferred. A direct read clears it.
    proxyRescuedOnce: v.optional(v.boolean()),
    // Checks put off in a row because our scraper could not be reached.
    deferredChecks: v.optional(v.number()),
    // When the first scan claimed its one proxy attempt. See
    // monitors.claimFirstScanProxy.
    firstScanProxyAt: v.optional(v.number()),
    // displayHost(url), so a new monitor can ask whether a live one on the
    // same site already needs the proxy. Absent on rows older than the field
    // until their next check stamps it.
    host: v.optional(v.string()),
    nextCheckAt: v.optional(v.number()),
    // Set by the inactivity reaper (inactivity.ts), cleared by any resume —
    // the dashboard toggle or the link in the pause email. Present means "we
    // paused this because the owner had gone, and they have not come back".
    autoPausedAt: v.optional(v.number()),
    // Opaque restart token from the pause email. Only ever resumes a monitor
    // the reaper paused, so an old email can never undo a manual pause.
    resumeToken: v.optional(v.string()),
    // When the owner last resumed this monitor: Restart in a pause email, the
    // dashboard, or an agent's API key. The email link and the key sign nobody
    // in, so they leave no session for the reaper to read. This is then the
    // only record that the owner is alive, and without it the next day's run
    // would pause the monitor again.
    lastResumedAt: v.optional(v.number()),
    notificationChannels: v.optional(notificationChannelsValidator),
    // Left from the removed anonymous try flow. Nothing writes them now, but
    // stored rows may still hold them, and a schema that rejects stored rows
    // blocks the deploy.
    isAnonymous: v.optional(v.boolean()),
    anonymousEmail: v.optional(v.string()),
    expiresAt: v.optional(v.number()),
    muted: v.optional(v.boolean()),
    // Paused while a scan ran. The scan finishes, then the monitor pauses,
    // because saving a scan needs the "scanning" status.
    pauseAfterScan: v.optional(v.boolean()),
    // When the current or last scan started. updatedAt moves on any edit, so
    // it cannot tell a running scan from a stuck one.
    scanStartedAt: v.optional(v.number()),
    alertOn: v.optional(alertOnValidator),
    // Nobody has chosen alerts, so the prompt sets them. Saving a choice
    // clears it. Unset on monitors from before 23/12/2026.
    alertsFollowPrompt: v.optional(v.boolean()),
    // The product as the last read saw it. A value the read could not make
    // out keeps the last known one. Price is in minor units of `currency`.
    lastSeen: v.optional(v.object({
      inStock: v.optional(v.boolean()),
      price: v.optional(v.number()),
      currency: v.optional(v.string()),
      // A fall of more than half, waiting for a second read to confirm it
      // before it replaces `price`. See recordProductRead.
      pendingPrice: v.optional(v.number()),
      // Confirming reads of pendingPrice or pendingCurrency that did not settle it.
      pendingAttempts: v.optional(v.number()),
      // A price read in another currency than `currency`. A second read in it
      // makes it the new baseline. See recordProductRead.
      pendingCurrency: v.optional(v.string()),
    })),
    // The last accepted price change, while it was a fall against a known
    // baseline. Cleared by a rise or a currency switch. The dashboard shows it
    // whether or not an alert fired. See recordProductRead.
    lastPriceDrop: v.optional(v.object({ from: v.number(), to: v.number(), currency: v.string(), at: v.number() })),
    // Hash of the product's own text at the last read. See productExcerpt.
    productFingerprint: v.optional(v.string()),
    // What the AI made of the product's recent texts, newest last. A shop that
    // rotates layouts shows the same few again and again: see knownReading.
    productReadings: v.optional(v.array(v.object({
      hash: v.string(),
      inStock: v.union(v.boolean(), v.null()),
      price: v.union(v.number(), v.null()),
      currency: v.union(v.string(), v.null()),
    }))),
    // The product this monitor watches one listing of. Its alertOn, channels
    // and interval are copied from there.
    groupId: v.optional(v.id("monitorGroups")),
    // The search result's title, for finding the product on its page. Kept
    // apart from `name`, which the user can edit.
    productTitle: v.optional(v.string()),
    // Deprecated: run admin:clearPriceAlerts in prod, then delete this field.
    priceAlerts: v.optional(v.object({
      onPriceDrop: v.boolean(),
      onPriceIncrease: v.boolean(),
      belowThreshold: v.optional(v.number()),
      aboveThreshold: v.optional(v.number()),
      trackedItems: v.array(v.string()),
      minChangePercent: v.optional(v.number()),
      lastNotifiedAt: v.optional(v.number()),
      cooldownMs: v.optional(v.number()),
    })),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_userId", ["userId"])
    .index("by_status", ["status"])
    .index("by_userId_status", ["userId", "status"])
    .index("by_nextCheckAt", ["nextCheckAt"])
    .index("by_status_nextCheckAt", ["status", "nextCheckAt"])
    .index("by_resumeToken", ["resumeToken"])
    .index("by_host_proxyPreferred", ["host", "proxyPreferred"])
    .index("by_folderId", ["folderId"])
    .index("by_groupId", ["groupId"]),

  // A product: one search's listings, some of them watched by a monitor each.
  // Listings are capped (see monitorGroups.ts), so they live on the row.
  monitorGroups: defineTable({
    userId: v.string(),
    name: v.string(),
    region: v.string(),
    alertOn: alertOnValidator,
    notificationChannels: v.optional(notificationChannelsValidator),
    checkInterval: checkIntervalValidator,
    // As on monitors.
    slowedFrom: v.optional(checkIntervalValidator),
    listings: v.array(groupListingValidator),
    // When any listing last sent an error alert. See claimErrorAlert.
    lastErrorAlertAt: v.optional(v.number()),
    folderId: v.optional(v.id("folders")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_userId", ["userId"])
    .index("by_folderId", ["folderId"]),

  // Each price a product monitor accepted that differs from the one before,
  // plus its first. The price on any day is the last row before it. Deleted
  // with the monitor.
  priceReads: defineTable({
    monitorId: v.id("monitors"),
    price: v.number(), // minor units of currency
    currency: v.string(),
    readAt: v.number(),
  }).index("by_monitorId", ["monitorId", "readAt"]),

  // What happened on a monitor, for the timeline on its page. A check that
  // found nothing new adds no row: checkCount tells how many came between two.
  monitorEvents: defineTable({
    monitorId: v.id("monitors"),
    at: v.number(),
    kind: eventKind,
    /** Successful checks by then. Absent on rows filled in from before the timeline existed. */
    checkCount: v.optional(v.number()),
    items: v.optional(v.array(v.object({
      key: v.string(),
      title: v.string(),
      url: v.optional(v.string()),
      price: v.optional(v.number()),
      currency: v.optional(v.string()),
    }))),
    prices: v.optional(v.array(v.object({
      title: v.string(),
      oldPrice: v.number(),
      newPrice: v.number(),
      change: v.number(),
      changePercent: v.number(),
      currency: v.optional(v.string()),
    }))),
    /** How many there were, when more than the row keeps. */
    total: v.optional(v.number()),
    /** Why a check failed. */
    note: v.optional(v.string()),
    /** The channels that took the alert about it. */
    told: v.optional(v.array(v.string())),
  }).index("by_monitorId", ["monitorId", "at"]),

  // One read of a page in WATCHED_PAGES: every card on it, so the rule for the
  // price a chart shows can change without losing the past. Public data that
  // PageAlert reads for itself, so it belongs to no user and is never deleted.
  priceSnapshots: defineTable({
    pageId: v.string(),
    currency: v.string(),
    readAt: v.number(),
    cards: v.array(priceCardValidator),
  }).index("by_pageId_readAt", ["pageId", "readAt"]),

  // A name the user gives a set of monitors and products. One level, no settings.
  folders: defineTable({
    userId: v.string(),
    name: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_userId", ["userId"]),

  scrapeResults: defineTable({
    monitorId: v.id("monitors"),
    matches: v.array(v.any()),
    items: v.optional(v.array(v.any())),
    // Entries judged on this check, each carrying its score and the one-line
    // reason. Separate from `items` (the AI's model of the page, which change
    // detection diffs) because a routine check only ever judges a handful.
    scoredCandidates: v.optional(v.array(v.any())),
    totalItems: v.number(),
    hasNewMatches: v.boolean(),
    // Set by a full re-read, whose matches list every current match: the keys
    // among them that were new. Rows without it hold only new matches.
    newMatchKeys: v.optional(v.array(v.string())),
    scrapedAt: v.number(),
    error: v.optional(v.string()),
    // Change detection from previous check
    changes: v.optional(v.object({
      added: v.array(v.any()),
      removed: v.array(v.any()),
      priceChanges: v.array(v.object({
        title: v.string(),
        oldPrice: v.number(),
        newPrice: v.number(),
        change: v.number(),
        changePercent: v.number(),
        currency: v.optional(v.string()),
      })),
      summary: v.string(),
    })),
  })
    .index("by_monitorId", ["monitorId"])
    // Enables efficient time-ordered queries per monitor (e.g. "latest result for monitor X")
    .index("by_monitorId_scrapedAt", ["monitorId", "scrapedAt"]),

  notifications: defineTable({
    userId: v.string(),
    monitorId: v.id("monitors"),
    channel: v.union(
      v.literal("in_app"),
      v.literal("email"),
      v.literal("telegram"),
      v.literal("discord"),
      v.literal("push")
    ),
    title: v.string(),
    message: v.string(),
    sentAt: v.number(),
    read: v.boolean(),
  })
    .index("by_userId", ["userId"])
    .index("by_monitorId", ["monitorId"])
    // Enables efficient "unread notifications for user" queries
    .index("by_userId_read", ["userId", "read"]),

  scrapeLogs: defineTable({
    userId: v.string(),
    monitorId: v.optional(v.id("monitors")),
    monitorName: v.optional(v.string()),
    url: v.string(),
    prompt: v.string(),
    status: v.union(v.literal("success"), v.literal("error"), v.literal("timeout")),
    durationMs: v.number(),
    error: v.optional(v.string()),
    rawResponse: v.optional(v.string()),
    itemCount: v.optional(v.number()),
    matchCount: v.optional(v.number()),
    // AI insights
    aiConfidence: v.optional(v.number()),
    aiUnderstanding: v.optional(v.string()),
    aiMatchSignal: v.optional(v.string()),
    aiNoMatchSignal: v.optional(v.string()),
    aiNotices: v.optional(v.array(v.string())),
    // Match conditions the AI generated
    matchConditions: v.optional(v.any()),
    // Scraping metadata
    retryAttempt: v.optional(v.number()),
    blocked: v.optional(v.boolean()),
    blockReason: v.optional(v.string()),
    strategy: v.optional(v.string()),
    createdAt: v.number(),
  })
    // createdAt is on the user index because the logs page reads a tier-sized
    // window rather than the whole history — see retention.ts in shared.
    .index("by_userId_createdAt", ["userId", "createdAt"])
    // Deleting a monitor or an account sweeps the monitor's logs by monitor:
    // a scan that ran anonymously wrote them under an `anon_` id the claim
    // never re-keyed.
    .index("by_monitorId", ["monitorId"])
    .index("by_createdAt", ["createdAt"])
    .index("by_status", ["status"]),

  // One row per alert sent, so its links can open the shop through us. A click
  // is often the only sign that someone still uses their alerts, and the
  // inactivity pause counts it as a visit.
  sentAlerts: defineTable({
    /** In the shop links, which other channels carry and people share. It only opens the shop. */
    token: v.string(),
    /** In the owner's email only. It can read the alert and vote on its items. */
    rateToken: v.optional(v.string()),
    userId: v.string(),
    monitorId: v.id("monitors"),
    type: alertType,
    /** The page the monitor watched when the alert was sent. */
    url: v.string(),
    items: v.array(alertItem),
    sentAt: v.number(),
    /** The newest click or vote, and the item it was on, if any. */
    clickedAt: v.optional(v.number()),
    clickedItem: v.optional(v.number()),
    /** `alert_clicked` was sent. A vote sets clickedAt too, so that can't say. */
    clickCounted: v.optional(v.boolean()),
    /** The owner closed the "good match?" card about this alert. */
    askDismissed: v.optional(v.boolean()),
  })
    .index("by_token", ["token"])
    .index("by_rateToken", ["rateToken"])
    .index("by_monitorId", ["monitorId"])
    .index("by_userId_clickedAt", ["userId", "clickedAt"]),

  // A user's verdict on one alerted entry. The thumbs are the only ground
  // truth there is about whether the judged scores are any good, and they
  // cannot be reconstructed later, so the score and the prompt that produced
  // the match are stored alongside the verdict rather than looked up.
  matchFeedback: defineTable({
    userId: v.string(),
    monitorId: v.id("monitors"),
    /** The entry's identity — its URL, or its title where it has no link. */
    itemKey: v.string(),
    itemTitle: v.string(),
    verdict: v.union(v.literal("good"), v.literal("bad")),
    /** Absent on a "good", and on a "bad" from someone who did not say why. */
    reason: v.optional(badMatchReason),
    /** What the judge said at alert time. Absent on entries that were never scored. */
    matchScore: v.optional(v.number()),
    /** The monitor's prompt when the alert fired — it can be edited afterwards. */
    prompt: v.string(),
    source: v.union(v.literal("dashboard"), v.literal("telegram"), v.literal("email")),
    createdAt: v.number(),
  })
    .index("by_monitorId", ["monitorId"])
    .index("by_monitor_item", ["monitorId", "itemKey"])
    .index("by_createdAt", ["createdAt"])
    .index("by_userId", ["userId"]),

  notificationSettings: defineTable({
    userId: v.string(),
    channel: v.union(
      v.literal("email"),
      v.literal("telegram"),
      v.literal("discord"),
      v.literal("sms")
    ),
    enabled: v.boolean(),
    // The destination: a chat id, a webhook URL, or for sms an E.164 number
    // that has already answered a verification code. See sms.ts.
    target: v.string(),
  })
    .index("by_userId", ["userId"])
    .index("by_userId_channel", ["userId", "channel"])
    .index("by_channel_target", ["channel", "target"]),

  // One row per email category a user has turned off. Essential email
  // (monitor alerts, account, billing) has no category: it is controlled per
  // monitor and per channel, never switched off wholesale. A table rather than
  // a flag because userTiers may not exist for a user who never touched billing.
  emailOptOuts: defineTable({
    userId: v.string(),
    category: emailCategory,
    optedOutAt: v.number(),
  }).index("by_userId_and_category", ["userId", "category"]),

  // One row per user per announcement key. The row is written before the send,
  // so a rerun cannot double-send; only "failed" rows are tried again.
  announcementSends: defineTable({
    key: v.string(),
    userId: v.string(),
    status: v.union(v.literal("pending"), v.literal("sent"), v.literal("failed")),
    error: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_key_userId", ["key", "userId"])
    .index("by_userId", ["userId"]),

  userTiers: defineTable({
    userId: v.string(),
    tier: v.union(v.literal("free"), v.literal("sprint"), v.literal("pro"), v.literal("max")),
    polarCustomerId: v.optional(v.string()),
    polarSubscriptionId: v.optional(v.string()),
    cancelledAt: v.optional(v.number()),
    periodEnd: v.optional(v.number()),
    // Time-boxed access that is not a Polar subscription; expireGrants reverts
    // it. Either an admin trial or a bought pass — grantSource says which, and
    // the billing UI and isPayingRecord both need to know.
    grantUntil: v.optional(v.number()),
    grantSource: v.optional(v.union(v.literal("admin"), v.literal("pass"))),
    // Polar's modified_at for polarSubscriptionId, as an ordering key. Polar
    // retries a failed delivery up to ten times with backoff, so a stale
    // subscription.created can land after the cancellation it predates and
    // wipe it. Writes carrying an older stamp than this are dropped.
    subscriptionModifiedAt: v.optional(v.number()),
    dailyScans: v.optional(v.number()),
    dailyScansDate: v.optional(v.string()),
    // Scans started in one clock minute, stamped like the day. See tiers.spendScan.
    scanMinute: v.optional(v.number()), // minutes since the epoch
    scanMinuteCount: v.optional(v.number()),
    // When a first scan's scrape was paid for, until the extract of its text uses it.
    scrapePaidAt: v.optional(v.number()),
    // SMS allowance, counted the same way as dailyScans: the period is stamped
    // alongside the count, so a stale stamp reads as zero and no cron has to
    // reset anything. Both windows are enforced — the month is the budget, the
    // day stops a flapping page spending it before lunch. See tiers.ts.
    smsMonth: v.optional(v.string()), // YYYY-MM UTC
    smsMonthCount: v.optional(v.number()),
    smsDay: v.optional(v.string()), // YYYY-MM-DD UTC
    smsDayCount: v.optional(v.number()),
    // The month we last told this user their texts had run out, so the notice
    // costs one SMS a month rather than one per refused alert.
    smsCapNotifiedMonth: v.optional(v.string()),
    // Verification codes sent today. Counted here rather than on the
    // phoneVerifications row because every terminal path deletes that row — a
    // confirmed code, an expired one, five wrong guesses, the hourly sweep —
    // and a counter that dies with it hands out a fresh three each time. The
    // carrier-facing policy promises three a day. See sms.claimVerification.
    smsCodeDay: v.optional(v.string()), // YYYY-MM-DD UTC
    smsCodeDayCount: v.optional(v.number()),
    // Find a product searches today, counted like the SMS day. Count is what the
    // user sees, less refunds; attempts counts every paid call. See productSearch.ts.
    productSearchDay: v.optional(v.string()), // YYYY-MM-DD UTC
    productSearchCount: v.optional(v.number()),
    productSearchAttempts: v.optional(v.number()),
    reviewDismissed: v.optional(v.boolean()),
    updatedAt: v.number(),
  }).index("by_userId", ["userId"]),

  // One row per device a user has granted push permission on. Unlike the other
  // channels there is no notificationSettings row: having a live subscription
  // is what "push is on" means, the same way email keys off userEmail.
  // Endpoints die silently, so a 404/410 from the push service deletes the row.
  pushSubscriptions: defineTable({
    userId: v.string(),
    endpoint: v.string(),
    p256dh: v.string(),
    auth: v.string(),
    userAgent: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_userId", ["userId"])
    .index("by_endpoint", ["endpoint"]),

  // Polar order ids already applied as a pass. Polar retries on any non-2xx
  // and can redeliver, and grantPass extends rather than replaces, so without
  // this one payment could buy two months.
  appliedOrders: defineTable({
    orderId: v.string(),
    userId: v.string(),
    appliedAt: v.number(),
  }).index("by_orderId", ["orderId"]),
  // Super-admin bans. Blocks monitor creation and dashboard access; existing
  // monitors are paused when the ban is applied (see admin.banUser).
  bannedUsers: defineTable({
    userId: v.string(),
    email: v.string(),
    reason: v.optional(v.string()),
    bannedBy: v.string(), // admin's email
    bannedAt: v.number(),
  }).index("by_userId", ["userId"]),

  channelClaims: defineTable({
    channel: v.union(v.literal("telegram"), v.literal("discord"), v.literal("sms")),
    target: v.string(),
    userId: v.string(),
    claimedAt: v.number(),
  })
    .index("by_channel_target", ["channel", "target"])
    .index("by_userId", ["userId"]),

  // Which channels have already been turned on across a user's monitors on
  // connect. It happens once per channel, so reconnecting (or re-enabling a
  // stale push device) never undoes the per-monitor choices made since.
  // See monitorChannels.ts.
  channelRollouts: defineTable({
    userId: v.string(),
    channel: v.union(v.literal("email"), v.literal("push"), v.literal("telegram"), v.literal("discord")),
    at: v.number(),
  }).index("by_userId_and_channel", ["userId", "channel"]),

  // In-flight phone verifications. A number only becomes an alert destination
  // by answering a code sent to it, because an unverified number means texting
  // a stranger and, on the free tier, means anyone's signup can bill us for
  // sends to a premium-rate destination.
  //
  // The code is stored as typed rather than hashed: it is six digits that die
  // in ten minutes behind an authenticated endpoint, and the attempt counter,
  // not secrecy at rest, is what makes guessing useless.
  phoneVerifications: defineTable({
    userId: v.string(),
    phone: v.string(), // E.164
    code: v.string(),
    expiresAt: v.number(),
    /** Wrong guesses so far. See MAX_CODE_ATTEMPTS in sms.ts. */
    attempts: v.number(),
  })
    .index("by_userId", ["userId"])
    // The sweep reads oldest-expiry-first, so a cron run does bounded work
    // however many rows are waiting. See sms.expireVerifications.
    .index("by_expiresAt", ["expiresAt"]),

  reviews: defineTable({
    userId: v.string(),
    displayName: v.string(),
    role: v.optional(v.string()),
    quote: v.string(),
    createdAt: v.number(),
    // Absent on reviews from before approval existed, which were all shown.
    // Only "pending" and "rejected" keep a review off the homepage.
    status: v.optional(v.union(v.literal("pending"), v.literal("approved"), v.literal("rejected"))),
  })
    .index("by_userId", ["userId"])
    .index("by_status", ["status"]),

  // When each user was last here, stamped by the dashboard and by tools their AI app uses.
  //
  // Better Auth's session table looks like the natural place to read this, and
  // the admin dashboard does, but it deletes a session row on sign-out and
  // deletes an expired one on the next page load — so a user who signs out, or
  // who returns after their cookie lapsed and bounces off the login page,
  // leaves no trace at all. The inactivity reaper pauses monitors on the
  // strength of this number, so it needs one nothing else can delete.
  // Throttled to one write an hour per user; see account.recordVisit.
  userActivity: defineTable({
    userId: v.string(),
    lastSeenAt: v.number(),
    // When we first managed to read a page for this user — the moment a signup
    // became a working product. Stored rather than derived from their monitors
    // so deleting the monitor cannot make them "activate" a second time.
    // Claimed by monitors.claimActivation, from the first scan or from the
    // scheduler when only a later retry got in.
    activatedAt: v.optional(v.number()),
    // The last visit that came after RETURN_AFTER_MS away. See
    // account.touchLastSeen; the daily pulse counts these.
    lastReturnAt: v.optional(v.number()),
    // Ids of the changelog entries this user has dismissed as a popup. See
    // whatsNew.ts.
    announcementsSeen: v.optional(v.array(v.string())),
    // Who switched Find a product on while it was opt-in. It is on for everyone
    // now; this only keeps its launch popup from those users. See whatsNew.ts.
    betaFeatures: v.optional(v.array(v.literal("find_a_product"))),
    // The country Find a product last searched, offered first next time.
    searchRegion: v.optional(v.string()),
  })
    .index("by_userId", ["userId"])
    // The daily pulse counts the last day of each, so it reads a window
    // rather than every user who has ever visited.
    .index("by_activatedAt", ["activatedAt"])
    .index("by_lastReturnAt", ["lastReturnAt"]),

  // Lightweight counter for public monitor count (avoids reading all monitors)
  counters: defineTable({
    name: v.string(),
    value: v.number(),
  }).index("by_name", ["name"]),

  // Tries made in the current window, one row per limit and caller. See rateLimits.ts.
  rateLimits: defineTable({
    key: v.string(),
    count: v.number(),
    endsAt: v.number(),
  })
    .index("by_key", ["key"])
    .index("by_endsAt", ["endsAt"]),

  // Log of every monitor creation, kept even after the monitor is deleted —
  // powers the rolling creation-rate limit so delete-and-remake can't bypass it
  monitorCreations: defineTable({
    userId: v.string(),
    createdAt: v.number(),
  })
    .index("by_userId_createdAt", ["userId", "createdAt"]),

  // Keys for the MCP endpoint. Only the SHA-256 of a key is stored; the
  // plaintext is shown once at creation. userEmail is copied from the session
  // that made the key, because a key-authenticated call has no identity to
  // read it from and monitors need it for alert emails.
  apiKeys: defineTable({
    userId: v.string(),
    userEmail: v.optional(v.string()),
    name: v.string(),
    keyHash: v.string(),
    hint: v.string(),
    createdAt: v.number(),
    lastUsedAt: v.optional(v.number()),
  })
    .index("by_keyHash", ["keyHash"])
    .index("by_userId", ["userId"]),

  // One row per email we hand to Resend. Without it a bounce and a delivery
  // look identical from inside the product: the sends are fire-and-forget and
  // the prod Resend key is send-only, so its API can't be asked either.
  // `status` starts at sent/failed and is advanced by the Resend webhook.
  emailSends: defineTable({
    to: v.string(),
    kind: v.string(), // set by each send() caller in emails.ts; old rows may hold retired kinds
    userId: v.optional(v.string()),
    monitorId: v.optional(v.string()),
    resendId: v.optional(v.string()),
    status: v.union(
      v.literal("sent"),
      v.literal("failed"),
      v.literal("delivered"),
      v.literal("bounced"),
      v.literal("complained")
    ),
    error: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_resendId", ["resendId"])
    .index("by_createdAt", ["createdAt"])
    .index("by_status_createdAt", ["status", "createdAt"])
    .index("by_userId", ["userId"])
    // Only a few of the email kinds pass a userId to recordSend, so
    // by_userId reaches almost none of a user's sends. Account deletion has
    // to find them by address as well. See deleteAllUserData.
    .index("by_to", ["to"]),

  // Audit log of bulk emails sent from the super-admin dashboard
  adminEmails: defineTable({
    sentBy: v.string(), // admin's email
    subject: v.string(),
    body: v.string(),
    recipients: v.array(v.string()),
    failedRecipients: v.array(v.string()),
    sentAt: v.number(),
  }).index("by_sentAt", ["sentAt"]),

  // Onboarding email scheduler — one row per (user, step). The four steps
  // are scheduled at signup time and processed by an hourly cron. See
  // PROWL-038 Phase 4. The day1/day3/day7 rows are queued from day one but
  // only the day0 send is wired up until Phase 7 — keeps the schema stable.
  onboardingEmails: defineTable({
    userId: v.string(),
    email: v.string(),
    step: v.union(
      v.literal("day0"),
      v.literal("day1"),
      v.literal("day3"),
      v.literal("day7"),
      // One-off note to people who drifted away. See onboarding.queueWinback.
      v.literal("winback"),
    ),
    scheduledFor: v.number(), // ms epoch
    status: v.union(
      v.literal("pending"),
      // Claimed by a processor run and being sent. A run that dies here
      // leaves the row stuck rather than risk a second copy.
      v.literal("sending"),
      v.literal("sent"),
      v.literal("failed"),
      v.literal("skipped"),
    ),
    sentAt: v.optional(v.number()),
    error: v.optional(v.string()),
  })
    .index("by_userId", ["userId"])
    // Step comes first so the processor can ask for one step's queue. Without
    // it, steps it doesn't send yet sit pending and crowd out the ones it does.
    .index("by_step_status_scheduledFor", ["step", "status", "scheduledFor"])
    .index("by_userId_step", ["userId", "step"]),
});
