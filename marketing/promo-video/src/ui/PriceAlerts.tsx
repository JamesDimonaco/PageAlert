import { PRICE } from "../theme";
import { Input, Select, Tick } from "./kit";

const OPTIONS = ["Tell me about any price drop", "Only tell me when it's below a price", "No price alerts"];
const PICKED = 1;

/** The price alert the app reads from a prompt like "RTX 5080 under £1,500", from alert-on-fields.tsx. */
export function PriceAlerts() {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ fontWeight: 500 }}>Price alerts</div>
      {OPTIONS.map((label, i) => (
        <Option key={label} round on={i === PICKED} label={label} />
      ))}
      <div style={{ display: "flex", gap: 8, paddingLeft: 24, height: 44 }}>
        <Input height={44} style={{ width: 128 }}>{PRICE.target}</Input>
        <Select height={36}>GBP</Select>
      </div>
    </div>
  );
}

export function Option({ on, label, round = false }: { on: boolean; label: string; round?: boolean }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
      <Tick on={on} round={round} />
      {label}
    </div>
  );
}
