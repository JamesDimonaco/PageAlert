import type { CSSProperties } from "react";
import { C, FONT } from "../theme";
import { RadarMark } from "./RadarMark";

/** The logo and the address. Everything scales with the logo. */
export function SignOff({ size, sweep, address = "pagealert.io", note, style }: { size: number; sweep?: number; address?: string; note?: string; style?: CSSProperties }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: size * 0.26, whiteSpace: "nowrap", fontFamily: FONT, color: C.foreground, ...style }}>
      <RadarMark size={size} sweep={sweep} />
      <div>
        <div style={{ fontSize: size * 0.58, fontWeight: 700, letterSpacing: "-0.03em", lineHeight: 1.1 }}>{address}</div>
        {note && <div style={{ marginTop: size * 0.06, fontSize: size * 0.34, lineHeight: 1.21, color: C.mutedForeground }}>{note}</div>}
      </div>
    </div>
  );
}
