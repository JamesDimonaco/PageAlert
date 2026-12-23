import type { ReactNode } from "react";
import { AbsoluteFill, interpolate } from "remotion";
import { ease, frames, tween, type Shape, useShape, useTime } from "./motion";
import { DEEPEST, nzd, REAL_DIP } from "./realDip";
import { C, FONT } from "./theme";
import { Captions } from "./ui/Captions";
import { DipSpan, RealAlert, RealChart } from "./ui/RealDip";
import { SignOff } from "./ui/SignOff";
import { SmallPrint } from "./ui/SmallPrint";

const FIRST = 4.6;
const SECOND = 7.3;
const RISE = 12;
const SPAN = 13.9;
const END = 16;
export const REAL_DIP_FRAMES = frames(19.2);

/** When the video reaches each moment. It slows down where something happens. */
const REPLAY = [
  { t: 0, at: REAL_DIP.start.at + 6 * 60 * 60 * 1000 },
  { t: FIRST, at: REAL_DIP.first.at },
  { t: SECOND, at: REAL_DIP.second.at },
  { t: SECOND + 2.2, at: REAL_DIP.second.at + 5 * 60 * 60 * 1000 },
  { t: RISE, at: REAL_DIP.back.at },
  { t: SPAN - 0.4, at: REAL_DIP.end },
];

const replayedTo = (t: number) =>
  interpolate(
    t,
    REPLAY.map((mark) => mark.t),
    REPLAY.map((mark) => mark.at),
    { extrapolateRight: "clamp" },
  );

interface Box {
  left: number;
  top: number;
  width: number;
  zoom: number;
}

const LAYOUT: Record<Shape, { chart: Box; alert: Box; end: Box; signOff: { left: number; top: number; size: number } }> = {
  wide: {
    chart: { left: 120, top: 286, width: 1680, zoom: 3.1 },
    alert: { left: 196, top: 512, width: 760, zoom: 1.95 },
    end: { left: 980, top: 400, width: 820, zoom: 2.1 },
    signOff: { left: 120, top: 730, size: 100 },
  },
  square: {
    chart: { left: 72, top: 330, width: 936, zoom: 2.04 },
    alert: { left: 72, top: 744, width: 936, zoom: 2 },
    end: { left: 72, top: 390, width: 936, zoom: 2.1 },
    signOff: { left: 72, top: 790, size: 116 },
  },
  tall: {
    chart: { left: 60, top: 650, width: 960, zoom: 2.65 },
    alert: { left: 60, top: 1196, width: 960, zoom: 2.35 },
    end: { left: 60, top: 690, width: 960, zoom: 2.35 },
    signOff: { left: 80, top: 1080, size: 130 },
  },
};

const place = ({ left, top, width, zoom }: Box) => ({ position: "absolute", left: left / zoom, top: top / zoom, width: width / zoom, zoom }) as const;

/** The price drop James's own monitor caught, replayed on the app's chart. */
export function RealDipVideo() {
  const t = useTime();
  const shape = useShape();
  const { chart, alert, end, signOff } = LAYOUT[shape];
  const split = (first: string, second: string) => (shape === "wide" ? [`${first} ${second}`] : [first, second]);
  const leave = tween(t, END - 0.4, 0.4, 0, 1, ease.exit);
  const alertsLeave = tween(t, RISE - 0.35, 0.35, 0, 1, ease.exit);
  const second = tween(t, SECOND + 0.25, 0.6, 0, 1);
  const last = tween(t, END - 0.05, 0.7, 0, 1);
  // The square has no spare room under the chart, so the chart waits lower down until the alerts need the space.
  const low = shape === "square" ? 110 * (1 - tween(t, FIRST - 0.5, 0.6, 0, 1, ease.move) + tween(t, RISE, 0.6, 0, 1, ease.move)) : 0;

  return (
    <AbsoluteFill style={{ background: C.background, fontFamily: FONT, color: C.foreground }}>
      <Captions
        position={t < END - 0.2 ? "top" : "center"}
        items={[
          { from: -1, to: 2.2, lines: split("I'm building", "a campervan."), note: "So I watched the price of one charger." },
          { from: 2.3, to: FIRST - 0.05, lines: split("It was", `${nzd(REAL_DIP.start.price)}.`), note: "When I started, on 21 November 2026." },
          { from: FIRST + 0.05, to: SECOND - 0.05, lines: ["Price drop."], note: "26 November 2026" },
          { from: SECOND + 0.05, to: 9.6, lines: split("Then", "another."), note: "The same day" },
          { from: 9.7, to: RISE - 0.05, lines: split("Down", `${DEEPEST}.`), note: "That was the lowest it went." },
          { from: RISE + 0.05, to: SPAN - 0.05, lines: split("Back at", `${nzd(REAL_DIP.back.price)}.`), note: "30 November 2026" },
          { from: SPAN + 0.05, to: END - 0.25, lines: split("The dip lasted", "four days."), note: "PageAlert told me about both drops." },
          { from: END - 0.2, to: 99, lines: ["Stop refreshing.", "Get the alert."] },
        ]}
      />

      <div style={{ ...place(chart), fontSize: 14, lineHeight: "20px", opacity: 1 - leave, transform: `translateY(${(low - leave * 60) / chart.zoom}px)` }}>
        <RealChart readTo={replayedTo(t)}>
          <DipSpan drawn={tween(t, SPAN, 0.7, 0, 1)} size={shape === "square" ? 15 : 13} />
        </RealChart>
      </div>

      {t < RISE && (
        <div style={{ ...place(alert), opacity: 1 - alertsLeave, transform: `translateY(${alertsLeave * 20}px)` }}>
          <Drop shown={tween(t, FIRST + 0.25, 0.6, 0, 1)} behind={second}>
            <RealAlert change={REAL_DIP.first} was={REAL_DIP.start} />
          </Drop>
          <Drop shown={second}>
            <RealAlert change={REAL_DIP.second} was={REAL_DIP.first} />
          </Drop>
        </div>
      )}

      <div style={{ ...place(end), opacity: last, transform: `translateY(${(1 - last) * 30}px)` }}>
        <RealAlert change={REAL_DIP.second} was={REAL_DIP.first} />
      </div>
      <SignOff
        size={signOff.size}
        sweep={tween(t, END + 0.5, 1.6, -360, 0, ease.move)}
        note="Free for 3 monitors. No credit card."
        style={{ position: "absolute", left: signOff.left, top: signOff.top, opacity: tween(t, END + 0.5, 0.6, 0, 1) }}
      />
      <SmallPrint>{shape === "wide" ? `${REAL_DIP.product} on ${REAL_DIP.shop}, ${REAL_DIP.dates}` : `Real prices. ${REAL_DIP.shop}, ${REAL_DIP.dates}`}</SmallPrint>
    </AbsoluteFill>
  );
}

/** An alert landing. When a newer one lands on it, it moves `behind`. */
function Drop({ shown, behind = 0, children }: { shown: number; behind?: number; children: ReactNode }) {
  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        opacity: Math.min(1, shown * 3),
        filter: `brightness(${1 - behind * 0.4})`,
        transform: `translateY(${(1 - shown) * 40 - behind * 9}px) scale(${1 - behind * 0.05})`,
        transformOrigin: "50% 0",
      }}
    >
      {children}
    </div>
  );
}
