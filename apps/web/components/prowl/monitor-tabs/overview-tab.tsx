"use client";

import { useState, useEffect } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { AiInsightsCard } from "@/components/prowl/ai-insights";
import { IntervalSelector } from "@/components/prowl/interval-selector";
import { BlockedStores } from "@/components/prowl/find-stores";
import { MonitorChannelNudge } from "@/components/prowl/channel-coverage";
import { ChannelSelector, defaultChannels, useConfiguredChannels, type Channel } from "@/components/prowl/channel-selector";
import { AlertOnFields, alertOnFromFields, targetText, type PriceChoice } from "@/components/prowl/alert-on-fields";
import {
  ExternalLink,
  List,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Settings2,
  X,
  Save,
  Loader2,
  AlertTriangle,
  RotateCw,
  Bell,
  BellOff,
  TrendingDown,
  TrendingUp,
  SlidersHorizontal,
} from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
import type { Doc } from "@/convex/_generated/dataModel";
import type { ExtractedItem, ExtractionSchema, MatchConditions, PriceChange } from "@prowl/shared";
import { MatchChecks } from "@/components/prowl/match-checks";
import { PriceHistory } from "@/components/prowl/price-history";
import { currencyExponent, getItemKey, isProductMonitor, itemIdentity, matchConfidence, MATCH_CONFIDENCE_LABEL, productItem } from "@prowl/shared";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { parkReasonOf, wantsProductRead } from "@/convex/shared";
import { timeAgo, timeUntil } from "@/lib/time";
import { formatPrice, toSafeUrl } from "@/lib/format";
import { cn, errorText } from "@/lib/utils";
import { toast } from "sonner";
import { trackEvent } from "@/lib/posthog";

interface OverviewTabProps {
  monitorId: Id<"monitors">;
  monitor: {
    name: string;
    url: string;
    prompt: string;
    checkInterval: string;
    lastCheckedAt?: number;
    lastMatchAt?: number;
    matchCount: number;
    checkCount?: number;
    schema?: unknown;
    groupId?: Id<"monitorGroups">;
    status: string;
    lastError?: string;
    retryCount?: number;
    proxyBlockCount?: number;
    nextCheckAt?: number;
    notificationChannels?: string[];
    proxyPreferred?: boolean;
    muted?: boolean;
    alertOn?: { backInStock?: boolean; priceDrop?: boolean; priceBelow?: { amount: number; currency: string } };
    lastSeen?: { currency?: string };
  };
  matches: ExtractedItem[];
  /** Every item on the page, matching or not */
  items: ExtractedItem[];
  conditions: MatchConditions;
  results: Doc<"scrapeResults">[];
  scores: Record<string, { matchScore: number; matchReason: string }>;
  now: number;
  onRescan?: (id: Id<"monitors">) => Promise<void>;
  onToggleMute?: () => Promise<unknown>;
  /** Set while the page has never been read, when another shop may be the way through. */
  onFindStores?: () => void;
  settingsOpen: boolean;
  onSettingsOpenChange: (open: boolean) => void;
  onAdjustFilters: () => void;
  onViewItems: () => void;
  /** Check interval as the header shows it, already proxy-floored */
  displayInterval: string;
}

type CheckInterval = "5m" | "15m" | "30m" | "1h" | "6h" | "24h";

/**
 * The product's currency, to preselect for a new target: the last read's,
 * else the full extract's. Empty when neither is known, so the user picks
 * one rather than a guess turning their target into another currency.
 */
function productCurrency(monitor: OverviewTabProps["monitor"]): string {
  const itemCurrency = productItem(monitor.schema, monitor.url)?.currency;
  const candidate = monitor.lastSeen?.currency ?? (typeof itemCurrency === "string" ? itemCurrency.toUpperCase() : "");
  return currencyExponent(candidate) === null ? "" : candidate;
}

const RETRY_LIMIT = 3;
const RETRY_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const ROWS_SHOWN = 8;

