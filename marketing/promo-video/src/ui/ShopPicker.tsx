import { ExternalLink, Eye } from "lucide-react";
import { alpha, C, DEMO, money, PRICE } from "../theme";
import { Badge, Button, Tick } from "./kit";

export const LISTINGS = [
  { site: DEMO.shop, price: PRICE.old },
  { site: "gpuhut.example", price: 1649 },
  { site: "buildit.example", price: 1694 },
];

/** Step 1 of the "Find a product" results, from find-product-tab.tsx. The first `ticked` shops are picked. */
export function ShopPicker({ ticked }: { ticked: number }) {
  return (
    <div>
      <div style={{ fontSize: 18, lineHeight: "28px", fontWeight: 600 }}>1. Choose the shops to watch</div>
      <div style={{ marginTop: 4, marginBottom: 12, color: C.mutedForeground }}>
        We&apos;ve ticked the closest matches. Change them if you like. Each one uses a monitor, and you have 3 free.
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {LISTINGS.map((listing, i) => (
          <Listing key={listing.site} {...listing} on={i < ticked} />
        ))}
      </div>
    </div>
  );
}

/** The bar that stays under the results, from watch-product.tsx. */
export function WatchBar({ ticked, press }: { ticked: number; press?: number }) {
  return (
    <>
      <span style={{ marginRight: "auto", color: C.mutedForeground }}>{ticked} shops selected</span>
      <Button press={press}>
        <Eye size={16} /> Watch {ticked} shops
      </Button>
    </>
  );
}

function Listing({ site, price, on }: { site: string; price: number; on: boolean }) {
  return (
    <div style={{ display: "flex", gap: 12, padding: 16, borderRadius: 12, border: `1px solid ${on ? C.primary : C.border}`, background: on ? alpha(C.primary, 10) : C.card }}>
      <span style={{ marginTop: 2 }}>
        <Tick on={on} size={20} />
      </span>
      <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 4 }}>
        <div style={{ fontSize: 12, lineHeight: "16px", color: C.mutedForeground }}>{site}</div>
        <div style={{ fontWeight: 500, lineHeight: "19px" }}>{DEMO.product}</div>
        <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 600 }}>
          {money(price)}
          <Badge style={{ background: C.muted, borderColor: "transparent" }}>In stock</Badge>
          <Badge>Same product</Badge>
        </div>
      </div>
      <span style={{ display: "flex", gap: 4, fontSize: 12, lineHeight: "16px", color: C.mutedForeground, textDecoration: "underline" }}>
        View <ExternalLink size={14} />
      </span>
    </div>
  );
}
