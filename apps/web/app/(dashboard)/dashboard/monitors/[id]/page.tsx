"use client";

import { use, useEffect, useState } from "react";
import { pauseToast } from "@/lib/monitor-list";
import { isPausedOrPausing, pausePending } from "@/convex/shared";
import { PausePendingBadge } from "@/components/prowl/monitor-card";
import { Button, buttonVariants } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/prowl/status-badge";
import { AutoPauseNote } from "@/components/prowl/auto-pause-note";
import { FindStoresButton, OutOfStockCallout, showOutOfStock, useFindStores } from "@/components/prowl/find-stores";
import { SpeedUpsell } from "@/components/prowl/speed-upsell";
import { DeleteDialog } from "@/components/prowl/delete-dialog";
import { intervalLabel } from "@/components/prowl/interval-selector";
import { OverviewTab } from "@/components/prowl/monitor-tabs/overview-tab";
import { ItemsTab } from "@/components/prowl/monitor-tabs/items-tab";
import { HistoryTab } from "@/components/prowl/monitor-tabs/history-tab";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Play,
  Pause,
  Trash2,
  Loader2,
  LayoutDashboard,
  List,
  History,
  MoreVertical,
  Copy,
  Bell,
  BellOff,
  Clock,
  ExternalLink,
  Package,
} from "lucide-react";
import Link from "next/link";
import { BackLink } from "@/components/prowl/back-link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMonitor, useMonitorResults, useMonitors } from "@/hooks/use-monitors";
import { useTier } from "@/hooks/use-tier";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { isProxyFirstHost, isProxyFloored } from "@/convex/shared";
import { applyMatchConditions, convertibleToProduct, currentItems, neverRead } from "@prowl/shared";
import { hiddenItems } from "@/lib/hidden-items";
import type { Id } from "@/convex/_generated/dataModel";
import type { ExtractedItem, ExtractionSchema } from "@prowl/shared";
import { toast } from "sonner";
import { trackEvent, captureException } from "@/lib/posthog";
import { timeAgo } from "@/lib/time";
import { errorText } from "@/lib/utils";

// Extended monitor type until Convex types are regenerated with npx convex dev
type MonitorExt = NonNullable<ReturnType<typeof useMonitor>> & {
  muted?: boolean;
};

