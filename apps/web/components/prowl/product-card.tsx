"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight, Bell, BellOff, ChevronDown, FolderInput, MoreVertical, Package, Pause, Play, Tag, Trash2, Zap } from "lucide-react";
import { useRouter } from "next/navigation";
import { formatMinorUnits } from "@prowl/shared";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { StatusBadge } from "./status-badge";
import type { Doc } from "@/convex/_generated/dataModel";
import type { ProductSummary } from "@/convex/monitorGroups";
import { timeAgo } from "@/lib/time";
import { dropRatio, hasNewMatch, hasRecentPriceDrop } from "@/lib/monitor-list";
import { NewMatchBadge, PriceDropBadge, PriceDropDetail } from "./monitor-card";
import { isPausedOrPausing } from "@/convex/shared";

interface ProductCardProps {
  product: ProductSummary;
  monitors: Doc<"monitors">[];
  onMoveToFolder: () => void;
  onSetPaused: (paused: boolean) => void;
  onSetMuted: (muted: boolean) => void;
  onDelete: () => void;
  now: number;
}

export function ProductCard({ product, monitors, onMoveToFolder, onSetPaused, onSetMuted, onDelete, now }: ProductCardProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  // Counted here rather than in the query: a Convex query's Date.now() does
  // not move, so a pause waiting on a scan that died would stay counted.
  const paused = monitors.filter((m) => isPausedOrPausing(m, now)).length;
  const muted = monitors.filter((m) => m.muted === true).length;
  const detailHref = `/dashboard/products/${product._id}`;
  const { cheapest } = product;
  const cheapestPrice = cheapest && formatMinorUnits(cheapest.price, cheapest.currency);
  const recentDrop = (m: Doc<"monitors">) => (hasRecentPriceDrop(m, now) ? m.lastPriceDrop : undefined);
  const biggestDrop = monitors
    .flatMap((m) => recentDrop(m) ?? [])
    .sort((a, b) => dropRatio(b) - dropRatio(a))[0];

  return (
    <Card className="group relative border-l-2 border-l-transparent transition-colors hover:bg-muted/40 hover:border-l-primary/50 focus-within:border-l-primary/50">
      <CardContent>
        <div className="flex flex-wrap items-center gap-3 mb-2.5">
          <Package className="h-4 w-4 text-muted-foreground" />
          <h2 className="min-w-0 text-base font-semibold line-clamp-2">
            <Link href={detailHref} className="outline-none after:absolute after:inset-0 focus-visible:after:rounded-xl focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring">
              {product.name}
            </Link>
          </h2>
          {monitors.some((m) => hasNewMatch(m, now)) && <NewMatchBadge />}
          {biggestDrop && <PriceDropBadge drop={biggestDrop} />}
          {product.inStock !== null && (
            <Badge
              variant="outline"
              className={product.inStock
                ? "bg-emerald-500/10 text-success border-emerald-500/20"
                : "bg-muted text-muted-foreground"}
            >
              {product.inStock ? "In stock" : "Out of stock"}
            </Badge>
          )}
          {paused > 0 && (
            <Badge variant="outline" className="bg-amber-500/10 text-warning border-amber-500/20">
              {paused} paused
            </Badge>
          )}
          {muted > 0 && (
            <Badge variant="outline" className="gap-1 bg-amber-500/10 text-warning border-amber-500/20">
              <BellOff className="h-3 w-3" />
              {muted} muted
            </Badge>
          )}
          {product.errored > 0 && (
            <Badge variant="outline" className="bg-red-500/10 text-destructive border-red-500/20">
              {product.errored} with errors
            </Badge>
          )}
          <div className="relative z-10 ml-auto">
            <DropdownMenu>
              <DropdownMenuTrigger aria-label="Product actions" className="inline-flex h-9 w-9 max-sm:h-11 max-sm:w-11 shrink-0 items-center justify-center rounded-lg border border-border transition-colors hover:bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <MoreVertical className="h-4 w-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => router.push(detailHref)}>
                  <ArrowRight className="mr-2 h-4 w-4" /> Inspect
                </DropdownMenuItem>
                {/* Mixed products offer both, as the product page does. */}
                {paused < monitors.length && (
                  <DropdownMenuItem onClick={() => onSetPaused(true)}>
                    <Pause className="mr-2 h-4 w-4" /> Pause all
                  </DropdownMenuItem>
                )}
                {paused > 0 && (
                  <DropdownMenuItem onClick={() => onSetPaused(false)}>
                    <Play className="mr-2 h-4 w-4" /> Resume all
                  </DropdownMenuItem>
                )}
                {muted < monitors.length && (
                  <DropdownMenuItem onClick={() => onSetMuted(true)}>
                    <BellOff className="mr-2 h-4 w-4" /> Mute all
                  </DropdownMenuItem>
                )}
                {muted > 0 && (
                  <DropdownMenuItem onClick={() => onSetMuted(false)}>
                    <Bell className="mr-2 h-4 w-4" /> Unmute all
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={onMoveToFolder}>
                  <FolderInput className="mr-2 h-4 w-4" /> Move to folder
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem className="text-destructive" onClick={onDelete}>
                  <Trash2 className="mr-2 h-4 w-4" /> Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-muted-foreground">
          <span>Watching {product.watching} listing{product.watching !== 1 && "s"}</span>
          {cheapest && cheapestPrice && (
            <span className="flex items-center gap-1.5">
              <Tag className="h-3.5 w-3.5" />
              <span className="font-semibold text-foreground">{cheapestPrice}</span> at {cheapest.site}
            </span>
          )}
          <span className="flex items-center gap-1.5">
            <Zap className="h-3.5 w-3.5" />
            {timeAgo(product.lastCheckedAt)}
          </span>
          {monitors.length > 0 && (
            <button
              type="button"
              aria-expanded={open}
              className="relative z-10 ml-auto flex h-8 max-sm:h-11 items-center gap-1 rounded-md px-2 hover:bg-muted hover:text-foreground"
              onClick={() => setOpen((o) => !o)}
            >
              {open ? "Hide listings" : "Show listings"}
              <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
            </button>
          )}
        </div>

        {open && (
          <ul className="relative z-10 mt-4 divide-y divide-border/30 border-t border-border/30">
            {monitors.map((m) => {
              const drop = recentDrop(m);
              return (
              <li key={m._id}>
                <Link
                  href={`/dashboard/monitors/${m._id}`}
                  className="flex items-center gap-3 py-2.5 text-sm hover:text-primary"
                >
                  <span className="flex-1 min-w-0 truncate">{new URL(m.url).hostname}</span>
                  {drop ? (
                    <span className="text-xs text-muted-foreground">
                      <PriceDropDetail drop={drop} />
                    </span>
                  ) : m.lastSeen?.price !== undefined && m.lastSeen.currency && (
                    <span className="text-xs text-muted-foreground">
                      {formatMinorUnits(m.lastSeen.price, m.lastSeen.currency)}
                    </span>
                  )}
                  <span className="text-xs text-muted-foreground">{timeAgo(m.lastCheckedAt)}</span>
                  <StatusBadge status={m.status} />
                </Link>
              </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
