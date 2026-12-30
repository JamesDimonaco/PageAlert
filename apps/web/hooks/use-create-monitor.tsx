"use client";

import {
  createContext,
  useContext,
  useState,
  useCallback,
  useRef,
  type ReactNode,
} from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { NEVER_SUCCEEDED_RETRY_DAYS } from "@/convex/shared";
import { CreateMonitorSheet } from "@/components/prowl/create-monitor-sheet";
import type { Channel } from "@/components/prowl/channel-selector";
import { toast } from "sonner";
import { isUnreadableScan } from "@prowl/shared";
import { trackMonitorCreated, trackScanStarted, trackScanCompleted, trackScanFailed } from "@/lib/posthog";
import { errorText } from "@/lib/utils";

export interface CloneDefaults {
  name: string;
  url: string;
  prompt: string;
  /** Set by Clone and ?find= links. The sheet opens on "Find a product" with this search. */
  searchTerm?: string;
  /** Text to guess the product's alerts from, in place of `prompt`, when it must stay out of the form. */
  alertPrompt?: string;
}

export type ScanStage = "idle" | "scraping" | "extracting" | "saving" | "done";

interface CreateMonitorContextValue {
  open: () => void;
  openWithDefaults: (defaults: CloneDefaults) => void;
  close: () => void;
  activeMonitorId: Id<"monitors"> | null;
  isScanning: boolean;
  scanStage: ScanStage;
  isOpen: boolean;
}

const CreateMonitorContext = createContext<CreateMonitorContextValue>({
  open: () => {},
  openWithDefaults: () => {},
  close: () => {},
  activeMonitorId: null,
  isScanning: false,
  scanStage: "idle",
  isOpen: false,
});

export function useCreateMonitor() {
  return useContext(CreateMonitorContext);
}

