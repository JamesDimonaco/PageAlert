import { Check, Eye, LoaderCircle, Search } from "lucide-react";
import { Captions } from "../ui/Captions";
import { Badge, Button, Caret, Input, Panel, Pointer } from "../ui/kit";
import { MockArea } from "../ui/MockArea";
import { click, ease, tween, typed, useTime, useVertical } from "../motion";
import { alpha, C } from "../theme";

export const FIND_SECONDS = 5.9;

const QUERY = "32GB DDR5 RAM";
const SEARCH = 1.6;
const RESULTS = 2;
const WATCH = 4.55;

const LISTINGS = [
  { site: "pcshop.example", title: "32GB (2x16GB) DDR5-6000 Kit", price: "£419.99" },
  { site: "memoryhut.example", title: "32GB DDR5-6000 Desktop RAM", price: "£399.00" },
  { site: "buildit.example", title: "DDR5-6000 32GB Dual Kit", price: "£434.50" },
];

/** The "Find a product" search from find-product-tab.tsx. */
export function FindScene() {
  const t = useTime();
  const vertical = useVertical();
  const enter = tween(t, 0, 0.7, 1, 0);
  const leave = tween(t, FIND_SECONDS - 0.45, 0.45, 0, 1, ease.exit);
  const open = tween(t, SEARCH + 0.12, 0.5, 0, 1, ease.move);
  const toSearch = tween(t, SEARCH - 0.6, 0.5, 0, 1, ease.move);
  const toWatch = tween(t, WATCH - 0.8, 0.7, 0, 1, ease.move);

  return (
    <>
      <Captions
        items={[
          { from: 0.15, to: 1.95, lines: ["Not sure", "which shop?"] },
          { from: 2.05, to: 5.6, lines: ["Search many", "at once."], note: "Pick the ones to watch. PageAlert checks them all." },
        ]}
      />
      <MockArea>
        <Panel
          width={440}
          zoom={vertical ? 2.12 : 2.05}
          style={{ position: "relative", transform: `translateY(${enter * 70 - leave * 60}px)`, opacity: (1 - enter) * (1 - leave), gap: 10 }}
        >
          <div style={{ fontWeight: 500 }}>Product name</div>
          <div style={{ display: "flex", gap: 8, marginBottom: 4 }}>
            <Input focused={t < SEARCH} style={{ flex: 1, fontSize: 16 }}>
              {typed(QUERY, t, 0.4, 0.8)}
              {t < SEARCH && <Caret on />}
            </Input>
            <Button icon={t > SEARCH && t < RESULTS ? LoaderCircle : Search} press={click(t, SEARCH)}>
              {t > SEARCH && t < RESULTS ? "Searching…" : "Search"}
            </Button>
          </div>
          <div style={{ display: "grid", gridTemplateRows: `${open}fr`, marginTop: -10 }}>
            <div style={{ overflow: "hidden", minHeight: 0, display: "flex", flexDirection: "column", gap: 10 }}>
              <div />
              {LISTINGS.map((listing, i) => {
                const show = tween(t, RESULTS + i * 0.1, 0.5, 0, 1);
                const on = t > RESULTS + 0.75 + i * 0.18;
                return (
                  <div
                    key={listing.site}
                    style={{
                      display: "flex",
                      gap: 12,
                      padding: "11px 14px",
                      borderRadius: 12,
                      border: `1px solid ${on ? C.primary : C.border}`,
                      background: on ? alpha(C.primary, 10) : C.card,
                      opacity: show,
                      transform: `translateY(${(1 - show) * 24}px)`,
                    }}
                  >
                    <span
                      style={{ width: 20, height: 20, marginTop: 2, borderRadius: 5, display: "grid", placeItems: "center", background: on ? C.primary : "#fff", flexShrink: 0 }}
                    >
                      {on && <Check size={15} strokeWidth={3.5} color={C.primaryForeground} />}
                    </span>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 12.5, color: C.mutedForeground }}>{listing.site}</div>
                      <div style={{ fontSize: 15, fontWeight: 500 }}>{listing.title}</div>
                      <div style={{ display: "flex", alignItems: "center", gap: 7, marginTop: 4, fontSize: 14, fontWeight: 600 }}>
                        {listing.price}
                        <Badge tone="neutral" style={{ background: C.muted, borderColor: "transparent" }}>In stock</Badge>
                        <Badge tone="neutral">Same product</Badge>
                      </div>
                    </div>
                  </div>
                );
              })}
              <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 6, opacity: tween(t, RESULTS + 0.4, 0.4, 0, 1) }}>
                <Button icon={Eye} press={click(t, WATCH)}>
                  Watch 3 shops
                </Button>
              </div>
            </div>
          </div>
          <Pointer x={240 + toSearch * 130 - toWatch * 5} y={190 - toSearch * 120 + toWatch * 357} press={click(t, SEARCH) + click(t, WATCH)} />
        </Panel>
      </MockArea>
    </>
  );
}
