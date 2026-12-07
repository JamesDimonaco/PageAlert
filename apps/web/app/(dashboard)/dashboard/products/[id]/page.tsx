"use client";

import { use, useEffect, useRef, useState } from "react";
import { isPausedOrPausing } from "@/convex/shared";
import Link from "next/link";
import { BackLink } from "@/components/prowl/back-link";
import { useRouter, useSearchParams } from "next/navigation";
import { useAction, useMutation, useQuery } from "convex/react";
import { ExternalLink, Loader2, MoreVertical, Pause, Play, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { SEARCH_REGIONS, formatMinorUnits } from "@prowl/shared";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { StatusBadge } from "@/components/prowl/status-badge";
import { DeleteDialog } from "@/components/prowl/delete-dialog";
import { UpgradeBanner } from "@/components/prowl/upgrade-banner";
import { MonitorChannelNudge } from "@/components/prowl/channel-coverage";
import { planNotes, ProductCriteriaForm } from "@/components/prowl/product-criteria-form";
import { useTier } from "@/hooks/use-tier";
import { toSafeUrl } from "@/lib/format";
import { timeAgo } from "@/lib/time";
import {
  trackFindMoreListingsClicked,
  trackListingReviewed,
  trackMonitorPaused,
  trackMonitorResumed,
} from "@/lib/posthog";
import { errorText } from "@/lib/utils";

type Product = NonNullable<ReturnType<typeof useProduct>>;
type Listing = Product["listings"][number];

function useProduct(id: Id<"monitorGroups">) {
  return useQuery(api.monitorGroups.get, { id });
}

const FAILED = "Something went wrong. Try again.";

export default function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const groupId = id as Id<"monitorGroups">;
  const product = useProduct(groupId);
  const monitors = useQuery(api.monitors.list);
  const { tier, resolved: tierResolved, maxMonitors, isLoading: tierLoading } = useTier();
  const watchListing = useMutation(api.monitorGroups.watchListing);
  const unwatchListing = useMutation(api.monitorGroups.unwatchListing);
  const setListingDismissed = useMutation(api.monitorGroups.setListingDismissed);
  const setPaused = useMutation(api.monitorGroups.setPaused);
  const removeProduct = useMutation(api.monitorGroups.remove);
  const findMore = useAction(api.productSearch.findMore);
  const router = useRouter();
  const [finding, setFinding] = useState(false);
  // Tells a running scan from a stuck one; a minute is fine enough.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  // "Find other stores" on a monitor lands here with ?find=1 once it is a
  // product, so the slow search runs where its progress shows. Cleared from
  // the URL first, so a reload does not spend another search.
  const searchParams = useSearchParams();
  const findRequested = useRef(false);
  useEffect(() => {
    if (searchParams.get("find") !== "1" || findRequested.current) return;
    findRequested.current = true;
    router.replace(`/dashboard/products/${groupId}`, { scroll: false });
    void findMoreListings();
  }, [searchParams]); // eslint-disable-line react-hooks/exhaustive-deps -- runs once per landing

  // Marked "New" until the user leaves the page.
  const [newUrls, setNewUrls] = useState<ReadonlySet<string>>(new Set());
  const [showDismissed, setShowDismissed] = useState(false);
  const [busyUrls, setBusyUrls] = useState<ReadonlySet<string>>(new Set());
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [unwatching, setUnwatching] = useState<Listing | null>(null);

  if (product === undefined) {
    return (
      <div className="flex items-center justify-center py-32">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (product === null) {
    return (
      <div className="flex flex-col items-center justify-center py-32">
        <p className="text-lg font-semibold mb-2">Product not found</p>
        <Link href="/dashboard" className={buttonVariants({ variant: "outline" })}>Back to dashboard</Link>
      </div>
    );
  }

  const watched = product.listings.filter((l) => l.monitor !== null);
  const dismissedCount = product.listings.filter((l) => l.state === "dismissed").length;
  const shown = product.listings.filter((l) => showDismissed || l.state !== "dismissed");
  const watchedRows = shown.filter((l) => l.state === "watching");
  const otherRows = shown.filter((l) => l.state !== "watching");
  const region = SEARCH_REGIONS.find((r) => r.code === product.region)?.name ?? product.region;
  // Every monitor counts toward the plan, paused ones included.
  const full = monitors !== undefined && !tierLoading && monitors.length >= maxMonitors;
  const hasSuggestions = product.listings.some((l) => l.state === "suggested");

  /** Runs one row's action. It may return notes on what the plan changed. */
  async function act(url: string, action: () => Promise<string[] | void>, done: string) {
    setBusyUrls((prev) => new Set(prev).add(url));
    try {
      const notes = await action();
      if (notes && notes.length > 0) toast.warning(done, { description: notes.join(" "), duration: 10000 });
      else toast.success(done);
    } catch (err) {
      toast.error(errorText(err, FAILED));
    } finally {
      setBusyUrls((prev) => {
        const next = new Set(prev);
        next.delete(url);
        return next;
      });
    }
  }

  async function findMoreListings() {
    setFinding(true);
    try {
      const { added, full: productFull } = await findMore({ groupId });
      trackFindMoreListingsClicked({ newCount: added.length, failed: false });
      setNewUrls((prev) => new Set([...prev, ...added]));
      if (added.length > 0) {
        toast.success(`Found ${added.length} new listing${added.length === 1 ? "" : "s"}`, {
          description: productFull ? "This product is now full, so some weren't added." : undefined,
        });
      } else if (productFull) {
        toast.info("This product is full", { description: "Nothing was added, and the search hasn't counted." });
      } else {
        toast.info("No new listings found", { description: "Everything the search found is already here." });
      }
    } catch (err) {
      trackFindMoreListingsClicked({ newCount: 0, failed: true });
      toast.error(errorText(err, FAILED));
    } finally {
      setFinding(false);
    }
  }

  async function pauseAll(paused: boolean) {
    try {
      const changed = await setPaused({ id: groupId, paused });
      // The same event per monitor as the dashboard's pause button.
      for (let i = 0; i < changed; i++) (paused ? trackMonitorPaused : trackMonitorResumed)();
      toast.success(paused ? "Paused every listing" : "Resumed every listing");
    } catch (err) {
      toast.error(errorText(err, FAILED));
    }
  }

  const row = (listing: Listing) => (
    <ListingRow
      key={listing.url}
      listing={listing}
      isNew={newUrls.has(listing.url)}
      busy={busyUrls.has(listing.url)}
      canWatch={!full}
      onWatch={() =>
        act(
          listing.url,
          async () => {
            const got = await watchListing({ id: groupId, url: listing.url });
            trackListingReviewed(true, { site: listing.site, label: listing.label });
            return planNotes(
              product.notificationChannels ?? got.notificationChannels ?? [],
              got.notificationChannels ?? [],
              product.checkInterval,
              got.checkInterval
            );
          },
          `Watching ${listing.site}`
        )
      }
      onUnwatch={() => setUnwatching(listing)}
      onDismiss={() =>
        act(
          listing.url,
          async () => {
            await setListingDismissed({ id: groupId, url: listing.url, dismissed: true });
            trackListingReviewed(false, { site: listing.site, label: listing.label });
          },
          `Dismissed ${listing.site}`
        )
      }
      onRestore={() =>
        act(
          listing.url,
          async () => {
            await setListingDismissed({ id: groupId, url: listing.url, dismissed: false });
          },
          `Restored ${listing.site}`
        )
      }
    />
  );

  return (
    <div className="space-y-6">
      <UpgradeBanner tier={tier} tierResolved={tierResolved} atLimit={full} />

      <BackLink href="/dashboard">Back to dashboard</BackLink>
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <h1 className="page-title line-clamp-3">{product.name}</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            {region} · watching {watched.length} listing{watched.length === 1 ? "" : "s"}
          </p>
        </div>
        <div className="shrink-0">
          <DropdownMenu>
            <DropdownMenuTrigger aria-label="Product actions" className="inline-flex h-9 w-9 max-sm:h-11 max-sm:w-11 items-center justify-center rounded-lg border border-border hover:bg-muted transition-colors">
              <MoreVertical className="h-4 w-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {watched.some((l) => l.monitor && !isPausedOrPausing(l.monitor, now)) && (
                <DropdownMenuItem onClick={() => void pauseAll(true)}>
                  <Pause className="mr-2 h-4 w-4" /> Pause all
                </DropdownMenuItem>
              )}
              {watched.some((l) => l.monitor && isPausedOrPausing(l.monitor, now)) && (
                <DropdownMenuItem onClick={() => void pauseAll(false)}>
                  <Play className="mr-2 h-4 w-4" /> Resume all
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-destructive" onClick={() => setDeleteOpen(true)}>
                <Trash2 className="mr-2 h-4 w-4" /> Delete product
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {watched.length > 0 && <MonitorChannelNudge groupId={product._id} />}

      {watchedRows.length > 0 && (
        <section className="space-y-2">
          <h2 className="section-title">Watching</h2>
          <ul className="space-y-2">{watchedRows.map(row)}</ul>
        </section>
      )}

      {otherRows.length > 0 && (
        <section className="space-y-2">
          <h2 className="section-title">More shops we found</h2>
          {full && hasSuggestions && (
            <p className="text-sm text-muted-foreground">
              You&apos;re using all {maxMonitors} of your monitors. Paused ones still count, so delete one to free a
              slot, or{" "}
              <Link href="/dashboard/settings?tab=billing" className="underline hover:text-foreground">upgrade</Link>.
            </p>
          )}
          <ul className="space-y-2">{otherRows.map(row)}</ul>
        </section>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button size="sm" variant="outline" className="gap-2" onClick={() => void findMoreListings()} disabled={finding}>
          {finding ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
          {finding ? "Searching…" : "Find more listings"}
        </Button>
        {dismissedCount > 0 && (
          <button
            type="button"
            onClick={() => setShowDismissed(!showDismissed)}
            className="text-xs text-muted-foreground underline hover:text-foreground max-sm:-m-3 max-sm:p-3"
          >
            {showDismissed ? "Hide dismissed" : `Show dismissed (${dismissedCount})`}
          </button>
        )}
      </div>

      <ProductCriteriaForm
        key={product._id}
        group={product}
        listingCurrency={product.listings.find((l) => l.currency)?.currency ?? ""}
        watchingCount={watched.length}
      />

      <DeleteDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="Delete product"
        detail={`This deletes its ${watched.length} monitor${watched.length === 1 ? "" : "s"} and their history, and cannot be undone.`}
        monitorName={product.name}
        onConfirm={async () => {
          try {
            await removeProduct({ id: groupId });
            toast.success("Product deleted");
            router.push("/dashboard");
          } catch (err) {
            toast.error(errorText(err, FAILED));
            throw err;
          }
        }}
      />

      <DeleteDialog
        open={unwatching !== null}
        onOpenChange={(open) => {
          if (!open) setUnwatching(null);
        }}
        title="Stop watching"
        detail="This deletes its monitor and check history, and cannot be undone. The listing stays here as a suggestion."
        monitorName={unwatching?.title ?? ""}
        onConfirm={async () => {
          if (!unwatching) return;
          const { url, site } = unwatching;
          try {
            await unwatchListing({ id: groupId, url });
          } catch (err) {
            toast.error(errorText(err, FAILED));
            throw err;
          }
          toast.success(`Stopped watching ${site}`);
        }}
      />
    </div>
  );
}

function ListingRow({
  listing,
  isNew,
  busy,
  canWatch,
  onWatch,
  onUnwatch,
  onDismiss,
  onRestore,
}: {
  listing: Listing;
  isNew: boolean;
  busy: boolean;
  canWatch: boolean;
  onWatch: () => void;
  onUnwatch: () => void;
  onDismiss: () => void;
  onRestore: () => void;
}) {
  const monitor = listing.monitor;
  const seen = monitor?.lastSeen;
  // The monitor's latest read, else what the search found.
  const price =
    seen?.price !== undefined && seen.currency
      ? formatMinorUnits(seen.price, seen.currency)
      : listing.price !== undefined && listing.currency
        ? formatMinorUnits(listing.price, listing.currency)
        : null;
  const inStock = seen?.inStock ?? listing.inStock;
  const href = toSafeUrl(listing.url);

  return (
    <li className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1 space-y-1">
        <p className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
          {listing.site}
          {href && (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1 underline hover:text-foreground sm:hidden max-sm:-m-3 max-sm:p-3"
              aria-label={`View ${listing.title} at ${listing.site}, opens in a new tab`}
            >
              View <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </p>
        {listing.monitorId ? (
          <Link href={`/dashboard/monitors/${listing.monitorId}`} className="block text-sm font-medium leading-snug hover:underline">
            {listing.title}
          </Link>
        ) : (
          <p className="text-sm font-medium leading-snug">{listing.title}</p>
        )}
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {isNew && <Badge>New</Badge>}
          {price && <span className="font-semibold">{price}</span>}
          {inStock !== undefined && (
            <Badge variant={inStock ? "secondary" : "destructive"}>{inStock ? "In stock" : "Out of stock"}</Badge>
          )}
          {monitor ? (
            <>
              <StatusBadge status={monitor.status} />
              <span className="text-muted-foreground">checked {timeAgo(monitor.lastCheckedAt)}</span>
            </>
          ) : (
            listing.state === "dismissed" && <Badge variant="outline">Dismissed</Badge>
          )}
        </div>
        {monitor?.status === "error" && (
          <p className="text-xs text-destructive">
            {monitor.lastError ?? "We couldn't read this page."}{" "}
            <Link href={`/dashboard/monitors/${listing.monitorId}`} className="underline">See what to do</Link>
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {href && (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="hidden items-center gap-1 px-2 text-xs text-muted-foreground underline hover:text-foreground sm:flex"
            aria-label={`View ${listing.title} at ${listing.site}, opens in a new tab`}
          >
            View <ExternalLink className="h-3.5 w-3.5" />
          </a>
        )}
        {busy ? (
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        ) : listing.state === "watching" ? (
          <Button size="sm" variant="outline" onClick={onUnwatch}>Stop watching</Button>
        ) : listing.state === "suggested" ? (
          <>
            <Button size="sm" onClick={onWatch} disabled={!canWatch}>Start watching</Button>
            <Button size="sm" variant="ghost" onClick={onDismiss}>Dismiss</Button>
          </>
        ) : (
          <Button size="sm" variant="ghost" onClick={onRestore}>Restore</Button>
        )}
      </div>
    </li>
  );
}