export function CreateMonitorProvider({ children }: { children: ReactNode }) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const [activeMonitorId, setActiveMonitorId] = useState<Id<"monitors"> | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [scanStage, setScanStage] = useState<ScanStage>("idle");
  const [cloneDefaults, setCloneDefaults] = useState<CloneDefaults | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const isSubmittingRef = useRef(false);

  const createMutation = useMutation(api.monitors.create);
  const saveScanResult = useMutation(api.monitors.saveScanResult);
  const saveScanError = useMutation(api.monitors.saveScanError);
  const removeMutation = useMutation(api.monitors.remove);
  const createLog = useMutation(api.logs.create);
  // The first scan spends one of today's scans on the server. Asked here so
  // a user with none left is told before a monitor is made that cannot be scanned.
  const scanBudget = useQuery(api.tiers.canScan);

  const open = useCallback(() => {
    if (!isScanning) {
      setActiveMonitorId(null);
    }
    setCloneDefaults(null);
    setSheetOpen(true);
  }, [isScanning]);

  const openWithDefaults = useCallback((defaults: CloneDefaults) => {
    if (!isScanning) {
      setActiveMonitorId(null);
    }
    setCloneDefaults(defaults);
    setSheetOpen(true);
  }, [isScanning]);

  const close = useCallback(() => {
    setSheetOpen(false);
  }, []);

  const startScan = useCallback(
    async (data: {
      name: string;
      url: string;
      prompt: string;
      checkInterval: "5m" | "15m" | "30m" | "1h" | "6h" | "24h";
      notificationChannels?: Channel[];
    }) => {
      if (isSubmittingRef.current) return;
      if (scanBudget && !scanBudget.canScan) {
        toast.error("No scans left today", {
          description: `Your plan has ${scanBudget.limit} a day, and a new monitor's first scan is one. They reset at midnight UTC.`,
        });
        return;
      }
      isSubmittingRef.current = true;

      let monitorId: Id<"monitors">;
      try {
        monitorId = await createMutation(data);
        trackMonitorCreated({ url: data.url, prompt: data.prompt, checkInterval: data.checkInterval });
      } catch (e) {
        isSubmittingRef.current = false;
        const msg = errorText(e, "Try again.");
        toast.error("Failed to create monitor", { description: msg });
        return;
      }

      trackScanStarted({ url: data.url });

      setActiveMonitorId(monitorId);
      setIsScanning(true);
      setScanStage("scraping");

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const startTime = Date.now();

      let alreadyLogged = false;
      try {
        // ---- Stage 1: Scrape the page with Playwright ----
        const scrapeRes = await fetch("/api/scraper/scrape", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // The id lets the route retry through the proxy if the site blocks us.
          body: JSON.stringify({ url: data.url, about: `${data.name} ${data.prompt}`, monitorId }),
          signal: controller.signal,
        });

        const scrapeJson = await scrapeRes.json();

        if (!scrapeRes.ok) {
          const errorMsg = scrapeJson.message || scrapeJson.error || "Scrape failed";
          const durationMs = Date.now() - startTime;

          await createLog({
            monitorId,
            monitorName: data.name,
            url: data.url,
            prompt: data.prompt,
            status: scrapeRes.status === 502 || scrapeRes.status === 504 ? "timeout" : "error",
            durationMs,
            error: errorMsg,
            rawResponse: JSON.stringify(scrapeJson).slice(0, 10000),
          });
          alreadyLogged = true;

          throw new Error(errorMsg);
        }

        // Check for blocked status from the scraper
        if (scrapeJson.blocked) {
          const errorMsg = `Site is blocking automated access: ${scrapeJson.blockReason ?? "anti-bot protection detected"}`;
          const durationMs = Date.now() - startTime;

          await createLog({
            monitorId,
            monitorName: data.name,
            url: data.url,
            prompt: data.prompt,
            status: "error",
            durationMs,
            error: errorMsg,
          });
          alreadyLogged = true;

          throw new Error(errorMsg);
        }

        // ---- Stage 2: AI extraction ----
        setScanStage("extracting");

        const res = await fetch("/api/scraper/extract", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            url: data.url,
            prompt: data.prompt,
            name: data.name,
            scrapedText: scrapeJson.text,
          }),
          signal: controller.signal,
        });

        const json = await res.json();
        const durationMs = Date.now() - startTime;

        if (!res.ok) {
          const errorMsg = json.message || json.error || "Extraction failed";

          await createLog({
            monitorId,
            monitorName: data.name,
            url: data.url,
            prompt: data.prompt,
            status: res.status === 502 || res.status === 504 ? "timeout" : "error",
            durationMs,
            error: errorMsg,
            rawResponse: JSON.stringify(json).slice(0, 10000),
          });
          alreadyLogged = true;

          throw new Error(errorMsg);
        }

        // ---- Stage 3: Save results ----
        setScanStage("saving");

        const matchCount = json.matches?.length ?? 0;
        const totalItems = json.totalItems ?? json.schema?.items?.length ?? 0;
        const insights = json.schema?.insights;
        const confidence = insights?.confidence ?? 100;

        // Near-zero confidence and no items means the page is likely
        // inaccessible (blocked, access denied, CAPTCHA, etc.)
        if (isUnreadableScan({ confidence, totalItems })) {
          const reason = insights?.notices?.[0] ?? "Page appears inaccessible - no data could be extracted";

          trackScanFailed({ url: data.url, error: reason, durationMs });

          await saveScanError({ id: monitorId, error: reason });

          await createLog({
            monitorId,
            monitorName: data.name,
            url: data.url,
            prompt: data.prompt,
            status: "error",
            durationMs,
            error: reason,
            rawResponse: JSON.stringify(json).slice(0, 50000),
            aiConfidence: confidence,
            aiUnderstanding: insights?.understanding,
            aiNotices: insights?.notices,
          });

          toast.error("Page inaccessible", { description: reason });
          return;
        }

        await saveScanResult({
          id: monitorId,
          schema: json.schema,
          matchCount,
          contentFingerprint: json.contentHash,
          matches: json.matches ?? [],
        });

        await createLog({
          monitorId,
          monitorName: data.name,
          url: data.url,
          prompt: data.prompt,
          status: "success",
          durationMs,
          itemCount: totalItems,
          matchCount,
          rawResponse: JSON.stringify(json).slice(0, 50000),
          aiConfidence: insights?.confidence,
          aiUnderstanding: insights?.understanding,
          aiMatchSignal: insights?.matchSignal,
          aiNoMatchSignal: insights?.noMatchSignal,
          aiNotices: insights?.notices,
          matchConditions: json.schema?.matchConditions,
        }).catch(() => {});

        trackScanCompleted({ url: data.url, itemCount: totalItems, matchCount, durationMs, confidence: insights?.confidence });

        setScanStage("done");
      } catch (e) {
        if (e instanceof Error && e.name === "AbortError") return;
        const msg = errorText(e, e instanceof Error ? e.message : "Scan failed");
        const durationMs = Date.now() - startTime;

        trackScanFailed({ url: data.url, error: msg, durationMs });

        const endedAs = await saveScanError({ id: monitorId, error: msg }).catch(() => undefined);

        if (!alreadyLogged) {
          await createLog({
            monitorId,
            url: data.url,
            prompt: data.prompt,
            status: msg.includes("timed out") || msg.includes("Timeout") || msg.includes("Failed to reach") ? "timeout" : "error",
            durationMs,
            error: msg,
          }).catch(() => {});
        }

        const isBlocked = msg.includes("blocking") || msg.includes("anti-bot") || msg.includes("CAPTCHA") || msg.includes("blocked");
        if (isBlocked && endedAs === "paused") {
          toast("This site blocked our first look", {
            description: "The monitor is paused, as you asked. When you resume it, we'll try again.",
            duration: 8000,
          });
        } else if (isBlocked) {
          toast("This site blocked our first look", {
            description: `That often clears up, so we'll keep trying for up to ${NEVER_SUCCEEDED_RETRY_DAYS} days and email you if we never get in.`,
            duration: 8000,
          });
        } else {
          toast.error("Scan failed", { description: msg });
        }
      } finally {
        setIsScanning(false);
        setScanStage("idle");
        isSubmittingRef.current = false;
      }
    },
    [createMutation, saveScanResult, saveScanError, createLog, scanBudget]
  );

  const cancelScan = useCallback(async () => {
    abortRef.current?.abort();
    if (activeMonitorId) {
      try {
        await removeMutation({ id: activeMonitorId });
      } catch { /* */ }
    }
    setActiveMonitorId(null);
    setIsScanning(false);
    setSheetOpen(false);
  }, [activeMonitorId, removeMutation]);

  const confirmMonitor = useCallback(() => {
    setActiveMonitorId(null);
    setSheetOpen(false);
  }, []);

  return (
    <CreateMonitorContext.Provider
      value={{ open, openWithDefaults, close, activeMonitorId, isScanning, scanStage, isOpen: sheetOpen }}
    >
      {children}
      <CreateMonitorSheet
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        activeMonitorId={activeMonitorId}
        isScanning={isScanning}
        scanStage={scanStage}
        onStartScan={startScan}
        onCancelScan={cancelScan}
        onConfirm={confirmMonitor}
        cloneDefaults={cloneDefaults}
        onCloneDefaultsConsumed={() => setCloneDefaults(null)}
      />
    </CreateMonitorContext.Provider>
  );
}