export default function MonitorDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const monitorId = id as Id<"monitors">;
  const monitor = useMonitor(monitorId);
  // Tells a running scan from a stuck one; a minute is fine enough.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  const results = useMonitorResults(monitorId);
  const { monitors, togglePause, deleteMonitor, toggleMute } = useMonitors();
  const { maxMonitors, tier, resolved: tierResolved } = useTier();
  // Set by the create sheet when a first scan lands here. Read once, then
  // cleared from the URL, so a reload or bookmark doesn't show the offer again.
  const searchParams = useSearchParams();
  const [justCreated] = useState(() => searchParams.get("new") === "1");
  const atLimit = monitors.length >= maxMonitors;
  const scores = useQuery(api.monitors.latestScores, { monitorId }) ?? {};
  const findStores = useFindStores(monitorId, monitor?.url ?? "", "detail");
  const product = useQuery(api.monitorGroups.get, monitor?.groupId ? { id: monitor.groupId } : "skip");
  const saveScanResult = useMutation(api.monitors.saveScanResult);
  const saveScanError = useMutation(api.monitors.saveScanError);
  const createLog = useMutation(api.logs.create);
  const router = useRouter();
  useEffect(() => {
    if (justCreated) router.replace(`/dashboard/monitors/${id}`, { scroll: false });
  }, [justCreated, id, router]);
  // ?find=1 opens "Find other stores". The create sheet and the "checks
  // stopped" email link here.
  const openFindStores = findStores.open;
  useEffect(() => {
    if (searchParams.get("find") !== "1") return;
    openFindStores();
    router.replace(`/dashboard/monitors/${id}`, { scroll: false });
  }, [searchParams, openFindStores, id, router]);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [tab, setTab] = useState<"overview" | "items" | "history">("overview");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  function openSettings() {
    setTab("overview");
    setSettingsOpen(true);
  }

  async function handleToggleMute() {
    try {
      const newMuted = await toggleMute(monitorId);
      trackEvent(newMuted ? "monitor_muted" : "monitor_unmuted", { monitor_id: monitorId });
      toast.success(newMuted ? "Monitor muted — notifications paused" : "Monitor unmuted — notifications resumed");
    } catch (err) {
      captureException(err, { context: "toggleMute", monitorId });
      toast.error("Failed to update monitor", { description: err instanceof Error ? err.message : "" });
    }
  }

  async function handleRescan(id: Id<"monitors">) {
    if (!monitor) return;

    const startTime = Date.now();

    try {
      // The route spends one of today's scans and marks the monitor scanning.
      const res = await fetch("/api/scraper/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: monitor.url, prompt: monitor.prompt, name: monitor.name, monitorId: id }),
      });
      const json = await res.json();
      const durationMs = Date.now() - startTime;
      if (res.status === 429) {
        trackEvent("scan_budget_exceeded", { limit: json.limit });
        toast.error("Rescan not started", { description: json.error });
        return;
      }
      if (!res.ok) throw new Error(json.message || json.error || "Failed");
      if (!json.schema || typeof json.schema !== "object") throw new Error("Invalid response from scraper");
      const matchCount = Array.isArray(json.matches) ? json.matches.length : 0;
      const totalItems = typeof json.totalItems === "number" ? json.totalItems : 0;
      await saveScanResult({ id, schema: json.schema, matchCount, matches: json.matches ?? [] });
      await createLog({
        monitorId: id, monitorName: monitor.name, url: monitor.url, prompt: monitor.prompt,
        status: "success" as const, durationMs, itemCount: totalItems, matchCount,
        aiConfidence: json.schema?.insights?.confidence,
        strategy: "manual-rescan",
      }).catch((e) => captureException(e, { context: "createLog_rescan", monitorId: id }));
      toast.success("Rescan complete", { description: `${totalItems} items, ${matchCount} matches` });
    } catch (e) {
      const msg = errorText(e, e instanceof Error ? e.message : "Rescan failed");
      const durationMs = Date.now() - startTime;
      await saveScanError({ id, error: msg }).catch((saveErr) => {
        console.error("[rescan] Failed to persist error state:", saveErr, { monitorId: id, error: msg });
      });
      const lower = msg.toLowerCase();
      const isBlocked = lower.includes("blocking") || lower.includes("anti-bot") || lower.includes("captcha") || lower.includes("blocked");
      await createLog({
        monitorId: id, monitorName: monitor.name, url: monitor.url, prompt: monitor.prompt,
        status: "error" as const, durationMs, error: msg,
        blocked: isBlocked || undefined,
        strategy: "manual-rescan",
      }).catch((e) => captureException(e, { context: "createLog_rescan_error", monitorId: id }));
      toast.error("Rescan failed", { description: msg });
    }
  }

  // Derive computed values before early returns (rules of hooks)
  const schema = monitor?.schema as ExtractionSchema | undefined;
  const allItems = monitor ? currentItems(monitor) : [];
  const blacklist = ((monitor as Record<string, unknown>)?.blacklistedItems ?? []) as string[];
  const conditions = schema?.matchConditions ?? {};
  const matchesBeforeBlacklist = allItems.length > 0 ? applyMatchConditions(allItems, conditions) : [];

  const isHidden = hiddenItems(blacklist);
  const matches = matchesBeforeBlacklist.filter((item) => !isHidden(item));

  if (monitor === undefined) {
    return (
      <div className="flex items-center justify-center py-32">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (monitor === null) {
    return (
      <div className="flex flex-col items-center justify-center py-32">
        <p className="text-lg font-semibold mb-2">Monitor not found</p>
        <Link href="/dashboard">
          <Button variant="outline">Back to dashboard</Button>
        </Link>
      </div>
    );
  }

  const m = monitor as MonitorExt;

  const proxyFloored = isProxyFloored(monitor);

  const CHANNEL_NAMES: Record<string, string> = { email: "email", push: "browser", telegram: "Telegram", discord: "Discord", sms: "text" };
  // An unset list means "send on every configured channel" (alertChannels in convex/alerts.ts),
  // not "send on none" — monitors created before the field existed have no list.
  const explicitChannels = monitor.notificationChannels;
  const channels = explicitChannels ?? [];
  const alertsOff = explicitChannels !== undefined && explicitChannels.length === 0;
  const channelNames = channels.map((c) => CHANNEL_NAMES[c] ?? c).join(", ");

  const canConvert = convertibleToProduct(monitor);
  const soldOut = showOutOfStock(monitor);
  // The overview's failure banner holds the button instead, while it shows.
  const failureShown = monitor.status === "error" || (monitor.status === "active" && (monitor.retryCount ?? 0) > 0);
  const findInBanner = canConvert && neverRead(monitor) && failureShown;

  return (
    <div className="space-y-6">
      {/* Header */}
      <BackLink href="/dashboard">Back to dashboard</BackLink>
      {justCreated && (
        <SpeedUpsell
          tier={tier}
          tierResolved={tierResolved}
          proxyOnly={monitor.proxyPreferred === true || isProxyFirstHost(monitor.url)}
        />
      )}
      <div className="flex items-start gap-3 overflow-hidden">
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="page-title line-clamp-3">{monitor.name}</h1>
            <StatusBadge status={monitor.status} />
            {pausePending(monitor, now) && <PausePendingBadge />}
            {m.muted && (
              <Badge variant="outline" className="gap-1 bg-amber-500/10 text-warning border-amber-500/20">
                <BellOff className="h-3 w-3" />
                Muted
              </Badge>
            )}
          </div>
          {product && (
            <Link href={`/dashboard/products/${product._id}`} className="mt-1.5 inline-block">
              <Badge variant="outline" className="gap-1 hover:bg-muted">
                <Package className="h-3 w-3" />
                Part of {product.name}
              </Badge>
            </Link>
          )}
          <p className="text-muted-foreground mt-1.5 text-sm leading-relaxed line-clamp-2" title={monitor.prompt}>
            &ldquo;{monitor.prompt}&rdquo;
          </p>
          {monitor.autoPausedAt !== undefined && (
            <div className="mt-2">
              <AutoPauseNote autoPausedAt={monitor.autoPausedAt} />
            </div>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <a
              href={monitor.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 hover:text-foreground max-w-[60vw] sm:max-w-xs"
              title={monitor.url}
            >
              <span className="truncate">{monitor.url.replace(/^https?:\/\/(www\.)?/, "")}</span>
              <ExternalLink className="h-3 w-3 shrink-0" />
            </a>
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3 w-3" />
              {intervalLabel(proxyFloored ? "6h" : monitor.checkInterval)}
            </span>
            <span>{monitor.lastCheckedAt ? `Checked ${timeAgo(monitor.lastCheckedAt).toLowerCase()}` : "Not checked yet"}</span>
            <span>{monitor.checkCount ?? 0} check{(monitor.checkCount ?? 0) !== 1 && "s"}</span>
            {!alertsOff ? (
              <button
                type="button"
                onClick={openSettings}
                className="inline-flex items-center gap-1 hover:text-foreground"
                title="Change alert channels"
              >
                <Bell className="h-3 w-3" />
                {channels.length === 0
                  ? "alerts on"
                  : channels.length === 1
                    ? `alerts by ${channelNames}`
                    : channelNames}
              </button>
            ) : (
              <button
                type="button"
                onClick={openSettings}
                className="inline-flex items-center gap-1 text-warning hover:underline"
              >
                <BellOff className="h-3 w-3" />
                no alerts
              </button>
            )}
          </div>
          {proxyFloored && (
            <p className="mt-1 text-xs text-muted-foreground">
              This site only answers through our proxy, so we check it every 6 hours, not {intervalLabel(monitor.checkInterval).toLowerCase()}.
            </p>
          )}
        </div>
        <div className="shrink-0 flex items-center gap-2">
          {canConvert && !soldOut && !findInBanner && <FindStoresButton onClick={findStores.open} />}
          <a
            href={monitor.url}
            target="_blank"
            rel="noopener noreferrer"
            className={`${buttonVariants({ variant: "outline" })} h-9 max-sm:h-11 gap-1.5`}
            title={monitor.url}
          >
            <ExternalLink className="h-4 w-4" />
            <span className="max-sm:sr-only">Visit page</span>
          </a>
          <DropdownMenu>
            <DropdownMenuTrigger aria-label="Monitor actions" className="inline-flex h-9 w-9 max-sm:h-11 max-sm:w-11 items-center justify-center rounded-lg border border-border hover:bg-muted transition-colors">
              <MoreVertical className="h-4 w-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                onClick={async () => {
                  try {
                    await togglePause(monitorId);
                    toast.success(pauseToast(monitor, Date.now()));
                  } catch (err) {
                    toast.error("Failed to update monitor", { description: errorText(err, "Try again.") });
                  }
                }}
              >
                {isPausedOrPausing(monitor, now) ? (
                  <><Play className="mr-2 h-4 w-4" /> Resume</>
                ) : (
                  <><Pause className="mr-2 h-4 w-4" /> Pause</>
                )}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={handleToggleMute}>
                {m.muted ? (
                  <><Bell className="mr-2 h-4 w-4" /> Unmute</>
                ) : (
                  <><BellOff className="mr-2 h-4 w-4" /> Mute</>
                )}
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  if (atLimit) {
                    toast.error("Monitor limit reached", { description: "Upgrade your plan to add more monitors." });
                    return;
                  }
                  router.push(`/dashboard?clone=${monitorId}`);
                }}
              >
                <Copy className="mr-2 h-4 w-4" /> Clone
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-destructive"
                onClick={() => setDeleteOpen(true)}
              >
                <Trash2 className="mr-2 h-4 w-4" /> Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {canConvert && soldOut && <OutOfStockCallout url={monitor.url} onFind={findStores.open} />}
      {canConvert && findStores.dialog}

      {/* Tabs */}
      <Tabs
        value={tab}
        onValueChange={(v) => {
          // Leaving Overview unmounts the settings form and its edit state, so
          // close it rather than reopening it blank on the way back.
          if (v !== "overview") setSettingsOpen(false);
          setTab(v as typeof tab);
        }}
      >
        <TabsList>
          <TabsTrigger value="overview">
            <LayoutDashboard className="hidden sm:block" />
            Overview
          </TabsTrigger>
          <TabsTrigger value="items">
            <List className="hidden sm:block" />
            Items
            {allItems.length > 0 && (
              <span className="ml-1.5 text-xs text-muted-foreground">{allItems.length}</span>
            )}
          </TabsTrigger>
          <TabsTrigger value="history">
            <History className="hidden sm:block" />
            History
            {results.length > 0 && (
              <span className="ml-1.5 text-xs text-muted-foreground">{results.length}</span>
            )}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="mt-6">
          <OverviewTab
            monitorId={monitorId}
            monitor={monitor}
            matches={matches}
            items={allItems.filter((item) => !isHidden(item))}
            conditions={conditions}
            results={results}
            scores={scores}
            now={now}
            onRescan={handleRescan}
            onFindStores={findInBanner ? findStores.open : undefined}
            onToggleMute={handleToggleMute}
            settingsOpen={settingsOpen}
            onSettingsOpenChange={setSettingsOpen}
            onAdjustFilters={() => { setFiltersOpen(true); setTab("items"); }}
            onViewItems={() => setTab("items")}
            displayInterval={proxyFloored ? "6h" : monitor.checkInterval}
          />
        </TabsContent>

        <TabsContent value="items" className="mt-6">
          <ItemsTab
            monitorId={monitorId}
            allItems={allItems}
            schema={schema}
            blacklist={blacklist}
            scores={scores}
            showFilters={filtersOpen}
            onShowFiltersChange={setFiltersOpen}
          />
        </TabsContent>

        <TabsContent value="history" className="mt-6">
          <HistoryTab results={results} />
        </TabsContent>
      </Tabs>

      <DeleteDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        onConfirm={async () => {
          try {
            await deleteMonitor(monitorId);
            toast.success("Monitor deleted");
            router.push("/dashboard");
          } catch (err) {
            toast.error("Failed to delete", { description: errorText(err, "Try again.") });
          }
        }}
        monitorName={monitor.name}
      />
    </div>
  );
}
