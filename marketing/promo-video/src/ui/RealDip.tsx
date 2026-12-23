import type { ReactNode } from "react";
import { nzd, REAL_CHANGES, REAL_DIP } from "../realDip";
import { C } from "../theme";
import { Alert } from "./Phone";
import { chartX, type PriceChange, PriceHistory } from "./PriceHistory";

/** The app's chart of the real prices. */
export function RealChart({ readTo, children }: { readTo?: number; children?: ReactNode }) {
  return (
    <PriceHistory changes={REAL_CHANGES} now={REAL_DIP.end} format={nzd} readTo={readTo}>
      {children}
    </PriceHistory>
  );
}

/** Marks how long the price stayed down. `drawn` goes from 0 to 1. */
export function DipSpan({ drawn, size }: { drawn: number; size: number }) {
  const from = chartX(REAL_CHANGES, REAL_DIP.first.at, REAL_DIP.end);
  const width = chartX(REAL_CHANGES, REAL_DIP.back.at, REAL_DIP.end) - from;
  const line = { flex: 1, height: 1.5, background: C.success, transform: `scaleX(${drawn})` };
  return (
    <div style={{ position: "absolute", left: `${from + 1}%`, width: `${width - 2}%`, top: "24%", display: "flex", alignItems: "center", gap: 8, color: C.success, fontSize: size, fontWeight: 600, whiteSpace: "nowrap" }}>
      <span style={{ ...line, transformOrigin: "100% 0" }} />
      <span style={{ opacity: drawn }}>4 days</span>
      <span style={{ ...line, transformOrigin: "0 0" }} />
    </div>
  );
}

/** The alert PageAlert sent: see productAlertText in convex/scheduler.ts. */
export function RealAlert({ change, was }: { change: PriceChange; was: PriceChange }) {
  return (
    <Alert title={`${REAL_DIP.product} — price drop`} when="26 Nov">
      {REAL_DIP.product} is now {nzd(change.price)} on {REAL_DIP.shop}, down from {nzd(was.price)}.
    </Alert>
  );
}
