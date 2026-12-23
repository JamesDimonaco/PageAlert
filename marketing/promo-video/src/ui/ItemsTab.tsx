import { ArrowUpDown, CheckCircle2, ExternalLink, Filter, Search, ThumbsDown, ThumbsUp, TrendingDown, TrendingUp, type LucideIcon } from "lucide-react";
import { alpha, C, money, pounds, PRICE } from "../theme";
import { Badge, Button, Input, Select } from "./kit";

/** `reason` is worded as ruledOutReason in apps/web/lib/ruled-out.ts words it. */
const ITEMS: { title: string; price: number; reason?: string }[] = [
  { title: "RTX 5080 16GB Graphics Card", price: PRICE.new },
  { title: "RTX 5080 16GB White Graphics Card", price: 1599, reason: `Over ${pounds(PRICE.target)}` },
  { title: "RTX 5080 16GB Compact Graphics Card", price: 1479, reason: "Out of stock" },
  { title: "RTX 5080 16GB Water Cooled Graphics Card", price: 1849, reason: `Over ${pounds(PRICE.target)} · Out of stock` },
  { title: "RTX 5070 Ti 16GB Graphics Card", price: 1289, reason: "No “5080”" },
];

/** Every item the scan read, and why each one is not a match, from items-tab.tsx. */
export function ItemsTab() {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <Badge>{ITEMS.length} items</Badge>
        <Badge color={C.success}>1 match</Badge>
        <Input height={32} style={{ marginLeft: "auto", width: 224, display: "flex", alignItems: "center", gap: 8, fontSize: 14, color: C.mutedForeground }}>
          <Search size={14} /> Search items...
        </Input>
        <Button variant="outline" height={32} style={{ marginLeft: -4 }}>
          <Filter size={14} /> Filters
        </Button>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, color: C.mutedForeground }}>
        <Select width={140} height={32} fontSize={12}>All items</Select>
        <Select width={150} height={32} fontSize={12} icon={ArrowUpDown}>Default</Select>
        <PriceBound icon={TrendingDown}>Min</PriceBound>–<PriceBound icon={TrendingUp}>Max</PriceBound>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {ITEMS.map(({ title, price, reason }) => (
          <div
            key={title}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 12,
              padding: "12px 16px",
              borderRadius: 12,
              background: reason ? C.card : alpha(C.success, 5),
              border: reason ? "none" : `1px solid ${alpha(C.success, 20)}`,
            }}
          >
            <span style={{ flex: 1, display: "flex", alignItems: "center", gap: 8, fontWeight: 500 }}>
              {!reason && <CheckCircle2 size={14} color={C.success} />}
              <span style={{ textDecoration: "underline", textUnderlineOffset: 2 }}>{title}</span>
            </span>
            {reason && <span style={{ fontSize: 12, color: C.mutedForeground }}>{reason}</span>}
            <span style={{ fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>{money(price)}</span>
            <Button variant="outline" height={32}>
              View <ExternalLink size={14} />
            </Button>
            {!reason && (
              <span style={{ display: "flex", alignItems: "center", gap: 10, color: C.mutedForeground, fontSize: 12, fontWeight: 500 }}>
                <ThumbsUp size={14} /> <ThumbsDown size={14} /> Dismiss
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function PriceBound({ icon: Icon, children }: { icon: LucideIcon; children: string }) {
  return (
    <Input height={32} style={{ width: 96, display: "flex", alignItems: "center", gap: 6, padding: "0 8px", fontSize: 12 }}>
      <Icon size={12} /> {children}
    </Input>
  );
}
