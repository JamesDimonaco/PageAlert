import { ChevronUp, Save, Settings2, X } from "lucide-react";
import { Captions } from "../ui/Captions";
import { ChannelChips } from "../ui/ChannelChips";
import { Button, Field, Input, Screen, Select, Textarea } from "../ui/kit";
import { MockArea } from "../ui/MockArea";
import { Option, PriceAlerts } from "../ui/PriceAlerts";
import { ease, tween, useTime, useVertical } from "../motion";
import { alpha, C, DEMO } from "../theme";

export const TARGET_SECONDS = 3;

/** "Monitor settings" on the monitor page, from overview-tab.tsx. The prompt has already set the price alert. */
export function TargetScene() {
  const t = useTime();
  const vertical = useVertical();
  const enter = tween(t, 0, 0.6, 1, 0);
  const leave = tween(t, TARGET_SECONDS - 0.4, 0.4, 0, 1, ease.exit);

  return (
    <>
      <Captions items={[{ from: 0.1, to: 2.75, lines: ["It sets", "your price."], note: "Read from the words you typed." }]} />
      <MockArea>
        <Screen
          width={448}
          height={vertical ? 540 : 456}
          zoom={2.08}
          padding={16}
          gap={16}
          scroll={tween(t, 0.45, 0.85, vertical ? 100 : 110, vertical ? 295 : 379, ease.move)}
          style={{ transform: `translateY(${enter * 70 - leave * 60}px)`, opacity: (1 - enter) * (1 - leave) }}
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
            <PriceAlerts />
            <div style={{ display: "flex", gap: 8, paddingTop: 8 }}>
              <Button height={44}>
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
