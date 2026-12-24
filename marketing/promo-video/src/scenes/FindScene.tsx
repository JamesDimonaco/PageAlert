import { LoaderCircle, Search } from "lucide-react";
import { Captions } from "../ui/Captions";
import { Button, Caret, Field, Input, Pointer, Screen, Select } from "../ui/kit";
import { MockArea } from "../ui/MockArea";
import { SheetTop } from "../ui/SheetTop";
import { LISTINGS, ShopPicker, WatchBar } from "../ui/ShopPicker";
import { click, ease, tween, typed, useTime, useVertical } from "../motion";
import { alpha, C, DEMO } from "../theme";

export const FIND_SECONDS = 5.9;

const SEARCH = 1.25;
const RESULTS = 1.95;
const TICK = 3.4;
const WATCH = 4.75;

/** The "Find a product" tab of the "New monitor" sheet, from find-product-tab.tsx and watch-product.tsx. */
export function FindScene() {
  const t = useTime();
  const vertical = useVertical();
  const height = vertical ? 600 : 490;
  const enter = tween(t, 0, 0.7, 1, 0);
  const leave = tween(t, FIND_SECONDS - 0.45, 0.45, 0, 1, ease.exit);
  const toSearch = tween(t, SEARCH - 0.55, 0.45, 0, 1, ease.move);
  const toTick = tween(t, TICK - 0.6, 0.5, 0, 1, ease.move);
  const toWatch = tween(t, WATCH - 0.7, 0.6, 0, 1, ease.move);
  const searching = t > SEARCH && t < RESULTS;
  const found = t >= RESULTS;
  // The app ticks the two closest matches itself.
  const ticked = t >= TICK ? 3 : 2;

  return (
    <>
      <Captions
        items={[
          { from: 0.1, to: 1.85, lines: ["Not sure", "which shop?"] },
          { from: 1.95, to: 5.6, lines: ["Search many", "at once."], note: "Pick the ones to watch. PageAlert checks them all." },
        ]}
      />
      <MockArea>
        <Screen
          width={480}
          height={height}
          zoom={1.94}
          padding={24}
          scroll={tween(t, RESULTS + 0.35, 0.7, 0, 262, ease.move)}
          style={{ transform: `translateY(${enter * 70 - leave * 60}px)`, opacity: (1 - enter) * (1 - leave) }}
          footer={found && <WatchBar ticked={ticked} press={click(t, WATCH)} />}
          overlay={
            <Pointer
              x={300 + toSearch * 100 - toTick * 354 + toWatch * 350}
              y={330 - toSearch * 150 + toTick * 172 + toWatch * (height - 380)}
              press={click(t, SEARCH) + click(t, TICK) + click(t, WATCH)}
            />
          }
        >
          <SheetTop tab="find" />
          <Field label="Product name">
            <div style={{ display: "flex", gap: 8 }}>
              <Input focused={t < SEARCH} style={{ flex: 1 }}>
                {typed(DEMO.name, t, 0.3, 0.55)}
                {t < SEARCH && <Caret on />}
              </Input>
              <Button press={click(t, SEARCH)}>
                {searching ? <LoaderCircle size={16} style={{ transform: `rotate(${t * 400}deg)` }} /> : <Search size={16} />}
                {searching ? "Searching…" : "Search"}
              </Button>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: C.mutedForeground }}>
              Shops in
              <Select width={180} fontSize={12}>United Kingdom</Select>
              <span style={{ marginLeft: "auto" }}>{found ? 4 : 5} of 5 searches left today</span>
            </div>
          </Field>
          {searching && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                <LoaderCircle size={16} color={C.primary} style={{ transform: `rotate(${t * 400}deg)` }} /> Searching shops…
              </div>
              {LISTINGS.map(({ site }) => (
                <div key={site} style={{ height: 80, borderRadius: 12, border: `1px solid ${C.border}`, background: alpha(C.foreground, 15) }} />
              ))}
            </div>
          )}
          {found && (
            <div>
              <ShopPicker ticked={ticked} />
              <div style={{ marginTop: 24, height: 160, fontSize: 18, lineHeight: "28px", fontWeight: 600 }}>2. Choose your alerts</div>
            </div>
          )}
        </Screen>
      </MockArea>
    </>
  );
}
