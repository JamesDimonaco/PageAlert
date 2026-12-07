"use client";

import { useState, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { ChevronDown, Folder, MoreVertical, Plus, Search, Radar, Sparkles } from "lucide-react";
import { Input } from "@/components/ui/input";
import { MonitorCard } from "@/components/prowl/monitor-card";
import { ProductCard } from "@/components/prowl/product-card";
import type { ProductSummary } from "@/convex/monitorGroups";
import { StatsCards } from "@/components/prowl/stats-cards";
import { DeleteDialog } from "@/components/prowl/delete-dialog";
import { DeleteFolderDialog, MoveToFolderDialog, RenameFolderDialog, type FolderTarget } from "@/components/prowl/folder-dialogs";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/prowl/empty-state";
import { ReviewPrompt } from "@/components/prowl/review-prompt";
import { OnboardingChecklist } from "@/components/prowl/onboarding-checklist";
import { UpgradeBanner } from "@/components/prowl/upgrade-banner";
import { useMonitors } from "@/hooks/use-monitors";
import { useCreateMonitor } from "@/hooks/use-create-monitor";
import { useTier } from "@/hooks/use-tier";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { toast } from "sonner";
import { trackMonitorDeleted, trackMonitorPaused, trackMonitorResumed, trackEvent, setUserProperties, captureException } from "@/lib/posthog";
import { errorText } from "@/lib/utils";
import { MATCH_FILTERS, SORTS, passesMatchFilter, pauseToast, sortEntries, type MatchFilter, type SortKey } from "@/lib/monitor-list";
import { isPausedOrPausing } from "@/convex/shared";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const STATUS_FILTERS = [
  { value: "all", label: "All statuses" },
  { value: "active", label: "Active" },
  { value: "scanning", label: "Scanning" },
  { value: "paused", label: "Paused" },
  { value: "error", label: "Error" },
  { value: "muted", label: "Muted" },
];

export default function DashboardPage() {
  const { monitors, togglePause, deleteMonitor, updateMonitor, toggleMute } = useMonitors();
  const { open: openCreate, openWithDefaults } = useCreateMonitor();
  const { tier, resolved: tierResolved, maxMonitors } = useTier();
  const searchParams = useSearchParams();
  const router = useRouter();
  const atLimit = monitors.length >= maxMonitors;

  function handleClone(source: { name: string; url: string; prompt: string }) {
    if (atLimit) {
      toast.error("Monitor limit reached", { description: "Upgrade your plan to add more monitors." });
      return false;
    }
    openWithDefaults({
      name: `${source.name} (copy)`,
      url: source.url,
      prompt: source.prompt,
      // A clone of a clone is "X (copy) (copy)"; the search wants just X.
      searchTerm: source.name.replace(/( \(copy\))+$/, ""),
    });
    return true;
  }

  // Handle ?clone query param — resolve from loaded monitors instead of reading data from the URL
  const lastHandledCloneRef = useRef<string | null>(null);
  useEffect(() => {
    const cloneId = searchParams.get("clone");
    if (!cloneId) {
      lastHandledCloneRef.current = null;
      return;
    }
    if (cloneId === lastHandledCloneRef.current) return;
    const source = monitors.find((m) => m._id === cloneId);
    if (!source) return; // Still loading — wait for monitors to populate
    lastHandledCloneRef.current = cloneId;
    handleClone(source);
    router.replace("/dashboard", { scroll: false });
  }, [searchParams, monitors, openWithDefaults, router, atLimit]);

  // ?new=1 opens the new-monitor sheet. The launch popup and email link here.
  useEffect(() => {
    if (searchParams.get("new") !== "1") return;
    router.replace("/dashboard", { scroll: false });
    openCreate();
  }, [searchParams, router, openCreate]);

  // ?find=<product> opens the sheet on Find a product with that search typed
  // in, one click from running. The first-monitor announcement links here.
  const lastHandledFindRef = useRef<string | null>(null);
  useEffect(() => {
    const searchTerm = searchParams.get("find")?.trim().slice(0, 200);
    if (!searchTerm) {
      lastHandledFindRef.current = null;
      return;
    }
    // The URL keeps ?find= until the replace lands, and a change in atLimit
    // in the meantime would open the sheet a second time.
    if (searchTerm === lastHandledFindRef.current) return;
    lastHandledFindRef.current = searchTerm;
    router.replace("/dashboard", { scroll: false });
    if (atLimit) {
      toast.error("Monitor limit reached", { description: "Upgrade your plan to add more monitors." });
      return;
    }
    openWithDefaults({ name: "", url: "", prompt: "", searchTerm });
    trackEvent("onboarding_deeplink_opened", { find: searchTerm });
  }, [searchParams, openWithDefaults, router, atLimit]);

  // Handle ?try=<url>&prompt=<prompt> — opens the create-monitor sheet
  // pre-populated. Used by the day-0 onboarding email's "Try this monitor"
  // button. See PROWL-038 Phase 4e.
  const lastHandledTryRef = useRef<string | null>(null);
  useEffect(() => {
    const tryUrl = searchParams.get("try");
    const tryPrompt = searchParams.get("prompt");
    if (!tryUrl || !tryPrompt) {
      lastHandledTryRef.current = null;
      return;
    }
    const key = `${tryUrl}::${tryPrompt}`;
    if (key === lastHandledTryRef.current) return;

    // Validate URL — refuse anything that's not http(s)
    let parsed: URL;
    try {
      parsed = new URL(tryUrl);
    } catch {
      lastHandledTryRef.current = key;
      return;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      lastHandledTryRef.current = key;
      return;
    }

    if (atLimit) {
      toast.error("Monitor limit reached", {
        description: "Upgrade your plan to add more monitors.",
      });
      lastHandledTryRef.current = key;
      router.replace("/dashboard", { scroll: false });
      return;
    }

    lastHandledTryRef.current = key;
    openWithDefaults({ name: "", url: tryUrl, prompt: tryPrompt });
    trackEvent("onboarding_deeplink_opened", {
      url_host: parsed.hostname,
    });
    router.replace("/dashboard", { scroll: false });
  }, [searchParams, openWithDefaults, router, atLimit]);
  const scanBudget = useQuery(api.tiers.canScan);
  const consumeScan = useMutation(api.tiers.consumeScan);
  const saveScanResult = useMutation(api.monitors.saveScanResult);
  const saveScanError = useMutation(api.monitors.saveScanError);
  const createLog = useMutation(api.logs.create);

  // Sync monitor count to PostHog for cohort analysis
  useEffect(() => {
    setUserProperties({
      monitor_count: monitors.length,
      active_monitors: monitors.filter((m) => m.status === "active").length,
    });
  }, [monitors]);

  async function handleRescan(monitorId: Id<"monitors">) {
    // Atomically consume a scan from the daily budget
    try {
      const result = await consumeScan();
      if (!result.success) {
        trackEvent("scan_budget_exceeded", { limit: result.limit });
        toast.error("No manual rescans left today", {
          description: `Your plan has ${result.limit} a day. They reset at midnight UTC. Automatic checks keep running.`,
        });
        return;
      }
    } catch (e) {
      captureException(e, { context: "consumeScan" });
      toast.error("Failed to check scan budget");
      return;
    }

    const monitor = monitors.find((m) => m._id === monitorId);
    if (!monitor) return;

    const startTime = Date.now();

    try {
      // Set status to scanning so the badge updates immediately
      await updateMonitor(monitorId, { status: "scanning" as "active" }); // "scanning" in Convex schema, types regenerate with npx convex dev

      const res = await fetch("/api/scraper/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: monitor.url, prompt: monitor.prompt, name: monitor.name }),
      });
      const json = await res.json();
      const durationMs = Date.now() - startTime;

      if (!res.ok) throw new Error(json.message || json.error || "Failed");

      const matchCount = json.matches?.length ?? 0;
      const totalItems = json.totalItems ?? 0;
      const insights = json.schema?.insights;
      const confidence = insights?.confidence ?? 100;

      // Page inaccessible check
      if (confidence <= 10 && totalItems === 0) {
        const reason = insights?.notices?.[0] ?? "Page appears inaccessible";
        await saveScanError({ id: monitorId, error: reason });
        await createLog({
          monitorId, monitorName: monitor.name, url: monitor.url, prompt: monitor.prompt,
          status: "error" as const, durationMs, error: reason,
          rawResponse: JSON.stringify(json).slice(0, 50000),
          aiConfidence: confidence, aiUnderstanding: insights?.understanding, aiNotices: insights?.notices,
        });
        toast.error("Page inaccessible", { description: reason });
        return;
      }

      await saveScanResult({ id: monitorId, schema: json.schema, matchCount, matches: json.matches ?? [] });
      await createLog({
        monitorId, monitorName: monitor.name, url: monitor.url, prompt: monitor.prompt,
        status: "success" as const, durationMs, itemCount: totalItems, matchCount,
        rawResponse: JSON.stringify(json).slice(0, 50000),
        aiConfidence: insights?.confidence, aiUnderstanding: insights?.understanding,
        aiMatchSignal: insights?.matchSignal, aiNoMatchSignal: insights?.noMatchSignal,
        aiNotices: insights?.notices, matchConditions: json.schema?.matchConditions,
      }).catch((e) => captureException(e, { context: "createLog_success", monitorId }));
      toast.success("Rescan complete", {
        description: `${totalItems} items, ${matchCount} matches`,
      });
      // Scan budget already consumed atomically above
    } catch (e) {
      const msg = errorText(e, e instanceof Error ? e.message : "Rescan failed");
      const durationMs = Date.now() - startTime;
      await saveScanError({ id: monitorId, error: msg }).catch((saveErr) => captureException(saveErr, { context: "saveScanError", monitorId }));
      await createLog({
        monitorId,
        monitorName: monitor.name,
        url: monitor.url,
        prompt: monitor.prompt,
        status: "error" as const,
        durationMs,
        error: msg,
      }).catch((logErr) => captureException(logErr, { context: "createLog_error", monitorId }));
      toast.error("Rescan failed", { description: msg });
    }
  }

  const [deleteTarget, setDeleteTarget] = useState<Doc<"monitors"> | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [matchFilter, setMatchFilter] = useState<MatchFilter>("all");
  const [sort, setSort] = useState<SortKey>("newest");
  // The "new match" and "price down" windows. Ticks so a tab left open
  // drops old badges.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  const [moveTarget, setMoveTarget] = useState<FolderTarget | null>(null);
  const [renameTarget, setRenameTarget] = useState<Doc<"folders"> | null>(null);
  // Counted when the dialog opens, so they do not drop to 0 while it deletes.
  const [deleteFolderTarget, setDeleteFolderTarget] = useState<{
    folder: Doc<"folders">;
    filedMonitors: number;
    products: number;
    monitorCount: number;
  } | null>(null);
  const [collapsed, setCollapsed] = useState<Set<Id<"folders">>>(new Set());
  const folders = useQuery(api.folders.list);
  const [deleteProductTarget, setDeleteProductTarget] = useState<ProductSummary | null>(null);
  const setProductPaused = useMutation(api.monitorGroups.setPaused);
  const setProductMuted = useMutation(api.monitorGroups.setMuted);
  const setFolderPaused = useMutation(api.folders.setPaused);
  const removeProduct = useMutation(api.monitorGroups.remove);

  const matchesSearch = (m: Doc<"monitors">) =>
    !search ||
    m.name.toLowerCase().includes(search.toLowerCase()) ||
    m.url.toLowerCase().includes(search.toLowerCase()) ||
    m.prompt.toLowerCase().includes(search.toLowerCase());
  const matchesStatus = (m: Doc<"monitors">) =>
    statusFilter === "all" || (statusFilter === "muted" ? !!m.muted : m.status === statusFilter);

  // A product's monitors sit under one card, placed where its newest monitor
  // would be. Until products load they wait, rather than flash up on their
  // own, and the empty states wait too.
  const products = useQuery(api.monitorGroups.listMine);
  const productById = new Map((products ?? []).map((p) => [p._id, p]));
  const placed = new Set<Id<"monitorGroups">>();
  const filtered: ({ monitor: Doc<"monitors"> } | { product: ProductSummary; monitors: Doc<"monitors">[] })[] = [];
  for (const m of monitors) {
    const product = m.groupId && productById.get(m.groupId);
    if (!product) {
      if (m.groupId && products === undefined) continue;
      if (matchesSearch(m) && matchesStatus(m) && passesMatchFilter([m], matchFilter, now)) filtered.push({ monitor: m });
      continue;
    }
    if (placed.has(product._id)) continue;
    placed.add(product._id);
    const children = monitors.filter((c) => c.groupId === product._id);
    const nameMatches = product.name.toLowerCase().includes(search.toLowerCase());
    const shown = (c: Doc<"monitors">) => matchesStatus(c) && (nameMatches || matchesSearch(c));
    // "No matches" is about the whole product; the others need one listing
    // that passes every filter at once.
    const passes =
      matchFilter === "none"
        ? children.some(shown) && passesMatchFilter(children, "none", now)
        : children.some((c) => shown(c) && passesMatchFilter([c], matchFilter, now));
    if (passes) {
      filtered.push({ product, monitors: children });
    }
  }

  type Item = (typeof filtered)[number];
  const sorted = sortEntries(
    filtered.map((item) =>
      "product" in item
        ? { item, name: item.product.name, monitors: item.monitors }
        : { item, name: item.monitor.name, monitors: [item.monitor] }
    ),
    sort
  ).map(({ item }) => item);
  const renderItem = (item: Item) => "product" in item ? (
            <ProductCard
              key={item.product._id}
              product={item.product}
              monitors={item.monitors}
              now={now}
              onMoveToFolder={() =>
                setMoveTarget({ productId: item.product._id, name: item.product.name, folderId: item.product.folderId })
              }
              onSetPaused={async (paused) => {
                try {
                  const changed = await setProductPaused({ id: item.product._id, paused });
                  // The same event per monitor as the product page's pause.
                  for (let i = 0; i < changed; i++) (paused ? trackMonitorPaused : trackMonitorResumed)();
                  toast.success(`${paused ? "Paused" : "Resumed"} ${changed} listing${changed === 1 ? "" : "s"}`);
                } catch (err) {
                  toast.error("Failed to update product", { description: errorText(err, "Try again.") });
                }
              }}
              onSetMuted={async (muted) => {
                try {
                  const changed = await setProductMuted({ id: item.product._id, muted });
                  trackEvent(muted ? "product_muted" : "product_unmuted", { product_id: item.product._id, changed });
                  toast.success(`${muted ? "Muted" : "Unmuted"} ${changed} listing${changed === 1 ? "" : "s"}`);
                } catch (err) {
                  toast.error("Failed to update product", { description: errorText(err, "Try again.") });
                }
              }}
              onDelete={() => setDeleteProductTarget(item.product)}
            />
          ) : (
            <MonitorCard
              key={item.monitor._id}
              monitor={item.monitor}
              now={now}
              onTogglePause={async (id) => {
                const m = monitors.find((x) => x._id === id);
                if (!m) return;
                try {
                  await togglePause(id);
                  if (isPausedOrPausing(m, Date.now())) trackMonitorResumed();
                  else trackMonitorPaused();
                  toast.success(pauseToast(m, Date.now()));
                } catch (err) {
                  toast.error("Failed to update monitor", { description: errorText(err, "Try again.") });
                }
              }}
              onRescan={handleRescan}
              onToggleMute={async (id) => {
                try {
                  const newMuted = await toggleMute(id);
                  trackEvent(newMuted ? "monitor_muted" : "monitor_unmuted", { monitor_id: id });
                  toast.success(newMuted ? "Monitor muted — notifications paused" : "Monitor unmuted — notifications resumed");
                } catch (err) {
                  captureException(err, { context: "toggleMute", monitorId: id });
                  toast.error("Failed to update monitor");
                }
              }}
              onDelete={(id) => {
                const m = monitors.find((x) => x._id === id);
                if (m) setDeleteTarget(m);
              }}
              onClone={(m) => handleClone(m)}
              onMoveToFolder={(m) => setMoveTarget({ monitorId: m._id, name: m.name, folderId: m.folderId })}
            />
          );

  // Everything outside a folder shows as before; each folder follows as its
  // own section. Empty folders show only when nothing is filtered, so they
  // can still be renamed or deleted.
  const folderOf = (item: Item) => ("product" in item ? item.product.folderId : item.monitor.folderId);
  const folderIds = new Set((folders ?? []).map((f) => f._id));
  // Filed items wait for the folder list rather than showing unfiled and
  // then jumping into their folder.
  const unfiled = sorted.filter((item) => {
    const id = folderOf(item);
    return !id || (folders !== undefined && !folderIds.has(id));
  });
  const filtering = search !== "" || statusFilter !== "all" || matchFilter !== "all";
  // Every monitor each folder holds, a product's listings included, whatever the filters show.
  const monitorsByFolder = new Map<Id<"folders">, Doc<"monitors">[]>();
  for (const m of monitors) {
    const folderId = m.groupId !== undefined ? productById.get(m.groupId)?.folderId : m.folderId;
    if (!folderId) continue;
    const list = monitorsByFolder.get(folderId);
    if (list) list.push(m);
    else monitorsByFolder.set(folderId, [m]);
  }
  const folderMonitors = (folderId: Id<"folders">) => monitorsByFolder.get(folderId) ?? [];
  async function pauseFolder(folder: Doc<"folders">, paused: boolean) {
    try {
      const changed = await setFolderPaused({ id: folder._id, paused });
      // The same event per monitor as the pause on one monitor.
      for (let i = 0; i < changed; i++) (paused ? trackMonitorPaused : trackMonitorResumed)();
      toast.success(`${paused ? "Paused" : "Resumed"} ${changed} monitor${changed === 1 ? "" : "s"}`);
    } catch (err) {
      toast.error("Failed to update the folder", { description: errorText(err, "Try again.") });
    }
  }
  const sections = (folders ?? [])
    .map((folder) => ({ folder, items: sorted.filter((item) => folderOf(item) === folder._id) }))
    .filter(({ items }) => items.length > 0 || !filtering);

  return (
    <div className="space-y-10">
      <UpgradeBanner tier={tier} tierResolved={tierResolved} atLimit={atLimit} />

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="page-title">Dashboard</h1>
          <p className="text-muted-foreground mt-1 sm:mt-2 text-sm leading-relaxed">
            Monitor any website with natural language
          </p>
        </div>
        {atLimit ? (
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full sm:w-auto">
            <p className="text-xs text-muted-foreground text-center sm:text-right">
              {monitors.length}/{maxMonitors} monitors used
            </p>
            <Link href="/dashboard/settings?tab=billing">
              <Button className="gap-2 shadow-md shadow-primary/15 w-full sm:w-auto">
                <Sparkles className="h-5 w-5" />
                Upgrade to add more
              </Button>
            </Link>
          </div>
        ) : (
          <Button onClick={openCreate} className="gap-2 shadow-md shadow-primary/15 w-full sm:w-auto">
            <Plus className="h-5 w-5" />
            New monitor
          </Button>
        )}
      </div>

      <div className="space-y-3">
        <StatsCards monitors={monitors} />
        {scanBudget && (
          <p className="text-xs text-muted-foreground">
            {scanBudget.remaining} of {scanBudget.limit} manual rescans left today
          </p>
        )}
      </div>

      <OnboardingChecklist />

      <div className="flex flex-col sm:flex-row sm:items-end gap-3">
        <div className="flex-1 sm:max-w-sm">
          <label htmlFor="monitor-search" className="text-xs text-muted-foreground mb-1 block">Search</label>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              id="monitor-search"
              placeholder="Search monitors..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9"
            />
          </div>
        </div>
        <div>
          <label htmlFor="monitor-status" className="text-xs text-muted-foreground mb-1 block">Status</label>
          <Select items={STATUS_FILTERS} value={statusFilter} onValueChange={(v) => v && setStatusFilter(v)}>
            <SelectTrigger id="monitor-status" className="w-full sm:w-[150px]">
              <SelectValue placeholder="Status" />
            </SelectTrigger>
            <SelectContent>
              {STATUS_FILTERS.map(({ value, label }) => (
                <SelectItem key={value} value={value}>{label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <label htmlFor="monitor-matches" className="text-xs text-muted-foreground mb-1 block">Show</label>
          <Select items={MATCH_FILTERS} value={matchFilter} onValueChange={(v) => v && setMatchFilter(v)}>
            <SelectTrigger id="monitor-matches" className="w-full sm:w-[180px]">
              <SelectValue placeholder="Show" />
            </SelectTrigger>
            <SelectContent>
              {MATCH_FILTERS.map(({ value, label }) => (
                <SelectItem key={value} value={value}>{label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <label htmlFor="monitor-sort" className="text-xs text-muted-foreground mb-1 block">Sort</label>
          <Select items={SORTS} value={sort} onValueChange={(v) => v && setSort(v)}>
            <SelectTrigger id="monitor-sort" className="w-full sm:w-[150px]">
              <SelectValue placeholder="Sort" />
            </SelectTrigger>
            <SelectContent>
              {SORTS.map(({ value, label }) => (
                <SelectItem key={value} value={value}>{label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="space-y-4">
        {filtered.length === 0 && products !== undefined ? (
          monitors.length === 0 ? (
            <div className="rounded-xl border border-border bg-card py-16 px-8">
              <div className="max-w-lg mx-auto text-center">
                <div className="flex h-16 w-16 items-center justify-center rounded-full bg-primary/5 mx-auto mb-6">
                  <Radar className="h-7 w-7 text-primary/60" />
                </div>
                <h2 className="section-title mb-2">Welcome to PageAlert</h2>
                <p className="text-sm text-muted-foreground mb-8 leading-relaxed">
                  Monitor any website with AI. Just paste a URL and describe what you&apos;re looking for.
                </p>

                <Button onClick={openCreate} className="gap-2 shadow-md shadow-primary/15 mb-10">
                  <Plus className="h-5 w-5" />
                  Create your first monitor
                </Button>

                <div className="text-left space-y-4">
                  <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Ideas to get started</p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {[
                      { title: "Track a price drop", desc: "\"MacBook Pro under $1500\"" },
                      { title: "Restock alert", desc: "\"PS5 console in stock\"" },
                      { title: "New listings", desc: "\"3 bed house under 400k in Bristol\"" },
                      { title: "Job monitoring", desc: "\"Senior React developer remote\"" },
                    ].map((example) => (
                      <div key={example.title} className="rounded-lg bg-background/50 border border-border p-3 text-left">
                        <p className="text-sm font-medium">{example.title}</p>
                        <p className="text-xs text-muted-foreground mt-0.5 italic">{example.desc}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <EmptyState title="No monitors found.">Try a different search or filter.</EmptyState>
          )
        ) : (
          <>
            {unfiled.map(renderItem)}
            {sections.map(({ folder, items }) => {
              const open = !collapsed.has(folder._id);
              const inFolder = folderMonitors(folder._id);
              return (
                <section key={folder._id} className="space-y-3 pt-2">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() =>
                        setCollapsed((prev) => {
                          const next = new Set(prev);
                          if (open) next.add(folder._id);
                          else next.delete(folder._id);
                          return next;
                        })
                      }
                      className="flex min-w-0 flex-1 items-center gap-2 rounded-md py-1 text-left text-sm font-medium hover:text-primary"
                    >
                      <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${open ? "" : "-rotate-90"}`} />
                      <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <span className="truncate">{folder.name}</span>
                      <span className="text-xs font-normal text-muted-foreground">{items.length}</span>
                    </button>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        aria-label={`Folder actions for ${folder.name}`}
                        className="inline-flex h-8 w-8 max-sm:h-11 max-sm:w-11 items-center justify-center rounded-lg hover:bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <MoreVertical className="h-4 w-4" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {inFolder.some((m) => !isPausedOrPausing(m, now)) && (
                          <DropdownMenuItem onClick={() => pauseFolder(folder, true)}>
                            Pause all
                          </DropdownMenuItem>
                        )}
                        {inFolder.some((m) => isPausedOrPausing(m, now)) && (
                          <DropdownMenuItem onClick={() => pauseFolder(folder, false)}>
                            Resume all
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem onClick={() => setRenameTarget(folder)}>Rename</DropdownMenuItem>
                        <DropdownMenuItem className="text-destructive" onClick={() =>
                            setDeleteFolderTarget({
                              folder,
                              filedMonitors: inFolder.filter((m) => m.groupId === undefined).length,
                              products: (products ?? []).filter((p) => p.folderId === folder._id).length,
                              monitorCount: inFolder.length,
                            })
                          }>
                          Delete folder
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                  {open && (
                    <div className="space-y-4 border-l border-border/60 pl-3 sm:pl-4">
                      {items.length > 0 ? (
                        items.map(renderItem)
                      ) : (
                        <p className="text-sm text-muted-foreground">Empty. Use &ldquo;Move to folder&rdquo; on a monitor or product.</p>
                      )}
                    </div>
                  )}
                </section>
              );
            })}
          </>
        )}
      </div>

      <ReviewPrompt />

      <MoveToFolderDialog target={moveTarget} onClose={() => setMoveTarget(null)} />
      <RenameFolderDialog folder={renameTarget} onClose={() => setRenameTarget(null)} />
      <DeleteFolderDialog
        folder={deleteFolderTarget?.folder ?? null}
        filedMonitors={deleteFolderTarget?.filedMonitors ?? 0}
        products={deleteFolderTarget?.products ?? 0}
        monitorCount={deleteFolderTarget?.monitorCount ?? 0}
        onClose={() => setDeleteFolderTarget(null)}
      />

      <DeleteDialog
        open={!!deleteProductTarget}
        onOpenChange={(open) => !open && setDeleteProductTarget(null)}
        onConfirm={async () => {
          if (!deleteProductTarget) return;
          try {
            await removeProduct({ id: deleteProductTarget._id });
          } catch (err) {
            toast.error("Failed to delete", { description: errorText(err, "Try again.") });
            throw err;
          }
          for (let i = 0; i < deleteProductTarget.watching; i++) trackMonitorDeleted();
          toast.success("Product deleted");
          setDeleteProductTarget(null);
        }}
        monitorName={deleteProductTarget?.name ?? ""}
        title="Delete product"
        detail={`This deletes its ${deleteProductTarget?.watching ?? 0} monitor${deleteProductTarget?.watching === 1 ? "" : "s"} and their history, and cannot be undone.`}
      />

      <DeleteDialog
        open={!!deleteTarget}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return;
          try {
            await deleteMonitor(deleteTarget._id);
          } catch (err) {
            toast.error("Failed to delete", { description: errorText(err, "Try again.") });
            throw err;
          }
          trackMonitorDeleted();
          toast.success("Monitor deleted");
          setDeleteTarget(null);
        }}
        monitorName={deleteTarget?.name ?? ""}
      />
    </div>
  );
}
