import type { CSSProperties, ReactNode } from "react";
import { type Shape, useShape } from "../motion";

const PLACE: Record<Shape, CSSProperties> = {
  wide: { left: 860, right: 80, top: 0, bottom: 0, alignItems: "center" },
  square: { left: 0, right: 0, top: 326, bottom: 0, alignItems: "flex-start" },
  tall: { left: 0, right: 0, top: 650, bottom: 0, alignItems: "flex-start" },
};

/** Where the mock UI sits: right of the caption in 16:9, under it in the other shapes. */
export function MockArea({ children }: { children: ReactNode }) {
  const place = PLACE[useShape()];
  return <div style={{ position: "absolute", display: "flex", justifyContent: "center", ...place }}>{children}</div>;
}
