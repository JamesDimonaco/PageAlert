import { Activity, ArrowLeft, Bell, CheckCircle2, Clock, EllipsisVertical, ExternalLink, History, LayoutDashboard, List, SlidersHorizontal, Store, XCircle } from "lucide-react";
import type { ReactNode } from "react";
import { Captions } from "../ui/Captions";
import { Badge, Button, Screen, Tabs } from "../ui/kit";
import { dotInset, PriceHistory, type PriceChange } from "../ui/PriceHistory";
import { ease, presence, tween, useTime, useVertical } from "../motion";
import { C, DEMO, money, pounds, PRICE } from "../theme";
import { alertAnchor } from "./PhoneScene";

export const WATCH_SECONDS = 6.3;

const DAY = 24 * 60 * 60 * 1000;
/** Three weeks before the date on the phone in the next scene. */
const START = Date.UTC(2026, 11, 24);
const DAYS = 21;
const CHECKS_A_DAY = 4;
const MOVES = [
  { day: 0, price: PRICE.old },
  { day: 3, price: 1699 },
  { day: 6.5, price: 1659 },
  { day: 9.5, price: 1629 },
  { day: 12.5, price: 1659 },
  { day: 15.5, price: 1699 },
  { day: 18.5, price: PRICE.old },
  { day: DAYS, price: PRICE.new },
];
/** The space left under the chart, where the page scrolls to. */
const END_GAP = 12;
const FAST = 1.1;
const DROP = 4;
/** When the video reaches a day. The first day has already passed when the scene starts. */
const timeOf = (day: number) => FAST + ((day - 1) / (DAYS - 1)) * (DROP - FAST);

/** The monitor page, from monitors/[id]/page.tsx and overview-tab.tsx: desktop in 16:9, phone width in 9:16. */
export function WatchScene() {
  const t = useTime();
  const vertical = useVertical();
  const day = tween(t, FAST, DROP - FAST, 1, DAYS, ease.linear);
  const now = START + day * DAY;
  const dropped = t >= DROP;
  const changes: PriceChange[] = MOVES.filter((move) => move.day === 0 || t >= timeOf(move.day)).map(({ day: at, price }, i) => ({
    price,
    drawn: i === 0 ? price : tween(t, timeOf(at), i === MOVES.length - 1 ? 0.35 : 0.15, MOVES[i - 1]?.price ?? price, price, ease.move),
    at: START + at * DAY,
  }));

  const screen = vertical ? { left: 70, top: 650, width: 448, height: 580, zoom: 2.1, padding: 16 } : { left: 120, top: 250, width: 884, height: 379, zoom: 1.9, padding: 24 };
  const scroll = tween(t, 0.75, 0.8, vertical ? -166 : -430, 0, ease.move);
  const visible = presence(t, 0, WATCH_SECONDS - 0.4, 0.7, 0.25);

  // At the end the green dot leaves the chart and becomes the alert on the phone.
  const inset = dotInset(changes, PRICE.target, now);
  const fly = tween(t, WATCH_SECONDS - 0.6, 0.6, 0, 1, ease.move);
  const anchor = alertAnchor(vertical);
  const from = {
    x: screen.left + (screen.width - screen.padding - inset.right) * screen.zoom,
    y: screen.top + (screen.height - END_GAP - inset.bottom) * screen.zoom,
  };

  return (
    <>
      <Captions
        position="top"
        items={[
          { from: 0.1, to: DROP - 0.1, lines: vertical ? ["PageAlert", "keeps checking."] : ["PageAlert keeps checking."], note: "Day and night, on the schedule you pick." },
          { from: DROP + 0.05, to: WATCH_SECONDS - 0.3, lines: vertical ? ["Then it dips", `under ${pounds(PRICE.target)}.`] : [`Then it dips under ${pounds(PRICE.target)}.`] },
        ]}
      />
      <div style={{ position: "absolute", left: screen.left, top: screen.top, opacity: visible, transform: `translateY(${tween(t, 0, 0.8, 70, 0)}px)` }}>
        <Screen {...screen} fromEnd scroll={scroll} style={{ left: 0, top: 0 }}>
          {!vertical && <PageHeader checks={Math.floor(day * CHECKS_A_DAY) + 1} />}
          <div style={{ marginBottom: 8 }}>
            <Tabs active={0} height={vertical ? 50 : 36}>
              {[
                <>{!vertical && <LayoutDashboard size={16} />} Overview</>,
                <>{!vertical && <List size={16} />} Items <Count>1</Count></>,
                <>{!vertical && <History size={16} />} History <Count>{changes.length}</Count></>,
              ]}
            </Tabs>
          </div>
          <Matches matched={dropped} price={dropped ? PRICE.new : (changes.at(-1)?.price ?? PRICE.old)} />
          <div style={{ marginBottom: END_GAP - screen.padding }}>
            <PriceHistory changes={changes} target={PRICE.target} now={now} dot={fly === 0} />
          </div>
        </Screen>
      </div>
      {fly > 0 && (
        <div
          style={{
            position: "absolute",
            left: from.x + fly * (anchor.x - from.x),
            top: from.y + fly * (anchor.y - from.y),
            width: 10 * screen.zoom,
            height: 10 * screen.zoom,
            transform: `translate(-50%, -50%) scale(${1 + fly * 1.8})`,
            borderRadius: 999,
            background: C.success,
          }}
        />
      )}
    </>
  );
}

function PageHeader({ checks }: { checks: number }) {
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
const Count = ({ children }: { children: ReactNode }) => <span style={{ marginLeft: 6, fontSize: 12, color: C.mutedForeground }}>{children}</span>;

function Matches({ matched, price }: { matched: boolean; price: number }) {
  const vertical = useVertical();
  const buttons = { variant: "outline", height: vertical ? 44 : 32 } as const;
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
            <div style={{ flex: 1, display: "flex", flexDirection: vertical ? "column" : "row", justifyContent: "space-between", gap: 4, fontWeight: 500 }}>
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
            <div style={{ display: "flex", flexDirection: vertical ? "column" : "row", gap: 8, marginTop: 16 }}>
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
