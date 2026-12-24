import { AbsoluteFill } from "remotion";
import type { CSSProperties } from "react";
import { ease, tween, useShape, useTime } from "../motion";
import { C, FONT } from "../theme";

export interface Caption {
  from: number;
  to: number;
  lines: string[];
  /** One short supporting sentence under the headline. */
  note?: string;
}

const LAYOUT: Record<"wide" | "wideTop" | "square" | "tall", { place: CSSProperties; size: number; note: CSSProperties }> = {
  wide: { place: { left: 120, width: 800, top: 0, height: 1080, justifyContent: "center" }, size: 108, note: { marginTop: 34, maxWidth: 720, fontSize: 36 } },
  wideTop: { place: { left: 120, width: 1680, top: 44 }, size: 108, note: { marginTop: 20, maxWidth: 720, fontSize: 36 } },
  square: { place: { left: 72, width: 936, top: 40, height: 262, justifyContent: "flex-end" }, size: 88, note: { marginTop: 14, fontSize: 36 } },
  tall: { place: { left: 80, width: 920, top: 200, height: 390, justifyContent: "flex-end" }, size: 112, note: { marginTop: 34, maxWidth: 860, fontSize: 42 } },
};

/** The headline text. The video has to make sense muted, so this carries the story. */
export function Captions({ items, position = "center" }: { items: Caption[]; position?: "center" | "top" }) {
  const t = useTime();
  const shape = useShape();
  const { place, size, note } = LAYOUT[shape === "wide" && position === "top" ? "wideTop" : shape];
  return (
    <AbsoluteFill style={{ fontFamily: FONT, color: C.foreground }}>
      {items.map((item) => {
        if (t < item.from - 0.1 || t > item.to + 0.1) return null;
        return (
          <div
            key={item.lines.join(" ")}
            style={{
              position: "absolute",
              ...place,
              display: "flex",
              flexDirection: "column",
            }}
          >
            {item.lines.map((line, i) => {
              const y =
                tween(t, item.from + i * 0.07, 0.65, 110, 0) + tween(t, item.to - 0.28 + i * 0.03, 0.25, 0, -110, ease.exit);
              return (
                // The padding keeps descenders inside the mask; the margin takes the space back.
                <div key={line} style={{ overflow: "hidden", paddingBottom: "0.2em", marginBottom: "-0.16em", fontSize: size }}>
                  <div
                    style={{
                      fontWeight: 700,
                      lineHeight: 1.04,
                      letterSpacing: "-0.04em",
                      whiteSpace: "nowrap",
                      transform: `translateY(${y}%)`,
                    }}
                  >
                    {line}
                  </div>
                </div>
              );
            })}
            {item.note && (
              <div
                style={{
                  ...note,
                  lineHeight: 1.35,
                  letterSpacing: "-0.01em",
                  color: C.mutedForeground,
                  opacity: tween(t, item.from + 0.3, 0.5, 0, 1) * tween(t, item.to - 0.28, 0.25, 1, 0, ease.linear),
                }}
              >
                {item.note}
              </div>
            )}
          </div>
        );
      })}
    </AbsoluteFill>
  );
}
