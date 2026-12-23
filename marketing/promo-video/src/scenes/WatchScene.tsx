import { Activity, Clock, Globe, LoaderCircle, TrendingDown, Zap } from "lucide-react";
import { AbsoluteFill } from "remotion";
import { Captions } from "../ui/Captions";
import { Badge, Panel } from "../ui/kit";
import { ease, presence, tween, useTime, useVertical } from "../motion";
import { alpha, C, DEMO, FONT, money, pounds, PRICE } from "../theme";
import { alertAnchor } from "./PhoneScene";

export const WATCH_SECONDS = 6.6;

/** The price at each check. It moves around, then the last check finds the dip. */
const MOVES = [0, 50, 50, 20, -30, -30, 20, 70, 70, 30, 0, 0];
const READS = [...MOVES.map((move) => PRICE.old + move), PRICE.new];
const HIGHEST = Math.max(...READS);
const DROP_PERCENT = Math.round((1 - PRICE.new / PRICE.old) * 100);
const FIRST_CHECK = 0.7;
const GAP = 0.3;
const DROP = FIRST_CHECK + (READS.length - 1) * GAP;

export function WatchScene() {
  const t = useTime();
  const vertical = useVertical();
  const dropped = t >= DROP;
  const done = READS.filter((_, i) => t >= FIRST_CHECK + i * GAP).length;
  const lastCheck = FIRST_CHECK + (done - 1) * GAP;

  return (
    <>
      <PriceLine />
      <Captions
        position="top"
        items={[
          { from: 0.15, to: DROP - 0.1, lines: ["PageAlert", "keeps checking."], note: "Day and night, on the schedule you pick." },
          { from: DROP + 0.05, to: WATCH_SECONDS - 0.35, lines: ["Then it dips", `under ${pounds(PRICE.target)}.`] },
        ]}
      />
      <div style={{ position: "absolute", ...(vertical ? { left: 70, top: 650 } : { left: 990, top: 118 }), opacity: presence(t, 0, WATCH_SECONDS - 0.3) }}>
        {/* A row of the dashboard, from monitor-card.tsx */}
        <Panel width={420} zoom={vertical ? 2.24 : 1.95} style={{ gap: 10, padding: 16, transform: `translateY(${tween(t, 0, 0.8, 50, 0)}px)` }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ fontSize: 17, fontWeight: 600 }}>RTX 5080</span>
            {!dropped && done > 0 && t < lastCheck + 0.16 ? (
              <Badge tone="info">
                <LoaderCircle size={12} style={{ transform: `rotate(${t * 500}deg)` }} /> Scanning
              </Badge>
            ) : (
              <Badge tone="success" icon={Activity}>Active</Badge>
            )}
            {dropped && (
              <Badge tone="success" icon={TrendingDown} style={{ transform: `scale(${tween(t, DROP + 0.1, 0.5, 0.6, 1)})`, opacity: tween(t, DROP + 0.1, 0.2, 0, 1) }}>
                Price down {DROP_PERCENT}%
              </Badge>
            )}
          </div>
          <div style={{ color: C.mutedForeground, fontSize: 14.5 }}>&ldquo;{DEMO.prompt}&rdquo;</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 16px", color: C.mutedForeground, fontSize: 12.5, fontVariantNumeric: "tabular-nums", minHeight: 42 }}>
            <Meta icon={Globe}>{DEMO.shop}</Meta>
            <Meta icon={Clock}>Every 6 hours</Meta>
            <Meta icon={Zap}>Checked just now</Meta>
            {dropped ? (
              <span>
                <span style={{ color: C.success, fontWeight: 600 }}>{money(PRICE.new)}</span>, was <s>{money(PRICE.old)}</s>
              </span>
            ) : (
              <span>{done > 1 ? `${done} checks` : "1 check"}</span>
            )}
          </div>
        </Panel>
      </div>
    </>
  );
}

function Meta({ icon: Icon, children }: { icon: typeof Globe; children: string }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
      <Icon size={14} /> {children}
    </span>
  );
}

