import { AbsoluteFill } from "remotion";
import { EXAMPLE_CHANGES } from "./exampleHistory";
import { buzz, caretOn, click, ease, frames, tween, typed, useShape, useTime } from "./motion";
import { alpha, C, DEMO, FONT, PRICE } from "./theme";
import { Captions } from "./ui/Captions";
import { Caret, Pointer } from "./ui/kit";
import { MockArea } from "./ui/MockArea";
import { NewMonitorSheet } from "./ui/NewMonitorSheet";
import { Phone, PHONE_WIDTH } from "./ui/Phone";
import { PriceHistory } from "./ui/PriceHistory";
import { SignOff } from "./ui/SignOff";
import { EXAMPLE, SmallPrint } from "./ui/SmallPrint";
import { TargetAlert } from "./ui/TargetAlert";

const PASTE = 0.7;
const TYPE = 1.9;
const TYPE_LENGTH = 1.2;
const SCAN = 3.7;
const CHECK = 4.2;
const DROP = 5.8;
const ALERT = 6.6;
const RESET = 9.2;
const LENGTH = 10;
export const TEASER_FRAMES = frames(LENGTH);

const LAYOUT = {
  wide: { sheet: { height: 490, zoom: 1.94, paste: 0, type: 232 }, chart: { width: 940, zoom: 2 }, phone: { left: 1340, top: 44, zoom: 2 }, mark: { left: 120, top: 64 } },
  square: { sheet: { height: 348, zoom: 1.95, paste: 78, type: 388 }, chart: { width: 936, zoom: 2.4 }, phone: { left: 540, top: 330, zoom: 1.95 }, mark: { left: 768, top: 56 } },
};

/** Paste, describe, get the alert. The last frame runs into the first, so it loops. */
export function Teaser() {
  const t = useTime();
  const shape = useShape() === "square" ? "square" : "wide";
  const { sheet, chart, phone, mark } = LAYOUT[shape];

  // The sheet leaves after the scan and comes back empty, in the state the video opens with.
  const back = t >= RESET;
  const form = back ? 0 : t;
  const away = back ? tween(t, RESET, LENGTH - RESET - 0.05, 1, 0) : tween(t, CHECK - 0.35, 0.35, 0, 1, ease.exit);
  const prompt = typed(DEMO.prompt, form, TYPE, TYPE_LENGTH);
  const reach = tween(form, SCAN - 0.65, 0.55, 0, 1, ease.move);

  const chartIn = tween(t, CHECK, 0.5, 0, 1) * tween(t, ALERT - 0.3, 0.3, 1, 0, ease.exit);
  const start = EXAMPLE_CHANGES[0]?.at ?? 0;
  const end = (EXAMPLE_CHANGES.at(-1)?.at ?? 0) + 6 * 60 * 60 * 1000;

  const rise = tween(t, ALERT, 0.6, 1, 0);
  const phoneOut = tween(t, RESET - 0.3, 0.4, 0, 1, ease.exit);
  const shake = buzz(t, ALERT + 0.45) + buzz(t, ALERT + 0.95);
  const land = tween(t, ALERT + 0.35, 0.5, 0, 1);

  return (
    <AbsoluteFill style={{ background: C.background, fontFamily: FONT, color: C.foreground }}>
      <Captions
        items={[
          { from: -1, to: TYPE - 0.25, lines: ["Paste", "a link."] },
          { from: TYPE - 0.15, to: CHECK - 0.05, lines: ["Say what", "you want."] },
          { from: CHECK + 0.05, to: ALERT - 0.05, lines: ["It keeps", "checking."], note: "Every 6 hours on the free plan." },
          { from: ALERT + 0.05, to: RESET - 0.05, lines: ["Get", "the alert."], note: "By email, push or Telegram." },
          { from: RESET + 0.05, to: 99, lines: ["Paste", "a link."] },
        ]}
      />

      <MockArea>
        {away < 1 && (
          <NewMonitorSheet
            height={sheet.height}
            zoom={sheet.zoom}
            scroll={tween(form, TYPE - 0.6, 0.55, sheet.paste, sheet.type, ease.move)}
            style={{ opacity: 1 - away, transform: `translateY(${back ? away * 60 : away * -60}px)` }}
            press={click(form, SCAN)}
            spin={form > SCAN + 0.1 ? form * 400 : undefined}
            overlay={<Pointer x={250 + reach * 160} y={sheet.height - 150 + reach * 122} press={click(form, SCAN)} opacity={tween(form, SCAN - 0.75, 0.2, 0, 1)} />}
            focus={form < TYPE - 0.25 ? "url" : form < SCAN ? "prompt" : undefined}
            name={DEMO.name}
            url={
              <>
                <span style={{ background: alpha(C.primary, tween(form, PASTE, 0.6, 45, 0, ease.move)) }}>{form >= PASTE ? DEMO.url : ""}</span>
                {form < TYPE - 0.25 && <Caret on={caretOn(form)} />}
              </>
            }
            prompt={
              <>
                {prompt}
                {form >= TYPE - 0.25 && form < SCAN && <Caret on={prompt.length < DEMO.prompt.length || caretOn(form)} />}
              </>
            }
          />
        )}
      </MockArea>

      <MockArea>
        {chartIn > 0 && (
          <div style={{ width: chart.width / chart.zoom, zoom: chart.zoom, fontSize: 14, lineHeight: "20px", opacity: chartIn, transform: `translateY(${(1 - chartIn) * 24}px)` }}>
            <PriceHistory changes={EXAMPLE_CHANGES} target={PRICE.target} now={end} readTo={tween(t, CHECK + 0.2, DROP - CHECK - 0.2, start, end, ease.linear)} />
          </div>
        )}
      </MockArea>

      {t >= ALERT && phoneOut < 1 && (
        // In the square, the phone fades out above the small print.
        <AbsoluteFill style={{ maskImage: shape === "square" ? "linear-gradient(#000 965px, transparent 1015px)" : undefined }}>
          <Phone
            style={{
              zoom: phone.zoom,
              left: phone.left / phone.zoom - PHONE_WIDTH / 2,
              top: phone.top / phone.zoom,
              transform: `translate(${shake * 2.4}px, ${rise * 200 + phoneOut * 120}px) rotate(${shake * 0.7}deg)`,
              opacity: (1 - rise) * (1 - phoneOut),
            }}
          >
            <div style={{ opacity: tween(t, ALERT + 0.35, 0.15, 0, 1), transform: `scale(${0.8 + land * 0.2})` }}>
              <TargetAlert />
            </div>
          </Phone>
        </AbsoluteFill>
      )}

      <SignOff size={56} style={{ position: "absolute", ...mark }} />
      <SmallPrint>{EXAMPLE}</SmallPrint>
    </AbsoluteFill>
  );
}
