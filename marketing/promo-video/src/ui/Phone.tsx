import type { LucideIcon } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { FONT } from "../theme";
import { RadarMark } from "./RadarMark";

export const PHONE_WIDTH = 350;
/** Where the first alert starts on the lock screen. */
export const ALERT_TOP = 196;

/** A lock screen, on an example day. The alerts are its children. */
export function Phone({ style, children }: { style?: CSSProperties; children: ReactNode }) {
  return (
    <div
      style={{
        position: "absolute",
        width: PHONE_WIDTH,
        height: 740,
        fontFamily: FONT,
        color: "#fff",
        borderRadius: 54,
        background: "#05070b",
        boxShadow: "inset 0 0 0 1.5px #59627a, inset 0 0 0 7px #161a23, 0 30px 80px rgb(0 0 0 / 60%)",
        padding: 9,
        ...style,
      }}
    >
      <div style={{ position: "relative", height: "100%", borderRadius: 45, overflow: "hidden", background: "linear-gradient(180deg, #17223f, #0e1424 55%, #0a0d16)" }}>
        <div style={{ position: "absolute", left: "50%", top: 11, width: 92, height: 26, marginLeft: -46, borderRadius: 20, background: "#000" }} />
        <div style={{ marginTop: 50, textAlign: "center", fontSize: 15, fontWeight: 500, opacity: 0.85 }}>Thursday 14 January</div>
        <div style={{ textAlign: "center", fontSize: 76, fontWeight: 600, lineHeight: 1.05, letterSpacing: "-0.04em", fontVariantNumeric: "tabular-nums" }}>07:45</div>
        <div style={{ position: "absolute", left: 9, right: 9, top: ALERT_TOP - 9, display: "flex", flexDirection: "column", gap: 8 }}>{children}</div>
      </div>
    </div>
  );
}

export function AppIcon({ icon: Icon, color }: { icon: LucideIcon; color: string }) {
  return (
    <div style={{ width: 38, height: 38, borderRadius: 9, background: color, display: "grid", placeItems: "center" }}>
      <Icon size={21} />
    </div>
  );
}

/** One alert, as a phone shows it. */
export function Alert({ icon = <RadarMark size={38} />, title, when = "now", minHeight, children }: { icon?: ReactNode; title: string; when?: string; minHeight?: number; children: ReactNode }) {
  return (
    <div style={{ display: "flex", gap: 10, padding: 12, minHeight, borderRadius: 22, background: "#333b50", fontFamily: FONT, color: "#fff" }}>
      <div style={{ flexShrink: 0 }}>{icon}</div>
      <div style={{ flex: 1, minWidth: 0, fontSize: 14.5, lineHeight: 1.33 }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontWeight: 600 }}>
          {title}
          <span style={{ flexShrink: 0, fontSize: 12.5, fontWeight: 400, opacity: 0.65 }}>{when}</span>
        </div>
        <div style={{ marginTop: 2, color: "#e3e7f0" }}>{children}</div>
      </div>
    </div>
  );
}
