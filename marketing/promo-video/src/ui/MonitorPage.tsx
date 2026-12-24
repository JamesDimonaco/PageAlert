import { Activity, ArrowLeft, Bell, CheckCircle2, Clock, EllipsisVertical, ExternalLink, History, LayoutDashboard, List, SlidersHorizontal, Store, XCircle } from "lucide-react";
import type { ReactNode } from "react";
import { C, DEMO, money, PRICE } from "../theme";
import { Badge, Button, Tabs } from "./kit";

/** The tabs on the monitor page, from monitors/[id]/page.tsx. */
export function MonitorTabs({ changes, narrow }: { changes: number; narrow: boolean }) {
  return (
    <Tabs active={0} height={narrow ? 50 : 36}>
      {[
        <>{!narrow && <LayoutDashboard size={16} />} Overview</>,
        <>{!narrow && <List size={16} />} Items <Count>1</Count></>,
        <>{!narrow && <History size={16} />} History <Count>{changes}</Count></>,
      ]}
    </Tabs>
  );
}

const Count = ({ children }: { children: ReactNode }) => <span style={{ marginLeft: 6, fontSize: 12, color: C.mutedForeground }}>{children}</span>;

export function PageHeader({ checks }: { checks: number }) {
  return (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 12, color: C.mutedForeground }}>
        <ArrowLeft size={16} /> Back to dashboard
      </div>
      <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <span style={{ fontSize: 24, lineHeight: "32px", fontWeight: 700, letterSpacing: "-0.025em" }}>{DEMO.name}</span>
            <Badge color={C.success} icon={Activity}>Active</Badge>
          </div>
          <div style={{ marginTop: 6, color: C.mutedForeground }}>&ldquo;{DEMO.prompt}&rdquo;</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 16px", marginTop: 8, whiteSpace: "nowrap", fontSize: 12, lineHeight: "16px", color: C.mutedForeground, fontVariantNumeric: "tabular-nums" }}>
            <Meta>{DEMO.shop}/rtx-5080 <ExternalLink size={12} /></Meta>
            <Meta><Clock size={12} /> Every 6 hours</Meta>
            <span>Checked just now</span>
            <span>{checks} checks</span>
            <Meta><Bell size={12} /> email, browser, Telegram</Meta>
          </div>
        </div>
        <Button variant="outline" height={32}><Store size={16} /> Find other stores</Button>
        <Button variant="outline"><ExternalLink size={16} /> Visit page</Button>
        <Button variant="outline" style={{ width: 36, padding: 0, background: "none", borderColor: C.border }}><EllipsisVertical size={16} /></Button>
      </div>
    </>
  );
}

const Meta = ({ children }: { children: ReactNode }) => <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>{children}</span>;

/** The checks the item has to pass, from overview-tab.tsx and match-checks.tsx. `narrow` is the phone layout. */
export function Matches({ matched, price, narrow }: { matched: boolean; price: number; narrow: boolean }) {
  const buttons = { variant: "outline", height: narrow ? 44 : 32 } as const;
  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12, fontSize: 18, lineHeight: "28px", fontWeight: 600 }}>
        <CheckCircle2 size={16} color={matched ? C.success : C.mutedForeground} />
        Matches
        <Badge color={matched ? C.success : undefined}>{matched ? 1 : 0}</Badge>
        <span style={{ fontSize: 12, fontWeight: 400, color: C.mutedForeground }}>of 1 item</span>
      </div>
      <div style={{ marginBottom: 12, borderRadius: 16.8, border: `1px solid ${C.border}`, background: C.card, padding: "12px 16px" }}>
        <div style={{ fontWeight: 500, marginBottom: 8 }}>To count as a match, it needs:</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6, fontVariantNumeric: "tabular-nums" }}>
          <Check pass={matched} label={`Price ${money(PRICE.target)} or less`} detail={`now ${money(price)}`} />
          <Check pass label="In stock" detail="in stock now" />
          <Check pass label="Mentions “5080”" />
        </div>
      </div>
      <div style={{ borderRadius: 16.8, border: `1px solid ${C.border}`, background: C.card, padding: matched ? "12px 16px" : "20px 16px" }}>
        {matched ? (
          <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
            <div style={{ flex: 1, display: "flex", flexDirection: narrow ? "column" : "row", justifyContent: "space-between", gap: 4, fontWeight: 500 }}>
              {DEMO.product}
              <span style={{ fontSize: 16, lineHeight: "24px", fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>{money(price)}</span>
            </div>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 4, height: 26, padding: "0 8px", borderRadius: 9.6, border: `1px solid ${C.border}`, fontSize: 12, fontWeight: 500, color: C.mutedForeground }}>
              Open <ExternalLink size={14} />
            </span>
          </div>
        ) : (
          <>
            <div style={{ fontWeight: 500 }}>Not a match yet.</div>
            <div style={{ marginTop: 4, color: C.mutedForeground }}>We check every 6h, next in 5h, and alert you as soon as it matches.</div>
            <div style={{ display: "flex", flexDirection: narrow ? "column" : "row", gap: 8, marginTop: 16 }}>
              <Button {...buttons}><List size={14} /> See the item we&apos;re watching</Button>
              <Button {...buttons} variant="ghost"><SlidersHorizontal size={14} /> Adjust filters</Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Check({ pass, label, detail }: { pass: boolean; label: string; detail?: string }) {
  const Icon = pass ? CheckCircle2 : XCircle;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
      <Icon size={16} color={pass ? C.success : C.destructive} />
      {label}
      {detail && <span style={{ color: pass ? C.mutedForeground : C.destructive }}>· {detail}</span>}
    </div>
  );
}
