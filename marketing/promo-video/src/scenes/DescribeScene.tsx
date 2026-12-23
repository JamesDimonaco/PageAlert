import { Bell, ChevronDown, LoaderCircle, Mail, MessageCircle, Radar } from "lucide-react";
import { Captions } from "../ui/Captions";
import { Button, Caret, Chip, Field, Input, Panel, PanelHeader, Pointer } from "../ui/kit";
import { MockArea } from "../ui/MockArea";
import { caretOn, click, ease, tween, typed, useTime, useVertical } from "../motion";
import { alpha, C, DEMO, MONO } from "../theme";

export const DESCRIBE_SECONDS = 6.4;

const PASTE = 1.3;
const TYPE = 2.3;
const TYPE_LENGTH = 1.7;
const SCAN = 5.05;

/** The "New monitor" sheet from create-monitor-sheet.tsx. */
export function DescribeScene() {
  const t = useTime();
  const vertical = useVertical();
  const enter = tween(t, 0, 0.8, 1, 0);
  const leave = tween(t, DESCRIBE_SECONDS - 0.45, 0.45, 0, 1, ease.exit);
  const prompt = typed(DEMO.prompt, t, TYPE, TYPE_LENGTH);
  const inPrompt = t >= TYPE - 0.25;
  const reach = tween(t, SCAN - 0.8, 0.7, 0, 1, ease.move);
  const scanning = t > SCAN + 0.1;

  return (
    <>
      <Captions
        items={[
          { from: 0.35, to: 2, lines: ["Paste a page."] },
          { from: 2.1, to: 6.2, lines: ["Say what", "you want.", "Once."] },
        ]}
      />
      <MockArea>
        <Panel
          width={440}
          zoom={vertical ? 2.12 : 2}
          style={{ position: "relative", transform: `translate(${enter * 520}px, ${-leave * 60}px)`, opacity: 1 - leave }}
        >
          <PanelHeader icon={Radar} title="New monitor" />
          <Field label="URL to monitor">
            <Input focused={!inPrompt && t > 0.9} style={{ fontFamily: MONO, fontSize: 14 }}>
              <span style={{ background: alpha(C.primary, tween(t, PASTE, 0.7, 45, 0, ease.move)) }}>{t >= PASTE ? DEMO.url : ""}</span>
              {!inPrompt && <Caret on={caretOn(t)} />}
            </Input>
          </Field>
          <Field label="What are you looking for?">
            <Input focused={inPrompt && !scanning} height={72} style={{ fontSize: 19, lineHeight: 1.35 }}>
              {prompt}
              {inPrompt && !scanning && <Caret on={prompt.length < DEMO.prompt.length || caretOn(t)} />}
            </Input>
          </Field>
          <Field label="Check frequency">
            <Input style={{ width: 190, display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 14 }}>
              Every 6 hours <ChevronDown size={16} color={C.mutedForeground} />
            </Input>
          </Field>
          <div style={{ display: "flex", gap: 8 }}>
            <Chip icon={Mail} active>Email</Chip>
            <Chip icon={Bell} active>Browser</Chip>
            <Chip icon={MessageCircle} active>Telegram</Chip>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", borderTop: `1px solid ${C.border}`, margin: "0 -20px -4px", padding: "14px 20px 0" }}>
            <Button press={click(t, SCAN)}>
              {scanning ? <LoaderCircle size={16} style={{ transform: `rotate(${t * 400}deg)` }} /> : <Radar size={16} />}
              {scanning ? "Scanning..." : "Scan page"}
            </Button>
          </div>
          <Pointer x={250 + reach * 120} y={290 + reach * 146} press={click(t, SCAN)} opacity={tween(t, SCAN - 0.9, 0.2, 0, 1)} />
        </Panel>
      </MockArea>
    </>
  );
}
