import { Mail, Send, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Captions } from "../ui/Captions";
import { RadarMark } from "../ui/RadarMark";
import { ease, tween, useTime, useVertical } from "../motion";
import { DEMO, FONT, money, PRICE } from "../theme";

export const PHONE_SECONDS = 5.1;

const PHONE_WIDTH = 350;
const ALERT_TOP = 196;
const ALERT_HEIGHT = 132;

const phoneBox = (vertical: boolean) => (vertical ? { centre: 540, top: 660, zoom: 2.3 } : { centre: 1340, top: 44, zoom: 2 });

/** The middle of the push alert, in video pixels. The price dot from the scene before lands here. */
export const alertAnchor = (vertical: boolean) => {
  const { centre, top, zoom } = phoneBox(vertical);
  return { x: centre, y: top + (ALERT_TOP + ALERT_HEIGHT / 2) * zoom };
};

/** A lock screen. The wording is what the app sends: see productAlertText in convex/scheduler.ts. */
export function PhoneScene() {
  const t = useTime();
  const vertical = useVertical();
  const { centre, top, zoom } = phoneBox(vertical);
  const rise = tween(t, 0, 0.75, 1, 0);
  const leave = tween(t, PHONE_SECONDS - 0.5, 0.5, 0, 1, ease.exit);
  const buzz = (at: number) => (t < at || t > at + 0.45 ? 0 : Math.sin((t - at) * 80) * (1 - (t - at) / 0.45));
  const shake = buzz(0.5) + buzz(1);
  const grow = tween(t, 0.32, 0.6, 0, 1);

  return (
    <>
      <Captions
        items={[
          { from: 0.35, to: 2.45, lines: ["Your phone", "buzzes."] },
          { from: 2.55, to: 4.8, lines: ["Get alerts", "your way."], note: "Email, push and Telegram on every plan. Texts on paid plans." },
        ]}
      />
      <div
        style={{
          position: "absolute",
          zoom,
          left: centre / zoom - PHONE_WIDTH / 2,
          top: top / zoom,
          width: PHONE_WIDTH,
          height: 740,
          fontFamily: FONT,
          color: "#fff",
          borderRadius: 54,
          background: "#05070b",
          boxShadow: "inset 0 0 0 1.5px #59627a, inset 0 0 0 7px #161a23, 0 30px 80px rgb(0 0 0 / 60%)",
          padding: 9,
          transform: `translate(${shake * 2.4}px, ${rise * 260 + leave * 200}px) rotate(${shake * 0.7}deg)`,
          opacity: (1 - rise) * (1 - leave),
        }}
      >
        <div style={{ position: "relative", height: "100%", borderRadius: 45, overflow: "hidden", background: "linear-gradient(180deg, #17223f, #0e1424 55%, #0a0d16)" }}>
          <div style={{ position: "absolute", left: "50%", top: 11, width: 92, height: 26, marginLeft: -46, borderRadius: 20, background: "#000" }} />
          <div style={{ marginTop: 50, textAlign: "center", fontSize: 15, fontWeight: 500, opacity: 0.85 }}>Thursday 14 January</div>
          <div style={{ textAlign: "center", fontSize: 76, fontWeight: 600, lineHeight: 1.05, letterSpacing: "-0.04em", fontVariantNumeric: "tabular-nums" }}>07:45</div>
          <div style={{ position: "absolute", left: 9, right: 9, top: ALERT_TOP - 9, display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ transform: `scale(${0.12 + grow * 0.88})`, opacity: tween(t, 0.32, 0.12, 0, 1), borderRadius: 22, overflow: "hidden" }}>
              <Alert icon={<RadarMark size={38} />} title={`${DEMO.name} — below your target price`} when="now" minHeight={ALERT_HEIGHT}>
                {DEMO.product} is now {money(PRICE.new)} on {DEMO.shop}, below your {money(PRICE.target)} target. It was{" "}
                {money(PRICE.old)}.
              </Alert>
            </div>
            <Rise t={t} at={2.6}>
              <Alert icon={<AppIcon icon={Mail} color="#3478f6" />} title="PageAlert" when="now">
                Below your target price: {DEMO.product}
              </Alert>
            </Rise>
            <Rise t={t} at={2.85}>
              <Alert icon={<AppIcon icon={Send} color="#2f9fd8" />} title="PageAlert" when="now">
                Below your target price
                <div style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {DEMO.product} is now {money(PRICE.new)}
                </div>
              </Alert>
            </Rise>
          </div>
        </div>
      </div>
    </>
  );
}

function Rise({ t, at, children }: { t: number; at: number; children: ReactNode }) {
  return <div style={{ transform: `translateY(${tween(t, at, 0.6, 40, 0)}px)`, opacity: tween(t, at, 0.3, 0, 1) }}>{children}</div>;
}

function AppIcon({ icon: Icon, color }: { icon: LucideIcon; color: string }) {
  return (
    <div style={{ width: 38, height: 38, borderRadius: 9, background: color, display: "grid", placeItems: "center" }}>
      <Icon size={21} />
    </div>
  );
}

function Alert({ icon, title, when, minHeight, children }: { icon: ReactNode; title: string; when: string; minHeight?: number; children: ReactNode }) {
  return (
    <div style={{ display: "flex", gap: 10, padding: 12, minHeight, borderRadius: 22, background: "#333b50" }}>
      <div style={{ flexShrink: 0 }}>{icon}</div>
      <div style={{ flex: 1, minWidth: 0, fontSize: 14.5, lineHeight: 1.33 }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontWeight: 600 }}>
          {title}
          <span style={{ fontSize: 12.5, fontWeight: 400, opacity: 0.65 }}>{when}</span>
        </div>
        <div style={{ marginTop: 2, color: "#e3e7f0" }}>{children}</div>
      </div>
    </div>
  );
}
