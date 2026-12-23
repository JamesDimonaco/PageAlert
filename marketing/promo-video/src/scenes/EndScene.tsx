import { AbsoluteFill } from "remotion";
import { GraphicsCard } from "../ui/GraphicsCard";
import { RadarMark } from "../ui/RadarMark";
import { Captions } from "../ui/Captions";
import { ease, tween, useTime, useVertical } from "../motion";
import { C, FONT } from "../theme";

export const END_SECONDS = 4.3;

/** The last frame is also the poster, so everything here must be settled by then. */
export function EndScene() {
  const t = useTime();
  const vertical = useVertical();
  const drop = tween(t, 0.1, 0.9, 1, 0);
  // The fans start slowly and get up to speed: the card is finally in a PC.
  const spin = 12 + 420 * Math.max(0, t - 0.5) ** 2 / (1 + 0.5 * Math.max(0, t - 0.5));
  const late = tween(t, 0.9, 0.6, 0, 1);

  return (
    <AbsoluteFill style={{ fontFamily: FONT, color: C.foreground }}>
      <div
        style={{
          position: "absolute",
          ...(vertical ? { left: 90, top: 700 } : { left: 960, top: 300 }),
          transform: `translateY(${drop * -260}px) rotate(${drop * -7}deg)`,
          opacity: tween(t, 0.1, 0.35, 0, 1),
        }}
      >
        <GraphicsCard width={vertical ? 900 : 860} spin={spin} />
      </div>
      <Captions items={[{ from: 0.15, to: 99, lines: ["Stop refreshing.", "Start building."] }]} />
      <div
        style={{
          position: "absolute",
          left: vertical ? 80 : 120,
          top: vertical ? 1270 : 730,
          display: "flex",
          alignItems: "center",
          gap: 26,
          opacity: late,
          transform: `translateY(${(1 - late) * 24}px)`,
        }}
      >
        <RadarMark size={vertical ? 118 : 100} sweep={tween(t, 0.9, 1.6, -360, 0, ease.move)} />
        <div>
          <div style={{ fontSize: vertical ? 68 : 58, fontWeight: 700, letterSpacing: "-0.03em", lineHeight: 1.1 }}>pagealert.io</div>
          <div style={{ marginTop: 6, fontSize: vertical ? 40 : 34, color: C.mutedForeground }}>Free plan. No credit card.</div>
        </div>
      </div>
    </AbsoluteFill>
  );
}
