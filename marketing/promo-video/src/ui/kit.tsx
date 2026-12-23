import { Check, type LucideIcon } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { alpha, C, FONT } from "../theme";

/*
 * The app's own parts (apps/web/components/ui), at the app's own pixel sizes.
 * Scenes enlarge them with CSS zoom, so proportions stay true to the product.
 */

export function Panel({ width, zoom, style, children }: { width: number; zoom: number; style?: CSSProperties; children: ReactNode }) {
  return (
    <div
      style={{
        width,
        zoom,
        fontFamily: FONT,
        fontSize: 14,
        lineHeight: 1.43,
        color: C.foreground,
        background: C.card,
        borderRadius: 14,
        boxShadow: `0 0 0 1px ${C.border}, 0 24px 60px -12px rgb(0 0 0 / 55%)`,
        padding: 20,
        display: "flex",
        flexDirection: "column",
        gap: 16,
        flexShrink: 0,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function PanelHeader({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 16, fontWeight: 600 }}>
      <div style={{ width: 32, height: 32, borderRadius: 12, background: alpha(C.primary, 10), display: "grid", placeItems: "center" }}>
        <Icon size={16} color={C.primary} />
      </div>
      {title}
      {children}
    </div>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ fontWeight: 500 }}>{label}</div>
      {children}
    </div>
  );
}

export function Input({ focused = false, height = 38, style, children }: { focused?: boolean; height?: number; style?: CSSProperties; children?: ReactNode }) {
  return (
    <div
      style={{
        minHeight: height,
        borderRadius: 12,
        border: `1px solid ${focused ? C.primary : C.input}`,
        boxShadow: focused ? `0 0 0 3px ${alpha(C.primary, 40)}` : "none",
        background: C.inputFill,
        padding: "8px 12px",
        fontSize: 15,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function Caret({ on }: { on: boolean }) {
  return (
    <span
      style={{ display: "inline-block", width: 1.5, height: 17, marginLeft: 1, verticalAlign: -3, background: on ? C.foreground : "transparent" }}
    />
  );
}

type Tone = "success" | "primary" | "info" | "neutral";
const TONES: Record<Tone, string> = { success: C.success, primary: C.primary, info: C.info, neutral: C.mutedForeground };

export function Badge({ tone, icon: Icon, children, style }: { tone: Tone; icon?: LucideIcon; children: ReactNode; style?: CSSProperties }) {
  const color = TONES[tone];
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        height: 21,
        padding: "0 8px",
        borderRadius: 99,
        fontSize: 12,
        fontWeight: 500,
        whiteSpace: "nowrap",
        color: tone === "neutral" ? C.foreground : color,
        background: tone === "neutral" ? "transparent" : alpha(color, 10),
        border: `1px solid ${tone === "neutral" ? C.border : alpha(color, 20)}`,
        ...style,
      }}
    >
      {Icon && <Icon size={12} />}
      {children}
    </span>
  );
}

export function Chip({ icon: Icon, active, children }: { icon: LucideIcon; active: boolean; children: ReactNode }) {
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        height: 32,
        padding: "0 12px",
        borderRadius: 99,
        fontSize: 12.5,
        fontWeight: 500,
        color: active ? C.primary : C.mutedForeground,
        background: active ? alpha(C.primary, 10) : C.card,
        border: `1px solid ${active ? alpha(C.primary, 30) : C.border}`,
      }}
    >
      <Icon size={13} />
      {children}
      {active && <Check size={13} />}
    </span>
  );
}

export function Button({ icon: Icon, press = 0, children }: { icon?: LucideIcon; press?: number; children: ReactNode }) {
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        height: 38,
        padding: "0 16px",
        borderRadius: 12,
        fontSize: 14,
        fontWeight: 600,
        whiteSpace: "nowrap",
        color: C.primaryForeground,
        background: C.primary,
        transform: `scale(${1 - press * 0.06})`,
        filter: `brightness(${1 + press * 0.15})`,
      }}
    >
      {Icon && <Icon size={16} />}
      {children}
    </span>
  );
}

/** A mouse pointer. Its tip is at the element's top left corner. */
export function Pointer({ x, y, press, opacity = 1 }: { x: number; y: number; press: number; opacity?: number }) {
  return (
    <svg
      width="26"
      height="30"
      viewBox="0 0 26 30"
      style={{
        position: "absolute",
        left: x,
        top: y,
        opacity,
        transform: `scale(${1 - press * 0.18})`,
        transformOrigin: "0 0",
        filter: "drop-shadow(0 2px 3px rgb(0 0 0 / 45%))",
        overflow: "visible",
      }}
    >
      <path d="M1 1v21.5l5.6-5.2 3.7 8.6 4.1-1.8-3.7-8.4h7.8z" fill="#11141b" stroke="#fff" strokeWidth="1.8" strokeLinejoin="round" />
    </svg>
  );
}