export function OverviewTab({ monitorId, monitor, matches, items, conditions, results, scores, now, onRescan, onToggleMute, onFindStores, settingsOpen, onSettingsOpenChange, onAdjustFilters, onViewItems, displayInterval }: OverviewTabProps) {
  const totalItems = items.length;
  const itemsWord = totalItems === 1 ? "item" : "items";
  // From the items as last seen, so "now £1,449" is not a fortnight old.
  const product = productItem({ items }, monitor.url);
  const [insightsOpen, setInsightsOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [retrying, setRetrying] = useState(false);

  // Dismissing the low-confidence banner is per-monitor and sticky — a
  // monitor that works fine despite the number shouldn't nag forever.
  const lowConfDismissKey = `pagealert_lowconf_dismissed_${monitorId}`;
  const [lowConfDismissed, setLowConfDismissed] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return localStorage.getItem(lowConfDismissKey) === "1";
    } catch { return false; }
  });
  function dismissLowConfidence() {
    setLowConfDismissed(true);
    try { localStorage.setItem(lowConfDismissKey, "1"); } catch { /* */ }
  }

  // Persist retry timestamps to localStorage so limit survives refresh
  const storageKey = `pagealert_retry_${monitorId}`;
  const [retryTimestamps, setRetryTimestamps] = useState<number[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      const stored = localStorage.getItem(storageKey);
      if (!stored) return [];
      const parsed = JSON.parse(stored) as number[];
      return parsed.filter((t) => Date.now() - t < RETRY_WINDOW_MS);
    } catch { return []; }
  });

  useEffect(() => {
    const pruned = retryTimestamps.filter((t) => Date.now() - t < RETRY_WINDOW_MS);
    localStorage.setItem(storageKey, JSON.stringify(pruned));
  }, [retryTimestamps, storageKey]);

  const recentRetries = retryTimestamps.filter((t) => now - t < RETRY_WINDOW_MS);
  const canRetry = monitor.status === "error" && onRescan && recentRetries.length < RETRY_LIMIT && !retrying;

  async function handleRetry() {
    if (!canRetry) return;
    setRetrying(true);
    setRetryTimestamps((prev) => [...prev, Date.now()]);
    try {
      await onRescan!(monitorId);
    } finally {
      setRetrying(false);
    }
  }

  const schema = monitor.schema as ExtractionSchema | undefined;

  const insights = schema?.insights;

  // Titles that appeared on the most recent check. `changes.added` is the only
  // honest source: hasNewMatches is written from matchCount on the initial-scan
  // and full-extract paths, where the stored `matches` is every current match,
  // so keying off it badged the whole list as new. On the very first check
  // there is no previous result to diff, and everything really is new.
  const titleKey = (item: ExtractedItem) =>
    String(item.title ?? item.name ?? "").toLowerCase();
  // On a first scan everything is new, but 28 badges teaches the reader the
  // badge means nothing. Say it once above the list instead, so the badge only
  // ever means "appeared since your last alert".
  const isFirstScan = results.length <= 1;
  const newTitles = new Set<string>(
    isFirstScan
      ? []
      : ((results[0]?.changes?.added ?? []) as ExtractedItem[]).map(titleKey),
  );

  // Newest price change per title across the loaded results window, keyed by
  // lowercase title (the same join HistoryTab uses). Only kept when the change
  // landed on the price we are showing now, so a stale delta never appears.
  const priceChangeByTitle = new Map<string, PriceChange>();
  for (const r of results) {
    for (const pc of r.changes?.priceChanges ?? []) {
      const k = pc.title.toLowerCase();
      if (!priceChangeByTitle.has(k)) priceChangeByTitle.set(k, pc);
    }
  }

  const sortedMatches = [...matches].sort((a, b) => {
    const aNew = newTitles.has(titleKey(a));
    const bNew = newTitles.has(titleKey(b));
    if (aNew !== bNew) return aNew ? -1 : 1;
    return 0;
  });
  const visibleMatches = showAll ? sortedMatches : sortedMatches.slice(0, ROWS_SHOWN);
  const hiddenCount = sortedMatches.length - visibleMatches.length;

  function renderDelta(item: ExtractedItem, title: string, price: string | null) {
    const pc = priceChangeByTitle.get(title.toLowerCase());
    if (pc && pc.newPrice === item.price) {
      const isDrop = pc.change < 0;
      const Icon = isDrop ? TrendingDown : TrendingUp;
      return (
        <span className={cn("text-xs inline-flex items-center gap-0.5", isDrop ? "text-success" : "text-destructive")}>
          <Icon className="h-3 w-3" />
          {Math.abs(pc.changePercent)}% <s className="text-muted-foreground">{formatPrice(pc.oldPrice, item.currency)}</s>
        </span>
      );
    }
    const origPrice = formatPrice(item.originalPrice, item.currency);
    if (origPrice && origPrice !== price) {
      return <s className="text-xs text-muted-foreground">{origPrice}</s>;
    }
    return null;
  }

  function renderEmptyCell() {
    if (totalItems > 0) {
      const next = timeUntil(monitor.nextCheckAt);
      return (
        <div className="px-4 py-5">
          <p className="text-sm font-medium">
            {totalItems === 1 ? "Not a match yet." : `None of the ${totalItems} items match yet.`}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            We check every {displayInterval}{next ? `, next ${next}` : ""}, and alert you as soon as {totalItems === 1 ? "it matches" : "one matches"}.
          </p>
          <div className="mt-4 flex flex-col sm:flex-row sm:items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 w-full sm:w-auto"
              onClick={() => { trackEvent("empty_state_view_items"); onViewItems(); }}
            >
              <List className="h-3.5 w-3.5" />
              {totalItems === 1 ? "See the item we're watching" : `See the ${totalItems} items we're watching`}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="gap-1.5 w-full sm:w-auto"
              onClick={() => { trackEvent("empty_state_adjust_filters"); onAdjustFilters(); }}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Adjust filters
            </Button>
          </div>
        </div>
      );
    }
    if (monitor.status === "scanning") {
      return (
        <div className="px-4 py-8 text-center">
          <p className="text-sm font-medium">First scan running.</p>
          <p className="mt-1 text-sm text-muted-foreground">Matches show here in about a minute.</p>
        </div>
      );
    }
    return (
      <div className="px-4 py-8 text-center">
        <p className="text-sm font-medium">Nothing extracted yet.</p>
        <p className="mt-1 text-sm text-muted-foreground">
          We loaded the page but found no items to compare. Check the URL points at the listing, or run the scan again.
        </p>
        <Button
          variant="outline"
          size="sm"
          className="mt-3 gap-1.5"
          onClick={() => onRescan?.(monitorId)}
          disabled={!onRescan}
        >
          <RotateCw className="h-3.5 w-3.5" />
          Rescan
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {monitor.muted && (
        <Card className="ring-amber-500/30 bg-amber-500/5">
          <CardContent>
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <BellOff className="h-5 w-5 text-warning shrink-0" />
                <div>
                  <p className="text-sm font-semibold text-warning">Notifications muted</p>
                  <p className="text-sm text-muted-foreground">This monitor is still scanning but won&apos;t send any alerts.</p>
                </div>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5 shrink-0 border-amber-500/20 hover:bg-amber-500/10"
                onClick={() => onToggleMute?.()}
              >
                <Bell className="h-3.5 w-3.5" />
                Unmute
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {!monitor.muted && (
        <MonitorChannelNudge
          monitorId={monitor.groupId ? undefined : monitorId}
          groupId={monitor.groupId as Id<"monitorGroups"> | undefined}
        />
      )}

      {/* Retry in progress banner — monitor is active but has failed checks being retried */}
      {monitor.status === "active" && (monitor.retryCount ?? 0) > 0 && monitor.lastError && (
        <Card className="ring-amber-500/30 bg-amber-500/5">
          <CardContent>
            <div className="flex items-start gap-3">
              <RotateCw className="h-5 w-5 text-warning shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-warning mb-1">
                  Retrying automatically ({monitor.retryCount} of 3)
                </p>
                <p className="text-sm text-muted-foreground break-words">{monitor.lastError}</p>
                <p className="text-sm text-muted-foreground mt-2">
                  The last check failed. We&apos;ll try again {timeUntil(monitor.nextCheckAt) || "soon"}. You don&apos;t need to do anything.
                </p>
                {onFindStores && <BlockedStores onFind={onFindStores} />}
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Error banner */}
      {monitor.status === "error" && monitor.lastError && (() => {
        const err = monitor.lastError.toLowerCase();
        const isBlocked = err.includes("blocking") || err.includes("captcha") || err.includes("anti-bot") || err.includes("blocked");
        // Parked: the scheduler stopped rescheduling this monitor, either for
        // repeated proxy blocks or for never having succeeded. A cleared
        // nextCheckAt is the signal both parks share; within status "error"
        // nothing else clears it. lastError carries which park it was.
        const isParked = monitor.nextCheckAt === undefined;
        const next = timeUntil(monitor.nextCheckAt) || "soon";
        return (
        <Card className="ring-red-500/30 bg-red-500/5">
          <CardContent>
            <div className="flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-destructive shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-destructive mb-1">
                  {isParked ? "Checks stopped" : isBlocked ? "This site blocked us" : "We couldn't read this page"}
                </p>
                <p className="text-sm text-muted-foreground break-words">{parkReasonOf(monitor.lastError)}</p>
                {!isParked && (
                  <p className="text-sm text-muted-foreground mt-2">
                    {isBlocked
                      ? `This site blocks automated visits. We'll try again ${next}.`
                      : `We'll try again ${next}. If the page opens fine for you, press Retry. If it needs a login, we can't read it yet.`}
                  </p>
                )}
                {onRescan && recentRetries.length >= RETRY_LIMIT && (
                  <p className="text-sm text-muted-foreground mt-2">
                    You&apos;ve used {RETRY_LIMIT} retries this hour. Try again later{isParked ? "" : ", or wait for the next automatic check"}.
                  </p>
                )}
                {onFindStores && <BlockedStores onFind={onFindStores} />}
              </div>
              {onRescan && (
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5 shrink-0 border-red-500/20 hover:bg-red-500/10"
                  disabled={!canRetry}
                  onClick={handleRetry}
                >
                  {retrying ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RotateCw className="h-3.5 w-3.5" />
                  )}
                  {retrying ? "Retrying..." : `Retry${recentRetries.length > 0 ? ` (${RETRY_LIMIT - recentRetries.length} left)` : ""}`}
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
        );
      })()}

      {/* Low AI confidence — only the ones the AI itself flagged as unsure */}
      {insights && insights.confidence < 50 && monitor.status !== "error" && !lowConfDismissed && (
        <Card className="ring-amber-500/30 bg-amber-500/5">
          <CardContent>
            <div className="flex items-start gap-3 flex-wrap">
              <AlertTriangle className="h-5 w-5 text-warning shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-warning mb-1">
                  The AI wasn&apos;t sure what you meant ({insights.confidence}% confidence)
                </p>
                <p className="text-sm text-muted-foreground">
                  Check the filters it built, or reword what you&apos;re looking for in Monitor settings.
                </p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5 border-amber-500/20 hover:bg-amber-500/10"
                  onClick={() => { trackEvent("low_confidence_check_filters"); onAdjustFilters(); }}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  Check filters
                </Button>
                <Button variant="ghost" size="icon-sm" aria-label="Dismiss" onClick={dismissLowConfidence}>
                  <X className="h-4 w-4" />
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Matches */}
      <div>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 mb-3">
          <div className="flex items-baseline gap-2">
            <h2 className="section-title flex items-center gap-2">
              {/* Green only once something matched: a green 0 read as success. */}
              <CheckCircle2 className={cn("h-4 w-4", matches.length > 0 ? "text-success" : "text-muted-foreground")} />
              Matches
              <Badge
                variant={matches.length > 0 ? "default" : "outline"}
                className={cn("text-xs", matches.length > 0 && "bg-emerald-500/10 text-success border-emerald-500/20")}
              >
                {matches.length}
              </Badge>
            </h2>
            <span className="text-xs text-muted-foreground">of {totalItems} {itemsWord}</span>
          </div>
          {monitor.lastMatchAt !== undefined && (
            <span className="text-xs text-muted-foreground">Last found {timeAgo(monitor.lastMatchAt)}</span>
          )}
        </div>

        {isFirstScan && matches.length > 0 && (
          <p className="mb-2 text-xs text-success">First scan — all of these are new to you.</p>
        )}

        <MatchChecks
          // On a product page the checks are about the product, not the related items listed with it.
          items={product ? [product] : items}
          conditions={conditions}
          showStockHint={
            isProductMonitor(monitor) && monitor.alertOn?.backInStock !== true && !conditions.inStockOnly
          }
          onOpenSettings={() => {
            onSettingsOpenChange(true);
            // The settings sit below the matches list, often off screen.
            requestAnimationFrame(() => document.getElementById("monitor-settings")?.scrollIntoView({ behavior: "smooth" }));
          }}
        />

        <div className="rounded-xl border border-border bg-card divide-y divide-border overflow-hidden">
          {visibleMatches.length > 0 ? (
            visibleMatches.map((item, i) => {
              const key = getItemKey(item);
              const isNew = newTitles.has(titleKey(item));
              const title = String(item.title ?? item.name ?? `Item ${i + 1}`);
              const safeUrl = toSafeUrl(item.url);
              const price = formatPrice(item.price, item.currency);
              const judged = scores[itemIdentity(item)];
              const band = typeof judged?.matchScore === "number" ? MATCH_CONFIDENCE_LABEL[matchConfidence(judged.matchScore)] : "";
              const reason = judged?.matchReason ?? "";
              const delta = renderDelta(item, title, price);

              const Row = safeUrl ? "a" : "div";
              return (
                <Row
                  key={`${key}-${i}`}
                  {...(safeUrl ? { href: safeUrl, target: "_blank", rel: "noopener noreferrer" } : {})}
                  className={cn(
                    "group grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 px-4 py-3",
                    "sm:grid-cols-[1fr_auto_auto] sm:gap-x-4",
                    safeUrl && "transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:bg-muted/40",
                    isNew && "bg-emerald-500/[0.06] border-l-2 border-l-emerald-400",
                  )}
                >
                  {/* col 1: title + sub-line */}
                  <div className="min-w-0">
                    <p className="text-sm font-medium leading-snug line-clamp-2 sm:line-clamp-1">
                      {isNew && <Badge className="mr-1.5 align-middle bg-emerald-500/15 text-success border-emerald-500/20">New</Badge>}
                      {title}
                    </p>
                    {(band || reason) && (
                      <p className="mt-0.5 text-xs text-muted-foreground line-clamp-1" title={reason}>
                        {band}{band && reason ? " · " : ""}{reason}
                      </p>
                    )}
                  </div>

                  {/* col 1 on mobile (second row), col 2 on sm+: price */}
                  <div className="col-start-1 sm:col-start-2 flex items-baseline gap-2 tabular-nums whitespace-nowrap">
                    {price && <span className="text-base font-semibold">{price}</span>}
                    {delta}
                  </div>

                  {/* col 2 spanning both rows on mobile, col 3 on sm+: the open chip */}
                  {safeUrl && (
                    <span
                      className="col-start-2 row-start-1 row-span-2 sm:col-start-3 sm:row-start-auto sm:row-span-1
                        inline-flex items-center gap-1 rounded-md border border-border/60 px-2 py-1
                        text-xs font-medium text-muted-foreground
                        group-hover:border-primary/50 group-hover:text-primary transition-colors"
                    >
                      Open <ExternalLink className="h-3.5 w-3.5" />
                    </span>
                  )}
                </Row>
              );
            })
          ) : (
            renderEmptyCell()
          )}
        </div>

        {hiddenCount > 0 && (
          <Button variant="ghost" size="sm" className="mt-2" onClick={() => setShowAll(true)}>
            Show {hiddenCount} more
          </Button>
        )}
      </div>

      <PriceHistory monitorId={monitorId} priceBelow={monitor.alertOn?.priceBelow} now={now} reading={wantsProductRead(monitor)} />

      {/* Monitor settings — collapsible */}
      <div id="monitor-settings" className="scroll-mt-6">
        <button
          onClick={() => onSettingsOpenChange(!settingsOpen)}
          className="section-title flex w-full items-center gap-2 hover:text-primary transition-colors"
        >
          <Settings2 className="h-4 w-4" />
          Monitor settings
          {settingsOpen ? <ChevronUp className="h-4 w-4 ml-auto" /> : <ChevronDown className="h-4 w-4 ml-auto" />}
        </button>
        {settingsOpen && (
          <MonitorSettingsForm
            monitorId={monitorId}
            monitor={monitor}
            onClose={() => onSettingsOpenChange(false)}
          />
        )}
      </div>

      {/* AI insights - collapsible */}
      {schema?.insights && (
        <div>
          <button
            onClick={() => setInsightsOpen(!insightsOpen)}
            className="section-title flex w-full items-center gap-2 hover:text-primary transition-colors"
          >
            {insightsOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            How the AI read this page
            {(schema.insights.confidence ?? 100) < 80 && (
              <Badge variant="outline" className={`text-xs ml-1 ${
                (schema.insights.confidence ?? 0) >= 50
                  ? "bg-amber-500/10 text-warning border-amber-500/20"
                  : "bg-red-500/10 text-destructive border-red-500/20"
              }`}>
                {schema.insights.confidence}%
              </Badge>
            )}
          </button>
          {insightsOpen && (
            <div className="mt-4">
              <AiInsightsCard insights={schema.insights} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Mounted only while the disclosure is open, so its fields seed from the
 * monitor on mount. That is what keeps both entry points — the disclosure
 * header and the meta-line channel button — hydrated without an effect.
 */
function MonitorSettingsForm({
  monitorId,
  monitor,
  onClose,
}: {
  monitorId: Id<"monitors">;
  monitor: OverviewTabProps["monitor"];
  onClose: () => void;
}) {
  const [name, setName] = useState(monitor.name);
  const [prompt, setPrompt] = useState(monitor.prompt);
  const [checkInterval, setCheckInterval] = useState(monitor.checkInterval as CheckInterval);
  // An unset list means "every configured channel" (alertChannels in convex/alerts.ts), so that
  // is what the picker has to show. Seeding it to ["email"] meant toggling any
  // one chip saved email-only and silently narrowed the monitor.
  const explicitChannels = monitor.notificationChannels as Channel[] | undefined;
  const configuredChannels = useConfiguredChannels();
  const [editedChannels, setEditedChannels] = useState<Channel[] | null>(null);
  const channels = editedChannels ?? explicitChannels ?? defaultChannels(configuredChannels) ?? ["email"];
  const channelsUnresolved = explicitChannels === undefined && configuredChannels === undefined;
  const singleProduct = isProductMonitor(monitor);
  // As the form opened. A scan that sets alerts meanwhile must not make these fields look edited.
  const [savedAlerts] = useState(monitor.alertOn);
  const [backInStock, setBackInStock] = useState(savedAlerts?.backInStock === true);
  const savedTarget = savedAlerts?.priceBelow;
  const [currency, setCurrency] = useState(savedTarget?.currency ?? productCurrency(monitor));
  const savedChoice: PriceChoice = savedAlerts?.priceDrop
    ? "drop"
    : savedTarget !== undefined ? "below" : "off";
  const [priceChoice, setPriceChoice] = useState<PriceChoice>(savedChoice);
  const [target, setTarget] = useState(targetText(savedTarget));
  const [saving, setSaving] = useState(false);
  const updateMutation = useMutation(api.monitors.update);

  async function save() {
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        id: monitorId,
        name: name.trim(),
        prompt: prompt.trim(),
      };
      if (editedChannels !== null) payload.notificationChannels = editedChannels;
      if (checkInterval !== monitor.checkInterval) payload.checkInterval = checkInterval;
      const fields = alertOnFromFields({ backInStock, priceChoice, target, currency });
      if (fields.error !== undefined) {
        toast.error(fields.error);
        return;
      }
      const newTarget = fields.alertOn.priceBelow;
      if (
        backInStock !== (savedAlerts?.backInStock === true) ||
        priceChoice !== savedChoice ||
        (newTarget !== undefined && (newTarget.amount !== savedTarget?.amount || newTarget.currency !== savedTarget.currency))
      ) {
        payload.alertOn = fields.alertOn;
      }
      await updateMutation(payload as Parameters<typeof updateMutation>[0]);
      onClose();
      toast.success("Monitor updated");
    } catch (e) {
      toast.error("Failed to update", { description: errorText(e, "Try again.") });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="mt-4">
      <CardContent>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label className="text-sm font-medium">Name</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label className="text-sm font-medium">What are you looking for?</Label>
            <Textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3} />
            <p className="text-xs text-muted-foreground">
              Note: changing the prompt won&apos;t rescan automatically. You&apos;ll need to rescan to apply changes.
            </p>
          </div>
          <div className="space-y-2">
            <Label className="text-sm font-medium">Check frequency</Label>
            <IntervalSelector value={checkInterval} onValueChange={setCheckInterval} />
            {monitor.proxyPreferred && (
              <p className="text-xs text-muted-foreground leading-relaxed">
                This site blocks direct access. Anything faster than every 6
                hours is held at 6 hours until it stops blocking us.
              </p>
            )}
          </div>
          <ChannelSelector
            value={channels}
            onChange={setEditedChannels}
            disabled={channelsUnresolved}
          />
          {singleProduct && (
            <AlertOnFields
              backInStock={backInStock}
              onBackInStockChange={setBackInStock}
              priceChoice={priceChoice}
              onPriceChoiceChange={setPriceChoice}
              target={target}
              onTargetChange={setTarget}
              currency={currency}
              onCurrencyChange={setCurrency}
            />
          )}
          <div className="flex items-center gap-2 pt-2">
            <Button size="sm" className="gap-1.5" onClick={save} disabled={saving}>
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              Save
            </Button>
            <Button size="sm" variant="ghost" onClick={onClose} disabled={saving}>
              <X className="h-3.5 w-3.5 mr-1" /> Cancel
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
