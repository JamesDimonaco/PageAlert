import type { CSSProperties, ReactNode } from "react";
import { AbsoluteFill } from "remotion";
import { C, FONT } from "../theme";

/** A picture's background, in the video's colours. */
export function Slide({ children }: { children: ReactNode }) {
  return <AbsoluteFill style={{ background: C.background, fontFamily: FONT, color: C.foreground }}>{children}</AbsoluteFill>;
}

interface HeadlineProps {
  lines: string[];
  size: number;
  note?: string;
  noteSize?: number;
  style: CSSProperties;
}

export function Headline({ lines, size, note, noteSize = 26, style }: HeadlineProps) {
  return (
    <div style={{ position: "absolute", ...style }}>
      <div style={{ fontSize: size, fontWeight: 700, lineHeight: 1.08, letterSpacing: "-0.04em", whiteSpace: "nowrap" }}>
        {lines.map((line) => (
          <div key={line}>{line}</div>
        ))}
      </div>
      {note && <div style={{ marginTop: noteSize * 0.8, fontSize: noteSize, lineHeight: 1.4, letterSpacing: "-0.01em", whiteSpace: "pre-line", color: C.mutedForeground }}>{note}</div>}
    </div>
  );
}

/** Places an app part at its own pixel size, enlarged by `zoom`. `left`, `top` and `width` are in the picture's pixels. */
export function At({ left, top, width, zoom, children }: { left: number; top: number; width: number; zoom: number; children: ReactNode }) {
  return <div style={{ position: "absolute", left: left / zoom, top: top / zoom, width: width / zoom, zoom, fontSize: 14, lineHeight: "20px" }}>{children}</div>;
}

export const Print = ({ style, children }: { style: CSSProperties; children: string }) => (
  <div style={{ position: "absolute", fontSize: 20, color: C.mutedForeground, ...style }}>{children}</div>
);
