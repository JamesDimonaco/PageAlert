"use client";

import { ChevronDown, RotateCw } from "lucide-react";
import { isProductMonitor, type ExtractedItem, type ExtractionSchema } from "@prowl/shared";
import { AiInsightsCard } from "@/components/prowl/ai-insights";
import { MatchChecks } from "@/components/prowl/match-checks";
import { Button } from "@/components/ui/button";

/** What counts as a match, in one sentence, with the exact rules folded underneath. */
export function LookFor({
  monitor,
  product,
  items,
  unread,
  onChange,
  onRescan,
}: {
  monitor: { prompt: string; schema?: unknown; groupId?: string; url: string; alertOn?: { backInStock?: boolean } };
  /** The one product a product page is about. */
  product: ExtractedItem | null;
  items: ExtractedItem[];
  /** The owner changed the words, and no scan has read the page with them yet. */
  unread: boolean;
  onChange: () => void;
  onRescan: () => void;
}) {
  const schema = monitor.schema as ExtractionSchema | undefined;
  const conditions = schema?.matchConditions ?? {};
  const insights = schema?.insights;
  const checks = (
    <MatchChecks
      // On a product page the checks are about the product, not the related items listed with it.
      items={product ? [product] : items}
      conditions={conditions}
      showStockHint={isProductMonitor(monitor) && monitor.alertOn?.backInStock !== true && !conditions.inStockOnly}
      onOpenSettings={onChange}
    />
  );
  return (
    <section aria-label="What we look for">
      <h2 className="section-title mb-3">What we look for</h2>
      <div className="rounded-xl border border-border bg-card p-4 sm:p-5">
        <div className="flex flex-col gap-x-6 gap-y-2 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <p className="text-sm leading-relaxed">{insights?.understanding ?? monitor.prompt}</p>
            {insights && <p className="mt-1.5 text-xs text-muted-foreground break-words">You asked: &ldquo;{monitor.prompt}&rdquo;</p>}
          </div>
          <Button variant="link" size="sm" className="h-auto shrink-0 justify-start p-0" onClick={onChange}>
            Not right? Change it
          </Button>
        </div>
        {unread && (
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-amber-500/10 px-3 py-2 text-sm">
            <span className="text-warning">You changed the words. We use the old ones until a rescan.</span>
            <Button variant="outline" size="sm" className="gap-1.5" onClick={onRescan}>
              <RotateCw className="h-3.5 w-3.5" /> Rescan now
            </Button>
          </div>
        )}
        {/* On a product page each rule shows the product's own price and stock, so it stays in view. */}
        {product && <div className="mt-4">{checks}</div>}
        {(insights || (!product && items.length > 0)) && (
          <details className="group mt-3 text-sm">
            <summary className="flex cursor-pointer list-none items-center gap-1.5 text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
              <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" />
              {product ? "What the AI noticed" : "The exact rules"}
              {insights && insights.confidence < 80 && <span className="text-warning">· {insights.confidence}% sure</span>}
            </summary>
            <div className="mt-3 space-y-4">
              {!product && checks}
              {insights && <AiInsightsCard insights={insights} />}
            </div>
          </details>
        )}
      </div>
    </section>
  );
}
