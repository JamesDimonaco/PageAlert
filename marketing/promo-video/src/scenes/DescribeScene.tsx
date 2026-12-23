import { Captions } from "../ui/Captions";
import { Caret, Pointer } from "../ui/kit";
import { MockArea } from "../ui/MockArea";
import { NewMonitorSheet } from "../ui/NewMonitorSheet";
import { caretOn, click, ease, tween, typed, useTime, useVertical } from "../motion";
import { alpha, C, DEMO } from "../theme";

export const DESCRIBE_SECONDS = 5.7;

const NAME = 0.55;
const PASTE = 1.25;
const TYPE = 2.35;
const TYPE_LENGTH = 1.5;
const SCAN = 4.7;

export function DescribeScene() {
  const t = useTime();
  const vertical = useVertical();
  const height = vertical ? 600 : 490;
  const enter = tween(t, 0, 0.8, 1, 0);
  const leave = tween(t, DESCRIBE_SECONDS - 0.45, 0.45, 0, 1, ease.exit);
  const prompt = typed(DEMO.prompt, t, TYPE, TYPE_LENGTH);
  const inName = t >= 0.4 && t < 1.1;
  const inUrl = t >= 1.1 && t < TYPE - 0.25;
  const inPrompt = t >= TYPE - 0.25 && t < SCAN;
  const reach = tween(t, SCAN - 0.75, 0.65, 0, 1, ease.move);

  return (
    <>
      <Captions
        items={[
          { from: 0.35, to: 1.85, lines: ["Paste a page."] },
          { from: 1.95, to: 5.5, lines: ["Say what", "you want."] },
        ]}
      />
      <MockArea>
        <NewMonitorSheet
          height={height}
          zoom={1.94}
          scroll={tween(t, 1.75, 0.65, 0, vertical ? 258 : 368, ease.move)}
          style={{ transform: `translate(${enter * 520}px, ${-leave * 60}px)`, opacity: 1 - leave }}
          press={click(t, SCAN)}
          spin={t > SCAN + 0.1 ? t * 400 : undefined}
          overlay={<Pointer x={250 + reach * 160} y={height - 150 + reach * 122} press={click(t, SCAN)} opacity={tween(t, SCAN - 0.85, 0.2, 0, 1)} />}
          focus={inName ? "name" : inUrl ? "url" : inPrompt ? "prompt" : undefined}
          name={
            <>
              {typed(DEMO.name, t, NAME, 0.4)}
              {inName && <Caret on />}
            </>
          }
          url={
            <>
              <span style={{ background: alpha(C.primary, tween(t, PASTE, 0.7, 45, 0, ease.move)) }}>{t >= PASTE ? DEMO.url : ""}</span>
              {inUrl && <Caret on={caretOn(t)} />}
            </>
          }
          prompt={
            <>
              {prompt}
              {inPrompt && <Caret on={prompt.length < DEMO.prompt.length || caretOn(t)} />}
            </>
          }
        />
      </MockArea>
    </>
  );
}
