import type { ReactNode } from "react";
import { useVertical } from "../motion";

/** Where the mock UI sits: right of the caption in 16:9, under it in 9:16. */
export function MockArea({ children }: { children: ReactNode }) {
  const vertical = useVertical();
  return (
    <div
      style={{
        position: "absolute",
        display: "flex",
        justifyContent: "center",
        ...(vertical
          ? { left: 0, right: 0, top: 650, bottom: 0, alignItems: "flex-start" }
          : { left: 860, right: 80, top: 0, bottom: 0, alignItems: "center" }),
      }}
    >
      {children}
    </div>
  );
}
