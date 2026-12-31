import { HUT, monthName, NIGHTS, OPENED, shortMonth } from "../hut";
import { alpha, C } from "../theme";

/** Monday is 0. */
const weekday = (night: Date) => (night.getUTCDay() + 6) % 7;
const MONTHS = [0, 1, 2].map((month) => NIGHTS.map((night, index) => ({ night, index })).filter(({ night }) => night.getUTCMonth() === month));
const ALL = [NIGHTS.map((night, index) => ({ night, index }))];

interface NightCalendarProps {
  width: number;
  row: number;
  gap: number;
  fontSize: number;
  /** One block a month side by side, or one long run of weeks. */
  layout: "months" | "weeks";
  /** 0 to 1: how far the trip has opened. */
  opened?: number;
  /** 0 to 1: a check passing over the nights. Outside that, nothing shows. */
  check?: number;
}

/** The days a trip for two could start. Every one is full until one opens. */
export function NightCalendar({ width, row, gap, fontSize, layout, opened = 0, check = -1 }: NightCalendarProps) {
  const blocks = layout === "months" ? MONTHS : ALL;
  return (
    <div style={{ width, display: "flex", gap: gap * 6 }}>
      {blocks.map((nights) => (
        <div key={nights[0]!.index} style={{ flex: 1 }}>
          {layout === "months" && <div style={{ marginBottom: gap * 2, fontSize: fontSize * 1.25, fontWeight: 600 }}>{monthName(nights[0]!.night)}</div>}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gridAutoRows: row, gap }}>
            {nights.map(({ night, index }, i) => {
              const near = Math.max(0, 1 - Math.abs(check * (HUT.nights + 30) - 15 - index) / 12);
              const open = index === OPENED ? opened : 0;
              const name = layout === "weeks" && night.getUTCDate() === 1 ? `1 ${shortMonth(night)}` : night.getUTCDate();
              return (
                <div
                  key={index}
                  style={{
                    gridColumnStart: i === 0 ? weekday(night) + 1 : undefined,
                    display: "grid",
                    placeItems: "center",
                    position: "relative",
                    zIndex: open > 0 ? 1 : undefined,
                    borderRadius: row * 0.18,
                    fontSize,
                    fontWeight: open > 0.5 ? 700 : 500,
                    fontVariantNumeric: "tabular-nums",
                    color: open > 0.5 ? C.primaryForeground : `color-mix(in oklab, ${C.mutedForeground} 55%, ${C.background})`,
                    background: open > 0 ? `color-mix(in oklab, ${C.success} ${open * 100}%, ${C.muted})` : `color-mix(in oklab, ${C.primary} ${near * 45}%, ${C.muted})`,
                    boxShadow: `inset 0 0 0 1.5px ${C.border}${open > 0 ? `, 0 0 ${open * row}px ${alpha(C.success, 55 * open)}` : ""}`,
                    transform: `scale(${1 + open * 0.16})`,
                  }}
                >
                  {name}
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
