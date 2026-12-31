"use client";

import { useState, useEffect } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Latest, type Scores } from "@/components/prowl/monitor-page/latest";
import { LookFor } from "@/components/prowl/monitor-page/look-for";
import { Picture } from "@/components/prowl/monitor-page/picture";
import { Timeline } from "@/components/prowl/monitor-page/timeline";
import { IntervalSelector } from "@/components/prowl/interval-selector";
import { BlockedStores } from "@/components/prowl/find-stores";
import { MonitorChannelNudge } from "@/components/prowl/channel-coverage";
import { ChannelSelector, defaultChannels, useConfiguredChannels, type Channel } from "@/components/prowl/channel-selector";
import { AlertOnFields, alertOnFromFields, targetText, type PriceChoice } from "@/components/prowl/alert-on-fields";
import {
  List,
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
  SlidersHorizontal,
} from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
import type { ExtractedItem, ExtractionSchema, MatchConditions } from "@prowl/shared";
import { PriceHistory } from "@/components/prowl/price-history";
import { currencyExponent, isProductMonitor, productItem } from "@prowl/shared";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import { parkReasonOf, wantsProductRead } from "@/convex/shared";
import { timeUntil } from "@/lib/time";
import type { TimelineEvent } from "@/lib/timeline";
import { errorText } from "@/lib/utils";
import { toast } from "sonner";
import { trackEvent } from "@/lib/posthog";

interface OverviewProps {
  monitorId: Id<"monitors">;
  monitor: {
    name: string;
    url: string;
    prompt: string;
    checkInterval: string;
    checkCount?: number;
    createdAt: number;
    lastAiExtractAt?: number;
    timelineFrom?: number;
    schema?: unknown;
    groupId?: Id<"monitorGroups">;
    status: string;
    lastError?: string;
    retryCount?: number;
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
  /** Undefined while it loads. */
  timeline?: { events: TimelineEvent[]; windowDays: number; cut: boolean } | null;
  scores: Scores;
  now: number;
  onRescan: () => Promise<void>;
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
function productCurrency(monitor: OverviewProps["monitor"]): string {
  const itemCurrency = productItem(monitor.schema, monitor.url)?.currency;
  const candidate = monitor.lastSeen?.currency ?? (typeof itemCurrency === "string" ? itemCurrency.toUpperCase() : "");
  return currencyExponent(candidate) === null ? "" : candidate;
}

const RETRY_LIMIT = 3;
const RETRY_WINDOW_MS = 60 * 60 * 1000; // 1 hour

export function Overview({ monitorId, monitor, matches, items, conditions, timeline, scores, now, onRescan, onToggleMute, onFindStores, settingsOpen, onSettingsOpenChange, onAdjustFilters, onViewItems, displayInterval }: OverviewProps) {
  // From the items as last seen, so "now £1,449" is not a fortnight old.
  const product = productItem({ items }, monitor.url);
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
  const canRetry = monitor.status === "error" && recentRetries.length < RETRY_LIMIT && !retrying;

  async function handleRetry() {
    if (!canRetry) return;
    setRetrying(true);
    setRetryTimestamps((prev) => [...prev, Date.now()]);
    try {
      await onRescan();
    } finally {
      setRetrying(false);
    }
  }

  const insights = (monitor.schema as ExtractionSchema | undefined)?.insights;
  const failing = monitor.status === "error" || (monitor.retryCount ?? 0) > 0;
  const events = timeline?.events ?? [];
  const editedAt = events.find((event) => event.kind === "edited")?.at;

  const picture = <Picture monitorId={monitorId} url={monitor.url} failing={failing} now={now} />;

  function openSettings() {
    onSettingsOpenChange(true);
    // They sit below the timeline, often off screen.
    requestAnimationFrame(() => document.getElementById("monitor-settings")?.scrollIntoView({ behavior: "smooth" }));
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
                {recentRetries.length >= RETRY_LIMIT && (
                  <p className="text-sm text-muted-foreground mt-2">
                    You&apos;ve used {RETRY_LIMIT} retries this hour. Try again later{isParked ? "" : ", or wait for the next automatic check"}.
                  </p>
                )}
                {onFindStores && <BlockedStores onFind={onFindStores} />}
              </div>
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
                  Check the filters it built, or reword what you&apos;re looking for in Settings.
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

      {/* Beside the banner that says what went wrong */}
      {failing && picture}

      <Latest
        matches={matches}
        totalItems={items.length}
        booking={conditions.booking === true}
        scores={scores}
        events={events}
        status={monitor.status}
        failing={failing}
        nextCheckAt={monitor.nextCheckAt}
        displayInterval={displayInterval}
        now={now}
        onRescan={onRescan}
      />

      <LookFor
        monitor={monitor}
        product={product}
        items={items}
        // Zero means the next check re-reads the page by itself, as after a new link.
        unread={monitor.status !== "scanning" && !!monitor.lastAiExtractAt && editedAt !== undefined && editedAt > monitor.lastAiExtractAt}
        onChange={openSettings}
        onRescan={onRescan}
      />

      {!failing && picture}

      <PriceHistory monitorId={monitorId} priceBelow={monitor.alertOn?.priceBelow} now={now} reading={wantsProductRead(monitor)} />

      {timeline && (
        <Timeline
          events={events}
          windowDays={timeline.windowDays}
          cut={timeline.cut}
          createdAt={monitor.createdAt}
          checkCount={monitor.checkCount ?? 0}
          countedFrom={monitor.timelineFrom}
          conditions={conditions}
          now={now}
        />
      )}

      {items.length > 0 && (
        <Button variant="link" className="h-auto gap-2 p-0" onClick={onViewItems}>
          <List className="h-4 w-4" /> See everything we read ({items.length})
        </Button>
      )}

      <div id="monitor-settings" className="scroll-mt-6">
        <button
          onClick={() => onSettingsOpenChange(!settingsOpen)}
          className="section-title flex w-full items-center gap-2 hover:text-primary transition-colors"
        >
          <Settings2 className="h-4 w-4" />
          Settings
          {settingsOpen ? <ChevronUp className="h-4 w-4 ml-auto" /> : <ChevronDown className="h-4 w-4 ml-auto" />}
        </button>
        {settingsOpen && (
          <MonitorSettingsForm
            monitorId={monitorId}
            monitor={monitor}
            onClose={() => onSettingsOpenChange(false)}
            onRescan={onRescan}
          />
        )}
      </div>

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
  onRescan,
}: {
  monitorId: Id<"monitors">;
  monitor: OverviewProps["monitor"];
  onClose: () => void;
  onRescan: () => void;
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
      // The page is matched on what the AI made of the old words until it reads them again.
      if (prompt.trim() !== monitor.prompt) {
        toast.success("Saved. Rescan to use the new words", { duration: 15_000, action: { label: "Rescan now", onClick: onRescan } });
      } else {
        toast.success("Monitor updated");
      }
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
              New words apply after a rescan. We offer one when you save.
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
