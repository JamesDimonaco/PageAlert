import { Check, ChevronDown, Save } from "lucide-react";
import { Captions } from "../ui/Captions";
import { Button, Caret, Input, Panel, Pointer } from "../ui/kit";
import { MockArea } from "../ui/MockArea";
import { caretOn, click, ease, tween, typed, useTime, useVertical } from "../motion";
import { C, PRICE } from "../theme";

export const TARGET_SECONDS = 3.9;

const PICK = 1.05;
const TYPE = 1.35;
const SAVE = 2.75;

const OPTIONS = ["Tell me about any price drop", "Only tell me when it's below a price", "No price alerts"];

/** The alert settings from alert-on-fields.tsx. */
export function TargetScene() {
  const t = useTime();
  const vertical = useVertical();
  const enter = tween(t, 0, 0.7, 1, 0);
  const leave = tween(t, TARGET_SECONDS - 0.45, 0.45, 0, 1, ease.exit);
  const picked = t >= PICK ? 1 : 2;
  const open = tween(t, PICK, 0.35, 0, 1);
  const toPick = tween(t, 0.3, 0.65, 0, 1, ease.move);
  const toSave = tween(t, SAVE - 0.65, 0.6, 0, 1, ease.move);

  return (
    <>
      <Captions items={[{ from: 0.1, to: 3.6, lines: ["Set your", "price."] }]} />
      <MockArea>
        <Panel
          width={400}
          zoom={vertical ? 2.3 : 2.2}
          style={{ position: "relative", transform: `translateY(${enter * 70 - leave * 60}px)`, opacity: (1 - enter) * (1 - leave), gap: 14, fontSize: 15 }}
        >
          <Option square on label="Tell me when it's back in stock" />
          <div style={{ fontWeight: 500, marginTop: 4 }}>Price alerts</div>
          {OPTIONS.map((label, i) => (
            <Option key={label} on={i === picked} label={label} />
          ))}
          <div style={{ display: "flex", gap: 8, paddingLeft: 24, height: open * 44, opacity: open, overflow: "visible" }}>
            <Input focused={t < SAVE} height={42} style={{ width: 128, fontSize: 19, padding: "7px 12px" }}>
              {typed(String(PRICE.target), t, TYPE, 0.45)}
              {t < SAVE && <Caret on={caretOn(t)} />}
            </Input>
            <Input height={42} style={{ width: 84, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              GBP <ChevronDown size={15} color={C.mutedForeground} />
            </Input>
          </div>
          <div>
            <Button icon={Save} press={click(t, SAVE)}>
              Save
            </Button>
          </div>
          <Pointer x={150 + toPick * -118 + toSave * 36} y={250 - toPick * 105 + toSave * 142} press={click(t, PICK) + click(t, SAVE)} />
        </Panel>
      </MockArea>
    </>
  );
}

function Option({ on, label, square = false }: { on: boolean; label: string; square?: boolean }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
      <span
        style={{
          width: 17,
          height: 17,
          flexShrink: 0,
          borderRadius: square ? 4 : 99,
          display: "grid",
          placeItems: "center",
          background: on ? C.primary : "#fff",
          boxShadow: on ? "none" : "inset 0 0 0 1px #767676",
        }}
      >
        {on && (square ? <Check size={13} strokeWidth={3.5} color={C.primaryForeground} /> : <span style={{ width: 7, height: 7, borderRadius: 9, background: "#fff" }} />)}
      </span>
      {label}
    </div>
  );
}
