import type { CSSProperties, ReactNode } from "react";
import { AbsoluteFill, Audio, staticFile } from "remotion";
import { CUES, HUT } from "./hut";
import { buzz, caretOn, ease, frames, tween, type Shape, typed, useShape, useTime } from "./motion";
import { C, FONT } from "./theme";
import { Captions } from "./ui/Captions";
import { HutEmail } from "./ui/HutEmail";
import { Caret, Field, Textarea } from "./ui/kit";
import { NightCalendar } from "./ui/NightCalendar";
import { SignOff } from "./ui/SignOff";
import { SmallPrint } from "./ui/SmallPrint";

export const HUT_FRAMES = frames(CUES.length);
const { CANCEL, ASK, WATCH, OPEN, TELL, GONE, END } = CUES;

interface Box {
  left: number;
  top: number;
  width: number;
  zoom: number;
}

const LAYOUT: Record<
  Shape,
  {
    calendar: { left: number; top: number; width: number; row: number; gap: number; fontSize: number; layout: "months" | "weeks" };
    prompt: Box;
    alerts: Box;
    signOff: { left: number; top: number; size: number };
  }
> = {
  wide: {
    calendar: { left: 120, top: 330, width: 1680, row: 84, gap: 9, fontSize: 28, layout: "months" },
    prompt: { left: 420, top: 470, width: 1080, zoom: 2.7 },
    alerts: { left: 480, top: 440, width: 960, zoom: 2.4 },
    signOff: { left: 120, top: 730, size: 100 },
  },
  square: {
    calendar: { left: 72, top: 322, width: 936, row: 41, gap: 6, fontSize: 23, layout: "weeks" },
    prompt: { left: 72, top: 480, width: 936, zoom: 2.5 },
    alerts: { left: 72, top: 440, width: 936, zoom: 2.4 },
    signOff: { left: 72, top: 500, size: 116 },
  },
  tall: {
    calendar: { left: 60, top: 660, width: 960, row: 66, gap: 9, fontSize: 31, layout: "weeks" },
    prompt: { left: 60, top: 940, width: 960, zoom: 2.6 },
    alerts: { left: 60, top: 860, width: 960, zoom: 2.45 },
    signOff: { left: 80, top: 720, size: 130 },
  },
};

const place = ({ left, top, width, zoom }: Box): CSSProperties => ({ position: "absolute", left: left / zoom, top: top / zoom, width: width / zoom, zoom });

/** A full track, a cancellation, the alert, and the trip gone again. */
export function HutVideo() {
  const t = useTime();
  const shape = useShape();
  const { calendar, prompt, alerts, signOff } = LAYOUT[shape];
  const { left, top, ...grid } = calendar;
  const split = (first: string, second: string) => (shape === "wide" ? [`${first} ${second}`] : [first, second]);
  const asking = tween(t, ASK, 0.6, 0, 1) * tween(t, WATCH - 0.45, 0.4, 1, 0, ease.exit);
  const telling = tween(t, TELL, 0.5, 0, 1) * tween(t, GONE - 0.45, 0.4, 1, 0, ease.exit);
  const leave = tween(t, END - 0.45, 0.4, 0, 1, ease.exit);
  const words = typed(HUT.prompt, t, CUES.typing.from, CUES.typing.length);
  const shake = buzz(t, CUES.email + 0.05);

  return (
    <AbsoluteFill style={{ background: C.background, fontFamily: FONT, color: C.foreground }}>
      <Audio src={staticFile("huts.wav")} />
      <Captions
        position={t < END - 0.2 ? "top" : "center"}
        items={[
          // It starts settled, because feeds show the first frame as the cover.
          { from: -1, to: CANCEL - 0.05, lines: split("Every date", "is full."), note: `${HUT.name}, two huts, two people.` },
          { from: CANCEL + 0.05, to: ASK - 0.05, lines: split("But people", "cancel."), note: "And the space goes back on sale." },
          { from: ASK + 0.05, to: WATCH - 0.05, lines: split("Say what", "you want."), note: "Paste the booking page, then use your own words." },
          { from: WATCH + 0.05, to: OPEN - 0.05, lines: split("PageAlert", "keeps checking."), note: "Every hour, day and night." },
          { from: OPEN + 0.05, to: TELL - 0.05, lines: split("6:07 pm.", "A trip is open."), note: "Friday 22 January, both huts, space for two." },
          { from: TELL + 0.05, to: GONE - 0.05, lines: split("The alert", "lands."), note: "6:08 pm, New Year's Eve." },
          { from: GONE + 0.05, to: END - 0.25, lines: split("7:08 pm.", "It's gone."), note: "The next check found every date full again." },
          { from: END - 0.2, to: 99, lines: ["Stop refreshing.", "Start packing."] },
        ]}
      />

      <div style={{ position: "absolute", left, top, opacity: (1 - asking * 0.82) * (1 - telling * 0.75) * (1 - leave), transform: `translateY(${-leave * 60}px)` }}>
        <NightCalendar
          {...grid}
          check={CUES.checks.map((at) => (t - at) / 1.3).find((passed) => passed >= 0 && passed <= 1)}
          opened={tween(t, OPEN, 0.7, 0, 1) * tween(t, GONE + 0.3, 0.6, 1, 0, ease.move)}
        />
      </div>

      {asking > 0 && (
        <div style={{ ...place(prompt), fontSize: 14, lineHeight: "20px", opacity: asking, transform: `translateY(${(1 - asking) * 24}px)` }}>
          <Panel>
            <Field label="What are you looking for?">
              <Textarea focused>
                {words}
                <Caret on={words.length < HUT.prompt.length || caretOn(t)} />
              </Textarea>
            </Field>
          </Panel>
        </div>
      )}

      {telling > 0 && (
        <div style={{ ...place(alerts), opacity: telling, transform: `translateX(${shake * 2}px)` }}>
          <Land at={CUES.email}>
            <HutEmail />
          </Land>
        </div>
      )}

      <SignOff
        size={signOff.size}
        sweep={tween(t, END + 0.5, 1.6, -360, 0, ease.move)}
        note="Free for 3 monitors. No credit card."
        style={{ position: "absolute", left: signOff.left, top: signOff.top, opacity: tween(t, END + 0.5, 0.6, 0, 1) }}
      />
      <SmallPrint opacity={1 - leave}>{HUT.print}</SmallPrint>
    </AbsoluteFill>
  );
}

const Panel = ({ children }: { children: ReactNode }) => (
  <div style={{ padding: 18, borderRadius: 16, background: C.card, boxShadow: `0 0 0 1px ${C.border}, 0 24px 60px -12px rgb(0 0 0 / 70%)` }}>{children}</div>
);

function Land({ at, children }: { at: number; children: ReactNode }) {
  const shown = tween(useTime(), at, 0.6, 0, 1);
  return <div style={{ opacity: Math.min(1, shown * 3), transform: `translateY(${(1 - shown) * 40}px)` }}>{children}</div>;
}
