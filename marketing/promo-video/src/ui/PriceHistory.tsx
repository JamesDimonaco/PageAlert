import { C, money } from "../theme";

export interface PriceChange {
  price: number;
  /** Where the line is drawn while it moves to `price`. */
  drawn: number;
  at: number;
}

const SIZE = { width: 600, height: 120 };
const PADDING = 0.15;
const CHART_HEIGHT = 112;
const FOOTER = 22;
const CARD_PADDING = { x: 17, y: 13 };

const day = (at: number) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** The sums in apps/web/lib/price-chart.ts. */
function scale(changes: PriceChange[], target: number, now: number) {
  const start = changes[0]?.at ?? now;
  const values = [...changes.map((c) => c.drawn), target];
  const low = Math.min(...values);
  const range = Math.max(...values) - low;
  return {
    x: (at: number) => ((at - start) / (now - start)) * SIZE.width,
    y: (price: number) => SIZE.height - ((price - low + range * PADDING) / (range * (1 + 2 * PADDING))) * SIZE.height,
  };
}

/** The end dot's distance from the card's right and bottom edges. */
export function dotInset(changes: PriceChange[], target: number, now: number) {
  const { y } = scale(changes, target, now);
  const drawn = changes.at(-1)?.drawn ?? target;
  return { right: CARD_PADDING.x, bottom: CARD_PADDING.y + FOOTER + (1 - y(drawn) / SIZE.height) * CHART_HEIGHT };
}

/** The chart on the app's monitor page, from price-history.tsx. */
export function PriceHistory({ changes, target, now, dot }: { changes: PriceChange[]; target: number; now: number; dot: boolean }) {
  const { x, y } = scale(changes, target, now);
  const prices = changes.map((c) => c.price);
  const latest = changes.at(-1);
  if (!latest) return null;
  const points = changes.flatMap((change, i) => {
    const until = changes[i + 1]?.at ?? now;
    return [`${x(change.at)},${y(change.drawn)}`, `${x(until)},${y(change.drawn)}`];
  });
  return (
    <div style={{ borderRadius: 16.8, border: `1px solid ${C.border}`, background: C.card, padding: "12px 16px" }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", gap: "4px 16px" }}>
        <span style={{ fontWeight: 500 }}>Price history</span>
        <span style={{ fontSize: 12, lineHeight: "16px", color: C.mutedForeground, fontVariantNumeric: "tabular-nums" }}>
          Now <span style={{ fontWeight: 600, color: C.foreground }}>{money(latest.price)}</span> · lowest {money(Math.min(...prices))} · highest {money(Math.max(...prices))}
        </span>
      </div>
      <div style={{ position: "relative", marginTop: 12, height: CHART_HEIGHT }}>
        <svg viewBox={`0 0 ${SIZE.width} ${SIZE.height}`} preserveAspectRatio="none" style={{ width: "100%", height: "100%", overflow: "visible", display: "block" }}>
          <line x1={0} x2={SIZE.width} y1={y(target)} y2={y(target)} stroke={C.mutedForeground} strokeWidth={1} strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
          <polyline points={points.join(" ")} fill="none" stroke={C.primary} strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </svg>
        <span
          style={{
            position: "absolute",
            visibility: dot ? "visible" : "hidden",
            left: "100%",
            top: `${(y(latest.drawn) / SIZE.height) * 100}%`,
            width: 10,
            height: 10,
            margin: -5,
            borderRadius: 99,
            boxShadow: `0 0 0 2px ${C.card}`,
            background: latest.price <= target ? C.success : C.primary,
          }}
        />
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 6, fontSize: 12, lineHeight: "16px", color: C.mutedForeground, fontVariantNumeric: "tabular-nums" }}>
        <span>{day(changes[0]?.at ?? now)}</span>
        <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{ width: 16, borderTop: `1px dashed ${C.mutedForeground}` }} />
          Your price {money(target)}
        </span>
        <span>Now</span>
      </div>
    </div>
  );
}
