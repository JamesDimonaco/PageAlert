import { Captions } from "../ui/Captions";
import { Screen } from "../ui/kit";
import { Matches, MonitorTabs, PageHeader } from "../ui/MonitorPage";
import { dotInset, PriceHistory, type PriceChange } from "../ui/PriceHistory";
import { ease, presence, tween, useTime, useVertical } from "../motion";
import { C, pounds, PRICE } from "../theme";
import { DAY, DAYS, MOVES, START } from "../exampleHistory";
import { alertAnchor } from "./PhoneScene";

export const WATCH_SECONDS = 6.3;

/** The space left under the chart, where the page scrolls to. */
const END_GAP = 12;
const CHECKS_A_DAY = 4;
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
            <MonitorTabs changes={changes.length} narrow={vertical} />
          </div>
          <Matches matched={dropped} price={dropped ? PRICE.new : (changes.at(-1)?.price ?? PRICE.old)} narrow={vertical} />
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
