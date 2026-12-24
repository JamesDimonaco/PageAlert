import { AbsoluteFill } from "remotion";
import { ease, frames, tween, useTime } from "./motion";
import { RadarMark } from "./ui/RadarMark";

const DROP = 2;
const BACK = 4;
export const THUMBNAIL_FRAMES = frames(4.5);

const LINE = "M34 78H122V166H190";
const LINE_LENGTH = 244;

/** The logo sweeps, then a price drops. Thick lines, because Product Hunt shows this at 60px. */
export function Thumbnail() {
  const t = useTime();
  const chart = tween(t, DROP, 0.35, 0, 1) * tween(t, BACK, 0.35, 1, 0);
  const dot = tween(t, DROP + 0.65, 0.3, 0, 1);
  return (
    // The same gradient as the logo's tile, so the mark fills the square to its corners.
    <AbsoluteFill style={{ background: "linear-gradient(135deg, #3b82f6, #2563eb)" }}>
      <div style={{ position: "absolute", inset: 0, opacity: 1 - chart, transform: `scale(${1 - chart * 0.3})` }}>
        <RadarMark size={240} sweep={tween(t, 0.1, 1.8, 0, 360, ease.move)} />
      </div>
      <svg viewBox="0 0 240 240" fill="none" style={{ position: "absolute", inset: 0, opacity: chart }}>
        <path d={LINE} stroke="#fff" strokeWidth="18" strokeLinecap="round" strokeLinejoin="round" strokeDasharray={LINE_LENGTH} strokeDashoffset={tween(t, DROP, 0.8, LINE_LENGTH * 0.7, 0, ease.move)} />
        <circle cx="190" cy="166" r={26 * dot} fill="#34d399" stroke="#fff" strokeWidth={10 * dot} />
      </svg>
    </AbsoluteFill>
  );
}
