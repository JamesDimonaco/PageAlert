import { Mail, Send } from "lucide-react";
import type { ReactNode } from "react";
import { Captions } from "../ui/Captions";
import { Alert, ALERT_TOP, AppIcon, Phone, PHONE_WIDTH } from "../ui/Phone";
import { TargetAlert } from "../ui/TargetAlert";
import { buzz, ease, tween, useTime, useVertical } from "../motion";
import { DEMO, money, PRICE } from "../theme";

export const PHONE_SECONDS = 5.1;

const ALERT_HEIGHT = 132;

const phoneBox = (vertical: boolean) => (vertical ? { centre: 540, top: 660, zoom: 2.3 } : { centre: 1340, top: 44, zoom: 2 });

/** The middle of the push alert, in video pixels. The price dot from the scene before lands here. */
export const alertAnchor = (vertical: boolean) => {
  const { centre, top, zoom } = phoneBox(vertical);
  return { x: centre, y: top + (ALERT_TOP + ALERT_HEIGHT / 2) * zoom };
};

export function PhoneScene() {
  const t = useTime();
  const vertical = useVertical();
  const { centre, top, zoom } = phoneBox(vertical);
  const rise = tween(t, 0, 0.75, 1, 0);
  const leave = tween(t, PHONE_SECONDS - 0.5, 0.5, 0, 1, ease.exit);
  const shake = buzz(t, 0.5) + buzz(t, 1);
  const grow = tween(t, 0.32, 0.6, 0, 1);

  return (
    <>
      <Captions
        items={[
          { from: 0.35, to: 2.45, lines: ["Your phone", "buzzes."] },
          { from: 2.55, to: 4.8, lines: ["Get alerts", "your way."], note: "Email, push and Telegram on every plan. Texts on paid plans." },
        ]}
      />
      <Phone
        style={{
          zoom,
          left: centre / zoom - PHONE_WIDTH / 2,
          top: top / zoom,
          transform: `translate(${shake * 2.4}px, ${rise * 260 + leave * 200}px) rotate(${shake * 0.7}deg)`,
          opacity: (1 - rise) * (1 - leave),
        }}
      >
        <div style={{ transform: `scale(${0.12 + grow * 0.88})`, opacity: tween(t, 0.32, 0.12, 0, 1), borderRadius: 22, overflow: "hidden" }}>
          <TargetAlert minHeight={ALERT_HEIGHT} />
        </div>
        <Rise t={t} at={2.6}>
          <Alert icon={<AppIcon icon={Mail} color="#3478f6" />} title="PageAlert">
            Below your target price: {DEMO.product}
          </Alert>
        </Rise>
        <Rise t={t} at={2.85}>
          <Alert icon={<AppIcon icon={Send} color="#2f9fd8" />} title="PageAlert">
            Below your target price
            <div style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              {DEMO.product} is now {money(PRICE.new)}
            </div>
          </Alert>
        </Rise>
      </Phone>
    </>
  );
}

function Rise({ t, at, children }: { t: number; at: number; children: ReactNode }) {
  return <div style={{ transform: `translateY(${tween(t, at, 0.6, 40, 0)}px)`, opacity: tween(t, at, 0.3, 0, 1) }}>{children}</div>;
}
