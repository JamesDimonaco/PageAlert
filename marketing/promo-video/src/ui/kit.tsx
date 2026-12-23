import { Check, ChevronDown, type LucideIcon } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { alpha, C, FONT } from "../theme";

/*
 * The app's own parts (apps/web/components/ui), at the app's own pixel sizes.
 * Scenes enlarge them with CSS zoom, so proportions stay true to the product.
 */

interface ScreenProps {
  width: number;
  height: number;
  zoom: number;
  padding: number;
  /** How far down the page it is scrolled. */
  scroll?: number;
  /** Measures `scroll` from the end of the page, so growth above the fold moves nothing on screen. */
  fromEnd?: boolean;
  gap?: number;
  /** Stays in view at the bottom, as the forms' button row does. */
  footer?: ReactNode;
  /** Drawn over the page, in the screen's own pixels. */
  overlay?: ReactNode;
  style?: CSSProperties;
  children: ReactNode;
}

/** A window onto one screen of the app. */
export function Screen({ width, height, zoom, padding, scroll = 0, fromEnd = false, gap = 24, footer, overlay, style, children }: ScreenProps) {
  return (
    <div
      style={{
        position: "relative",
        width,
        height,
        zoom,
        flexShrink: 0,
        fontFamily: FONT,
        fontSize: 14,
        lineHeight: "20px",
        color: C.foreground,
        background: C.background,
        borderRadius: 14,
        boxShadow: `0 0 0 1px ${C.border}, 0 24px 60px -12px rgb(0 0 0 / 55%)`,
        ...style,
      }}
    >
      <div style={{ position: "absolute", inset: 0, overflow: "hidden", borderRadius: 14 }}>
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            ...(fromEnd ? { bottom: 0 } : { top: 0 }),
            padding,
            display: "flex",
            flexDirection: "column",
            gap,
            transform: `translateY(${-scroll}px)`,
          }}
        >
          {children}
        </div>
        {footer && (
          <div
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              display: "flex",
              alignItems: "center",
              gap: 12,
              padding: `12px ${padding}px`,
              borderTop: `1px solid ${C.border}`,
              background: C.background,
            }}
          >
            {footer}
          </div>
        )}
      </div>
      {overlay}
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

interface InputProps {
  focused?: boolean;
  height?: number;
  style?: CSSProperties;
  children?: ReactNode;
}

export function Input({ focused = false, height = 36, style, children }: InputProps) {
  return (
    <div
      style={{
        height,
        borderRadius: 12,
        border: `1px solid ${focused ? C.primary : C.input}`,
        boxShadow: focused ? `0 0 0 3px ${alpha(C.primary, 50)}` : "none",
        background: C.inputFill,
        padding: "0 12px",
        fontSize: 16,
        lineHeight: `${height - 2}px`,
        whiteSpace: "nowrap",
        ...style,
      }}
    >
      {children}
    </div>
  );
}

/** Three rows, as every prompt box in the app has. */
export function Textarea({ focused = false, children }: { focused?: boolean; children?: ReactNode }) {
  return (
    <Input focused={focused} height={90} style={{ padding: "8px 10px", lineHeight: "24px", whiteSpace: "normal" }}>
      {children}
    </Input>
  );
}

export function Select({ width, height = 36, fontSize = 14, icon: Icon, children }: { width?: number; height?: number; fontSize?: number; icon?: LucideIcon; children: string }) {
  return (
    <Input height={height} style={{ width: width ?? "fit-content", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, padding: "0 8px 0 10px", fontSize }}>
      {Icon && <Icon size={12} />}
      <span style={{ flex: 1 }}>{children}</span> <ChevronDown size={16} color={C.mutedForeground} />
    </Input>
  );
}

export function Caret({ on }: { on: boolean }) {
  return (
    <span
      style={{ display: "inline-block", width: 1.5, height: 17, marginLeft: 1, verticalAlign: -3, background: on ? C.foreground : "transparent" }}
    />
  );
}

