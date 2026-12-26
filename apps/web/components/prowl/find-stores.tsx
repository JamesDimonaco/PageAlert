"use client";

import { useCallback, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { useRouter } from "next/navigation";
import { Loader2, Store } from "lucide-react";
import { toast } from "sonner";
import { formatMinorUnits } from "@prowl/shared";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { AlertOn } from "@/convex/schema";
import { displayHost, wantsProductAlerts } from "@/convex/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { trackEvent } from "@/lib/posthog";
import { errorText } from "@/lib/utils";

type Source = "card" | "detail";

/**
 * "Find other stores" for one monitor: `open` shows the confirm dialog, and
 * `dialog` must be rendered once. Every button for the monitor shares it, so
 * they share one busy state too.
 */
export function useFindStores(monitorId: Id<"monitors">, url: string, source: Source) {
  const [open, setOpen] = useState(false);
  return {
    open: useCallback(() => setOpen(true), []),
    dialog: <FindStoresDialog monitorId={monitorId} url={url} source={source} open={open} onOpenChange={setOpen} />,
  };
}

function describeAlerts(alertOn: AlertOn): string {
  const parts: string[] = [];
  if (alertOn.backInStock) parts.push("it's back in stock");
  if (alertOn.priceDrop) parts.push("the price drops");
  if (alertOn.priceBelow) {
    const { amount, currency } = alertOn.priceBelow;
    const price = formatMinorUnits(amount, currency);
    parts.push(price ? `the price is ${price} or less` : "the price falls below your target");
  }
  return parts.join(", or ");
}

function FindStoresDialog({
  monitorId,
  url,
  source,
  open,
  onOpenChange,
}: {
  monitorId: Id<"monitors">;
  url: string;
  source: Source;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const preview = useQuery(api.monitorGroups.conversionPreview, open ? { monitorId } : "skip");
  // The client compares the count's day with its own UTC date: a query can't read the clock.
  const searches = useQuery(api.productSearch.status, open ? {} : "skip");
  const noSearchesLeft =
    searches != null && searches.day === new Date().toISOString().slice(0, 10) && searches.used >= searches.limit;
  const convert = useMutation(api.monitorGroups.convertMonitor);
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [typedName, setTypedName] = useState<string>();
  const askName = preview && !("refusal" in preview) ? preview.askName : undefined;
  const name = typedName ?? askName;
  const nameTooShort = name !== undefined && name.trim().length < 2;

  // Opens the product with ?find=1 so its page runs the store search. That can
  // take two minutes, and this monitor's card leaves the dashboard at once.
  async function confirm() {
    if (busy) return;
    setBusy(true);
    try {
      const groupId = await convert({ monitorId, name });
      trackEvent("monitor_converted_to_product", { source, never_read: askName !== undefined });
      router.push(`/dashboard/products/${groupId}?find=1`);
    } catch (err) {
      toast.error(errorText(err, "Couldn't search for other stores. Try again."));
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Find other stores</DialogTitle>
          <DialogDescription>
            This monitor becomes a product, with {displayHost(url)} as its first shop. Then we search for other shops
            selling it, and you pick which to watch.
          </DialogDescription>
        </DialogHeader>
        {preview === undefined ? (
          <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />
        ) : "refusal" in preview ? (
          <p className="text-sm text-destructive">{preview.refusal}</p>
        ) : (
          <div className="space-y-3 text-sm">
            {askName !== undefined && (
              <div className="space-y-1.5">
                <Label htmlFor="find-stores-name">What is the product?</Label>
                <Input
                  id="find-stores-name"
                  value={name}
                  onChange={(e) => setTypedName(e.target.value)}
                  placeholder="Brand and model"
                  maxLength={200}
                />
                <p className="text-muted-foreground">
                  We couldn&apos;t read the page, so we search for this name. It only works for something shops sell.
                </p>
              </div>
            )}
            <p>
              You&apos;ll be alerted when {describeAlerts(preview.alertOn)}. You can change this on the product
              afterwards.
            </p>
            <p className="text-muted-foreground">
              It stops using your prompt, &ldquo;{preview.oldPrompt}&rdquo;, so anything else it asks for, like a size
              or colour, no longer alerts. Price and match history stay.
            </p>
            {noSearchesLeft ? (
              <p className="text-destructive">You&apos;ve used all your store searches for today. Try again tomorrow.</p>
            ) : (
              <p className="text-muted-foreground">This uses one of today&apos;s store searches.</p>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void confirm()} disabled={busy || noSearchesLeft || nameTooShort || !preview || "refusal" in preview} className="gap-1.5">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Store className="h-4 w-4" />}
            Find other stores
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function FindStoresButton({ onClick, variant = "outline" }: { onClick: () => void; variant?: "outline" | "default" }) {
  return (
    <Button variant={variant} size="sm" className="relative z-10 gap-1.5 max-sm:h-11" onClick={onClick}>
      <Store className="h-4 w-4" />
      Find other stores
    </Button>
  );
}

/**
 * Whether a monitor's card and page show the out-of-stock callout: its last
 * read found it sold out. Only while it still reads stock, since an old
 * reading is never updated once stock and price alerts are off.
 */
export function showOutOfStock(monitor: { alertOn?: AlertOn; lastSeen?: { inStock?: boolean } }): boolean {
  return wantsProductAlerts(monitor.alertOn) && monitor.lastSeen?.inStock === false;
}

export function OutOfStockCallout({ url, onFind }: { url: string; onFind: () => void }) {
  return (
    <div className="relative z-10 flex flex-wrap items-center gap-3 rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-2.5">
      <p className="min-w-0 flex-1 text-sm">
        <span className="font-medium">Out of stock at {displayHost(url)}.</span>{" "}
        <span className="text-muted-foreground">Search other shops and watch them here too.</span>
      </p>
      <FindStoresButton onClick={onFind} variant="default" />
    </div>
  );
}

/** For a page we have never managed to read: another shop may let us in. */
export function BlockedStores({ onFind }: { onFind: () => void }) {
  return (
    <div className="mt-3 space-y-2">
      <p className="text-sm text-muted-foreground">
        Is it something you can buy? Another shop may let us in. If not, a different page on this site might.
      </p>
      <FindStoresButton onClick={onFind} />
    </div>
  );
}
