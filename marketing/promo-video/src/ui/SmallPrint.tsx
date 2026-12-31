import type { CSSProperties } from "react";
import { type Shape, useShape } from "../motion";
import { C, FONT } from "../theme";

const PLACE: Record<Shape, CSSProperties> = {
  wide: { left: 120, bottom: 56, fontSize: 24 },
  square: { left: 72, right: 72, bottom: 28, fontSize: 28 },
  tall: { left: 80, right: 80, top: 96, fontSize: 30 },
};

/** Says what the prices are: made up, or real and from when. */
export function SmallPrint({ opacity = 1, children }: { opacity?: number; children: string }) {
  return <div style={{ position: "absolute", ...PLACE[useShape()], fontFamily: FONT, color: C.mutedForeground, opacity }}>{children}</div>;
}

export const EXAMPLE = "Example shops and prices";
