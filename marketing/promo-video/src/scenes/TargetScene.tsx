import { ChevronUp, Save, Settings2, X } from "lucide-react";
import { Captions } from "../ui/Captions";
import { ChannelChips } from "../ui/ChannelChips";
import { Button, Caret, Field, Input, Pointer, Screen, Select, Textarea, Tick } from "../ui/kit";
import { MockArea } from "../ui/MockArea";
import { caretOn, click, ease, tween, typed, useTime, useVertical } from "../motion";
import { alpha, C, DEMO, PRICE } from "../theme";

export const TARGET_SECONDS = 3.4;

const PICK = 1.15;
const TYPE = 1.4;
const SAVE = 2.55;

const OPTIONS = ["Tell me about any price drop", "Only tell me when it's below a price", "No price alerts"];

/** "Monitor settings" on the monitor page, from overview-tab.tsx and alert-on-fields.tsx. */
export function TargetScene() {
  const t = useTime();
  const vertical = useVertical();
  const height = vertical ? 540 : 456;
  const enter = tween(t, 0, 0.6, 1, 0);
  const leave = tween(t, TARGET_SECONDS - 0.4, 0.4, 0, 1, ease.exit);
  const picked = t >= PICK ? 1 : 2;
  const toPick = tween(t, 0.55, 0.55, 0, 1, ease.move);
  const toSave = tween(t, SAVE - 0.5, 0.45, 0, 1, ease.move);

  return (
    <>
      <Captions items={[{ from: 0.1, to: 3.15, lines: ["Set your", "price."] }]} />
      <MockArea>
        <Screen
          width={448}
          height={height}
          zoom={2.08}
          padding={16}
          gap={16}
          scroll={tween(t, 0.2, 0.75, vertical ? 150 : 190, vertical ? 295 : 379, ease.move)}
          style={{ transform: `translateY(${enter * 70 - leave * 60}px)`, opacity: (1 - enter) * (1 - leave) }}
          overlay={<Pointer x={210 + toPick * -169 + toSave * 32} y={height - 110 - toPick * 67 + toSave * 148} press={click(t, PICK) + click(t, SAVE)} />}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 18, lineHeight: "28px", fontWeight: 600 }}>
            <Settings2 size={16} /> Monitor settings <ChevronUp size={16} style={{ marginLeft: "auto" }} />
          </div>
          <div style={{ borderRadius: 16.8, boxShadow: `0 0 0 1px ${alpha(C.foreground, 10)}`, background: C.card, padding: 16, display: "flex", flexDirection: "column", gap: 16 }}>
            <Field label="Name">
              <Input height={44}>{DEMO.name}</Input>
            </Field>
            <Field label="What are you looking for?">
              <Textarea>{DEMO.prompt}</Textarea>
              <div style={{ fontSize: 12, lineHeight: "16px", color: C.mutedForeground }}>
                Note: changing the prompt won&apos;t rescan automatically. You&apos;ll need to rescan to apply changes.
              </div>
            </Field>
            <Field label="Check frequency">
              <Select height={44}>Every 6 hours</Select>
            </Field>
            <Field label="Notification channels">
              <ChannelChips height={44} />
            </Field>
            <Option on={false} label="Tell me when it's back in stock" />
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ fontWeight: 500 }}>Price alerts</div>
              {OPTIONS.map((label, i) => (
                <Option key={label} round on={i === picked} label={label} />
              ))}
              <div style={{ display: "flex", gap: 8, paddingLeft: 24, height: 44, opacity: tween(t, PICK, 0.1, 0, 1) }}>
                <Input focused={t < SAVE} height={44} style={{ width: 128 }}>
                  {typed(String(PRICE.target), t, TYPE, 0.4)}
                  {t < SAVE && <Caret on={caretOn(t)} />}
                </Input>
                <Select height={36}>GBP</Select>
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, paddingTop: 8 }}>
              <Button height={44} press={click(t, SAVE)}>
                <Save size={14} /> Save
              </Button>
              <Button height={44} variant="ghost">
                <X size={14} /> Cancel
              </Button>
            </div>
          </div>
        </Screen>
      </MockArea>
    </>
  );
}

function Option({ on, label, round = false }: { on: boolean; label: string; round?: boolean }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
      <Tick on={on} round={round} />
      {label}
    </div>
  );
}
