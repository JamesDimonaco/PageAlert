import { AbsoluteFill } from "remotion";
import { ease, tween, useTime, useVertical } from "../motion";
import { C, FONT } from "../theme";

export interface Caption {
  from: number;
  to: number;
  lines: string[];
  /** One short supporting sentence under the headline. */
  note?: string;
}

/** The headline text. The video has to make sense muted, so this carries the story. */
export function Captions({ items, position = "center" }: { items: Caption[]; position?: "center" | "top" }) {
  const t = useTime();
  const vertical = useVertical();
  const size = vertical ? 112 : 108;
  return (
    <AbsoluteFill style={{ fontFamily: FONT, color: C.foreground }}>
      {items.map((item) => {
        if (t < item.from - 0.1 || t > item.to + 0.1) return null;
        return (
          <div
            key={item.lines.join(" ")}
            style={{
              position: "absolute",
              left: vertical ? 80 : 120,
              width: vertical ? 920 : position === "top" ? 1680 : 800,
              ...(vertical
                ? { top: 200, height: 390, justifyContent: "flex-end" }
                : position === "top"
                  ? { top: 44 }
                  : { top: 0, height: 1080, justifyContent: "center" }),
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
                  marginTop: position === "top" && !vertical ? 20 : 34,
                  maxWidth: vertical ? 860 : 720,
                  fontSize: vertical ? 42 : 36,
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