export function Badge({ color, icon: Icon, children, style }: { color?: string; icon?: LucideIcon; children: ReactNode; style?: CSSProperties }) {
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        height: 20,
        padding: "0 8px",
        borderRadius: 99,
        fontSize: 12,
        fontWeight: 500,
        whiteSpace: "nowrap",
        color: color ?? C.foreground,
        background: color ? alpha(color, 10) : "transparent",
        border: `1px solid ${color ? alpha(color, 20) : C.border}`,
        ...style,
      }}
    >
      {Icon && <Icon size={12} />}
      {children}
    </span>
  );
}

interface ChipProps {
  icon: LucideIcon;
  height: number;
  active?: boolean;
  soon?: boolean;
  children: ReactNode;
}

export function Chip({ icon: Icon, height, active = false, soon = false, children }: ChipProps) {
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        height,
        padding: "0 12px",
        borderRadius: 99,
        fontSize: 12,
        fontWeight: 500,
        color: active ? C.primary : C.mutedForeground,
        background: active ? alpha(C.primary, 10) : soon ? "transparent" : C.card,
        border: `1px ${soon ? "dashed" : "solid"} ${active ? alpha(C.primary, 30) : C.border}`,
      }}
    >
      <Icon size={13} />
      {children}
      {active && <Check size={12} />}
      {soon && <Badge style={{ padding: "0 4px" }}>Soon</Badge>}
    </span>
  );
}

interface ButtonProps {
  variant?: "primary" | "outline" | "ghost";
  height?: number;
  press?: number;
  style?: CSSProperties;
  children: ReactNode;
}

const BUTTON: Record<NonNullable<ButtonProps["variant"]>, CSSProperties> = {
  primary: { color: C.primaryForeground, background: C.primary },
  outline: { border: `1px solid ${C.input}`, background: C.inputFill },
  ghost: {},
};

export function Button({ variant = "primary", height = 36, press = 0, style, children }: ButtonProps) {
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        height,
        flexShrink: 0,
        padding: "0 12px",
        borderRadius: 12,
        fontSize: 14,
        fontWeight: 500,
        whiteSpace: "nowrap",
        ...BUTTON[variant],
        transform: `scale(${1 - press * 0.06})`,
        filter: `brightness(${1 + press * 0.15})`,
        ...style,
      }}
    >
      {children}
    </span>
  );
}

export function Tabs({ active, height, fill = false, children }: { active: number; height: number; fill?: boolean; children: ReactNode[] }) {
  return (
    <div style={{ display: "flex", width: fill ? "100%" : "fit-content", height, padding: 3, borderRadius: 12, background: C.muted }}>
      {children.map((tab, i) => (
        <span
          key={i}
          style={{
            flex: fill ? 1 : "none",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            padding: "0 12px",
            borderRadius: 9.6,
            fontWeight: 500,
            color: i === active ? C.foreground : C.mutedForeground,
            background: i === active ? C.inputFill : "transparent",
            border: `1px solid ${i === active ? C.input : "transparent"}`,
          }}
        >
          {tab}
        </span>
      ))}
    </div>
  );
}

/** A browser's own checkbox or radio button, in the app's accent colour. */
export function Tick({ on, size = 16, round = false }: { on: boolean; size?: number; round?: boolean }) {
  return (
    <span
      style={{
        width: size,
        height: size,
        flexShrink: 0,
        borderRadius: round ? 99 : 3,
        display: "grid",
        placeItems: "center",
        background: on && !round ? C.primary : C.muted,
        boxShadow: on && !round ? "none" : `inset 0 0 0 ${on ? 1.5 : 1}px ${on ? C.primary : "#858585"}`,
      }}
    >
      {on && (round ? <span style={{ width: size * 0.56, height: size * 0.56, borderRadius: 99, background: C.primary }} /> : <Check size={size * 0.8} strokeWidth={3.5} color={C.primaryForeground} />)}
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
