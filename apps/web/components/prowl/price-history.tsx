"use client";

import { useState, type PointerEvent } from "react";
import { useQuery } from "convex/react";
import { formatMinorUnits } from "@prowl/shared";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { priceSteps } from "@/lib/price-chart";

const SIZE = { width: 600, height: 120 };

const day = (at: number) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/**
 * The price of the one product a monitor watches, since it started reading it.
 * With its alerts off the product is no longer read, so the line stops at the
 * last change and nothing calls that price today's.
 */
export function PriceHistory({
  monitorId,
  priceBelow,
  now,
  reading,
}: {
  monitorId: Id<"monitors">;
  now: number;
  reading: boolean;
  priceBelow?: { amount: number; currency: string };
}) {
  const history = useQuery(api.monitors.priceHistory, { monitorId });
  if (!history || history.changes.length === 0) return null;
  const target = priceBelow?.currency === history.currency ? priceBelow.amount : undefined;
  return <PriceChart changes={history.changes} currency={history.currency} target={target} now={reading ? now : undefined} />;
}

export function PriceChart({
  changes,
  currency,
  target,
  now,
}: {
  /** Oldest first, in minor units. */
  changes: { price: number; readAt: number }[];
  currency: string;
  target?: number;
  /** Absent when the price is no longer read. */
  now?: number;
}) {
  const [hoverX, setHoverX] = useState<number | null>(null);
  const last = changes[changes.length - 1]!;
  const end = now ?? last.readAt;
  const { points, targetY } = priceSteps(changes, target, end, SIZE);
  const money = (minor: number) => formatMinorUnits(minor, currency) ?? String(minor);
  const prices = changes.map((c) => c.price);
  const atTarget = target !== undefined && last.price <= target;

  // The last corner at or before the pointer is the price that held there.
  const hovered = hoverX === null ? null : (points.findLast((p) => p.x <= hoverX) ?? points[0]!);
  const hoveredAt = hoverX === null ? 0 : changes[0]!.readAt + (hoverX / SIZE.width) * (end - changes[0]!.readAt);
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    setHoverX(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * SIZE.width);
  };

  return (
    <section aria-label="Price history" className="rounded-xl border border-border bg-card px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-sm font-medium">Price history</h2>
        <p className="text-xs text-muted-foreground tabular-nums">
          {hovered ? (
            <>
              <span className="font-semibold text-foreground">{money(hovered.price)}</span> on {day(hoveredAt)}
            </>
          ) : (
            <>
              {now === undefined ? "Last price" : "Now"} <span className="font-semibold text-foreground">{money(last.price)}</span> · lowest {money(Math.min(...prices))} ·
              highest {money(Math.max(...prices))}
            </>
          )}
        </p>
      </div>

      <div
        className="relative mt-3 h-28 touch-pan-y"
        aria-hidden="true"
        onPointerMove={onMove}
        onPointerLeave={() => setHoverX(null)}
      >
        <svg viewBox={`0 0 ${SIZE.width} ${SIZE.height}`} preserveAspectRatio="none" className="h-full w-full overflow-visible">
          {targetY !== null && (
            <line
              x1={0} x2={SIZE.width} y1={targetY} y2={targetY}
              className="stroke-muted-foreground" strokeWidth={1} strokeDasharray="4 4" vectorEffect="non-scaling-stroke"
            />
          )}
          {hoverX !== null && (
            <line x1={hoverX} x2={hoverX} y1={0} y2={SIZE.height} className="stroke-border" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          )}
          <polyline
            points={points.map((p) => `${p.x},${p.y}`).join(" ")}
            className="fill-none stroke-primary" strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke"
          />
        </svg>
        <span
          className={`absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-card ${atTarget ? "bg-success" : "bg-primary"}`}
          style={{
            left: `${((hoverX ?? SIZE.width) / SIZE.width) * 100}%`,
            top: `${((hovered ?? points[points.length - 1]!).y / SIZE.height) * 100}%`,
          }}
        />
      </div>
      <div className="mt-1.5 flex justify-between text-xs text-muted-foreground" aria-hidden="true">
        <span>{day(changes[0]!.readAt)}</span>
        {target !== undefined && (
          <span className="flex items-center gap-1.5 tabular-nums">
            <span className="w-4 border-t border-dashed border-muted-foreground" />
            Your price {money(target)}
          </span>
        )}
        <span>{now === undefined ? day(end) : "Now"}</span>
      </div>
      <ul className="sr-only">
        {changes.map((c) => (
          <li key={c.readAt}>{day(c.readAt)}: {money(c.price)}</li>
        ))}
      </ul>
    </section>
  );
}
