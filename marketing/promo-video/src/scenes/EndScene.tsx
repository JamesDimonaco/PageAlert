import { AbsoluteFill } from "remotion";
import { GraphicsCard } from "../ui/GraphicsCard";
import { Captions } from "../ui/Captions";
import { SignOff } from "../ui/SignOff";
import { ease, tween, useTime, useVertical } from "../motion";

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
    <AbsoluteFill>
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
      <SignOff
        size={vertical ? 118 : 100}
        sweep={tween(t, 0.9, 1.6, -360, 0, ease.move)}
        note="Free plan. No credit card."
        style={{
          position: "absolute",
          left: vertical ? 80 : 120,
          top: vertical ? 1270 : 730,
          opacity: late,
          transform: `translateY(${(1 - late) * 24}px)`,
        }}
      />
    </AbsoluteFill>
  );
}
