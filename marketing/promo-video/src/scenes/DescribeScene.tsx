import { Gauge, List, LoaderCircle, Radar, TrendingDown } from "lucide-react";
import { Captions } from "../ui/Captions";
import { ChannelChips } from "../ui/ChannelChips";
import { Button, Caret, Chip, Field, Input, Pointer, Screen, Select, Textarea } from "../ui/kit";
import { MockArea } from "../ui/MockArea";
import { SheetTop } from "../ui/SheetTop";
import { caretOn, click, ease, tween, typed, useTime, useVertical } from "../motion";
import { alpha, C, DEMO } from "../theme";

export const DESCRIBE_SECONDS = 5.7;

const NAME = 0.55;
const PASTE = 1.25;
const TYPE = 2.35;
const TYPE_LENGTH = 1.5;
const SCAN = 4.7;

/** The "New monitor" sheet from create-monitor-sheet.tsx. */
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
  const scanning = t > SCAN + 0.1;

  return (
    <>
      <Captions
        items={[
          { from: 0.35, to: 1.85, lines: ["Paste a page."] },
          { from: 1.95, to: 5.5, lines: ["Say what", "you want."] },
        ]}
      />
      <MockArea>
        <Screen
          width={480}
          height={height}
          zoom={1.94}
          padding={24}
          scroll={tween(t, 1.75, 0.65, 0, vertical ? 258 : 368, ease.move)}
          style={{ transform: `translate(${enter * 520}px, ${-leave * 60}px)`, opacity: 1 - leave }}
          footer={
            <>
              <Button variant="ghost" style={{ marginLeft: "auto" }}>Cancel</Button>
              <Button press={click(t, SCAN)}>
                {scanning ? <LoaderCircle size={16} style={{ transform: `rotate(${t * 400}deg)` }} /> : <Radar size={16} />}
                Scan page
              </Button>
            </>
          }
          overlay={<Pointer x={250 + reach * 160} y={height - 150 + reach * 122} press={click(t, SCAN)} opacity={tween(t, SCAN - 0.85, 0.2, 0, 1)} />}
        >
          <SheetTop tab="url" />
          <Field label="Name">
            <Input focused={inName}>
              {typed(DEMO.name, t, NAME, 0.4)}
              {inName && <Caret on />}
            </Input>
          </Field>
          <Field label="URL to monitor">
            <Input focused={inUrl}>
              <span style={{ background: alpha(C.primary, tween(t, PASTE, 0.7, 45, 0, ease.move)) }}>{t >= PASTE ? DEMO.url : ""}</span>
              {inUrl && <Caret on={caretOn(t)} />}
            </Input>
          </Field>
          <Field label="What are you watching?">
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <Chip icon={Gauge} height={32}>Watch a value</Chip>
              <Chip icon={List} height={32}>Watch a list</Chip>
              <Chip icon={TrendingDown} height={32}>Track a price</Chip>
            </div>
          </Field>
          <Field label="What are you looking for?">
            <Textarea focused={inPrompt}>
              {prompt}
              {inPrompt && <Caret on={prompt.length < DEMO.prompt.length || caretOn(t)} />}
            </Textarea>
            <div style={{ color: C.mutedForeground, lineHeight: "23px" }}>Describe in plain English. Be as specific as you want.</div>
          </Field>
          <Field label="Check frequency">
            <Select>Every 6 hours</Select>
          </Field>
          <Field label="Notification channels">
            <ChannelChips height={32} />
          </Field>
          <div style={{ height: 37 }} />
        </Screen>
      </MockArea>
    </>
  );
}