/** The price over time. It is an illustration around the product, not a chart the app has. */
function PriceLine() {
  const t = useTime();
  const vertical = useVertical();
  const width = vertical ? 1080 : 1920;
  const height = vertical ? 1920 : 1080;
  const end = vertical ? 560 : 1330;
  const step = end / (READS.length - 0.5);
  const x = (i: number) => (i + 0.5) * step;
  const top = vertical ? 1110 : 560;
  const y = (price: number) => top + (HIGHEST - price) * 1.4;

  const fall = tween(t, DROP, 0.5, 0, 1, ease.move);
  const dropped = t >= DROP + 0.2;
  const headX = tween(t, FIRST_CHECK - GAP, DROP - FIRST_CHECK + GAP, x(-1), end, ease.linear);
  const reached = READS.slice(0, -1).filter((_, i) => x(i) <= headX);
  const flat = reached[reached.length - 1] ?? PRICE.old;
  const headY = y(flat) + fall * (y(PRICE.new) - y(flat));
  const path = reached.reduce((d, price, i) => `${d}H${x(i)}V${y(price)}`, `M0 ${y(PRICE.old)}`) + `H${headX}V${headY}`;

  // At the end the dot leaves the chart and becomes the alert on the phone.
  const fly = tween(t, WATCH_SECONDS - 0.6, 0.6, 0, 1, ease.move);
  const anchor = alertAnchor(vertical);
  const dotX = headX + fly * (anchor.x - headX);
  const dotY = headY + fly * (anchor.y - headY);

  const chart = tween(t, 0, 0.6, 0, 1) * tween(t, WATCH_SECONDS - 0.6, 0.35, 1, 0, ease.linear);
  const color = dropped ? C.success : C.primary;
  const label = Math.round(flat + fall * (PRICE.new - flat));

  return (
    <AbsoluteFill>
      <svg width={width} height={height} style={{ position: "absolute", inset: 0, fontFamily: FONT }}>
        <g opacity={chart}>
          <line x1="0" x2={width} y1={y(PRICE.target)} y2={y(PRICE.target)} stroke={C.mutedForeground} strokeWidth="3" strokeDasharray="4 14" strokeLinecap="round" />
          <text x={vertical ? 80 : 120} y={y(PRICE.target) + 54} fill={C.mutedForeground} fontSize={vertical ? 40 : 34} fontWeight="500">
            Your price: {money(PRICE.target)}
          </text>
          <path d={path} fill="none" stroke={C.primary} strokeWidth="7" strokeLinejoin="round" />
          {fall > 0 && <path d={`M${end} ${y(flat)}V${headY}`} stroke={C.success} strokeWidth="7" strokeLinecap="round" />}
          {READS.map((price, i) => {
            const at = FIRST_CHECK + i * GAP;
            const ping = tween(t, at, 0.7, 0, 1);
            if (t < at || i === READS.length - 1) return null;
            const cy = y(price);
            return (
              <g key={i}>
                <circle cx={x(i)} cy={cy} r={12 + ping * 44} fill="none" stroke={C.primary} strokeWidth="3" opacity={(1 - ping) * 0.8} />
                <circle cx={x(i)} cy={cy} r="9" fill={C.background} stroke={C.primary} strokeWidth="5" />
              </g>
            );
          })}
          <text
            x={headX + 44}
            y={headY + (vertical ? 32 : 36)}
            fill={dropped ? C.success : C.foreground}
            fontSize={(vertical ? 84 : 96) * (1 + tween(t, DROP + 0.2, 0.18, 0, 0.08) * tween(t, DROP + 0.38, 0.3, 1, 0))}
            fontWeight="700"
            letterSpacing="-0.035em"
            style={{ fontVariantNumeric: "tabular-nums" }}
          >
            {money(label)}
          </text>
        </g>
        {[0, 0.16].map((delay) => {
          const ring = tween(t, DROP + 0.4 + delay, 1.1, 0, 1);
          return <circle key={delay} cx={headX} cy={headY} r={16 + ring * 170} fill="none" stroke={C.success} strokeWidth="4" opacity={ring > 0 ? (1 - ring) * 0.7 : 0} />;
        })}
        <circle cx={dotX} cy={dotY} r={(dropped ? 19 : 14) + fly * 12} fill={color} opacity={tween(t, 0.2, 0.3, 0, 1)} />
        <circle cx={dotX} cy={dotY} r={34} fill={alpha(color, 25)} opacity={(1 - fly) * tween(t, 0.2, 0.3, 0, 1)} />
      </svg>
    </AbsoluteFill>
  );
}
