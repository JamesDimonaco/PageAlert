import { RotateCw } from "lucide-react";
import { Captions } from "../ui/Captions";
import { GraphicsCard } from "../ui/GraphicsCard";
import { Pointer } from "../ui/kit";
import { MockArea } from "../ui/MockArea";
import { click, ease, tween, useTime, useVertical } from "../motion";
import { DEMO, FONT, money, MONO, pounds, PRICE } from "../theme";

export const REFRESH_SECONDS = 5.7;

/** They speed up, the way people do it. */
const REFRESHES = [2, 2.75, 3.2, 3.55, 3.85, 4.1];
const CLOCK = ["Mon 08:02", "Mon 12:41", "Mon 19:15", "Tue 07:58", "Tue 13:20", "Tue 23:47", "Wed 02:13"];
const RELOAD = 0.2;

const INK = "#10131a";
const GREY = "#5d6575";

export function RefreshScene() {
  const t = useTime();
  const vertical = useVertical();
  const done = REFRESHES.filter((at) => t >= at).length;
  const last = REFRESHES[done - 1];
  const loading = last !== undefined && t < last + RELOAD;
  const turns = REFRESHES.reduce((sum, at) => sum + tween(t, at, 0.4, 0, 360), 0);
  const press = REFRESHES.reduce((sum, at) => sum + click(t, at), 0);
  const leave = tween(t, REFRESH_SECONDS - 0.55, 0.55, 0, 1, ease.exit);
  const reach = tween(t, 0.9, 0.9, 0, 1, ease.move);

  return (
    <>
      <Captions
        items={[
          { from: -1, to: 1.85, lines: ["GPU prices", "jump around."] },
          { from: 1.95, to: 3.05, lines: ["So you", "refresh."] },
          { from: 3.15, to: 4.15, lines: ["And refresh."] },
          { from: 4.25, to: 5.4, lines: [`Still ${pounds(PRICE.old)}.`] },
        ]}
      />
      <MockArea>
        <div
          style={{
            zoom: vertical ? 2.14 : 2.1,
            width: 440,
            position: "relative",
            fontFamily: FONT,
            color: INK,
            background: "#fff",
            borderRadius: 14,
            boxShadow: "0 24px 60px -12px rgb(0 0 0 / 60%)",
            transform: `translateX(${-leave * 90}px) scale(${1 - leave * 0.08})`,
            opacity: 1 - leave,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10, height: 48, padding: "0 14px", background: "#e6e9ef", borderRadius: "14px 14px 0 0" }}>
            <RotateCw size={19} strokeWidth={2.4} style={{ transform: `rotate(${turns}deg)`, flexShrink: 0 }} />
            <div style={{ flex: 1, height: 30, borderRadius: 99, background: "#fff", padding: "0 14px", fontFamily: MONO, fontSize: 12.5, lineHeight: "30px" }}>
              {DEMO.shop}/rtx-5080
            </div>
            <div style={{ width: 84, textAlign: "right", fontSize: 14.5, fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>{CLOCK[done]}</div>
          </div>
          <div style={{ height: 382, padding: "18px 26px 0" }}>
            {loading ? (
              <Skeleton />
            ) : (
              <>
                <div style={{ display: "grid", placeItems: "center", height: 206, borderRadius: 12, background: "#f1f3f7" }}>
                  <GraphicsCard width={320} spin={12} />
                </div>
                <div style={{ marginTop: 18, fontSize: 18, fontWeight: 600, letterSpacing: "-0.01em" }}>{DEMO.product}</div>
                <div style={{ marginTop: 4, fontSize: 44, fontWeight: 700, letterSpacing: "-0.035em", lineHeight: 1.2 }}>{money(PRICE.old)}</div>
                <div style={{ marginTop: 4, fontSize: 14.5, color: GREY }}>In stock</div>
              </>
            )}
          </div>
          <Pointer x={24 + (1 - reach) * 200} y={27 + (1 - reach) * 300} press={press} />
        </div>
      </MockArea>
    </>
  );
}

function Skeleton() {
  const bar = (width: number, height: number, marginTop: number) => (
    <div style={{ width, height, marginTop, borderRadius: 8, background: "#e9ecf2" }} />
  );
  return (
    <>
      <div style={{ height: 206, borderRadius: 12, background: "#f1f3f7" }} />
      {bar(250, 18, 22)}
      {bar(190, 38, 14)}
      {bar(70, 14, 12)}
    </>
  );
}
