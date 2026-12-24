import type { ReactNode } from "react";
import { DAY, EXAMPLE_CHANGES } from "../exampleHistory";
import { alpha, C, DEMO, PRICE } from "../theme";
import { ItemsTab } from "../ui/ItemsTab";
import { Screen } from "../ui/kit";
import { Matches } from "../ui/MonitorPage";
import { NewMonitorSheet } from "../ui/NewMonitorSheet";
import { PriceAlerts } from "../ui/PriceAlerts";
import { PriceHistory } from "../ui/PriceHistory";
import { ShopPicker, WatchBar } from "../ui/ShopPicker";
import { SignOff } from "../ui/SignOff";
import { EXAMPLE } from "../ui/SmallPrint";
import { TargetAlert } from "../ui/TargetAlert";
import { At, Headline, Print, Slide } from "./Slide";

/** Every picture in the Product Hunt gallery is this size. */
export const GALLERY = { width: 1270, height: 760 };

const NOW = (EXAMPLE_CHANGES.at(-1)?.at ?? 0) + DAY / 2;
const Chart = () => <PriceHistory changes={EXAMPLE_CHANGES} target={PRICE.target} now={NOW} />;

function Page({ children }: { children: ReactNode }) {
  return (
    <Slide>
      {children}
      <SignOff size={50} style={{ position: "absolute", left: 64, bottom: 44 }} />
      <Print style={{ left: 308, bottom: 57, fontSize: 19 }}>{EXAMPLE}</Print>
    </Slide>
  );
}

export function WhatItIs() {
  return (
    <Page>
      <Headline style={{ left: 64, top: 64, width: 500 }} size={68} lines={["Price and", "stock alerts", "for shop pages"]} note="Paste a link and say what you want. PageAlert tells you when the price drops or it is back in stock." />
      <At left={626} top={-1} width={600} zoom={1.4}>
        <Screen width={428} height={600} zoom={1} padding={16} gap={24} style={{ borderRadius: 0, boxShadow: `0 0 0 1px ${C.border}` }}>
          <Matches matched price={PRICE.new} narrow />
          <Chart />
        </Screen>
      </At>
      <At left={64} top={462} width={536} zoom={1.42}>
        <TargetAlert />
      </At>
    </Page>
  );
}

export function PlainEnglish() {
  return (
    <Page>
      <Headline style={{ left: 64, top: 200, width: 430 }} size={76} lines={["Say it in", "plain English"]} note="No filters to set up. Type what you want and the most you would pay." />
      <div style={{ position: "absolute", left: 566, top: 37 }}>
        <NewMonitorSheet height={490} zoom={1.4} scroll={230} name={DEMO.name} url={DEMO.url} prompt={DEMO.prompt} focus="prompt" />
      </div>
    </Page>
  );
}

export function RuledOut() {
  return (
    <Page>
      <Headline style={{ left: 64, top: 40 }} size={66} lines={["See what it read, and why it said no"]} />
      <At left={64} top={142} width={1142} zoom={1.25}>
        <ItemsTab />
      </At>
    </Page>
  );
}

export function TargetPrice() {
  return (
    <Page>
      <Headline style={{ left: 64, top: 64 }} size={72} lines={["Set your price.", "Get the alert."]} />
      <At left={64} top={300} width={500} zoom={1.62}>
        <div style={{ padding: 16, borderRadius: 16.8, background: C.card, boxShadow: `0 0 0 1px ${alpha(C.foreground, 10)}` }}>
          <PriceAlerts />
        </div>
      </At>
      <At left={612} top={64} width={594} zoom={1.45}>
        <Chart />
      </At>
      <At left={612} top={424} width={594} zoom={1.7}>
        <TargetAlert />
      </At>
    </Page>
  );
}

export function FindProduct() {
  return (
    <Page>
      <Headline style={{ left: 64, top: 170, width: 440 }} size={74} lines={["The same item,", "across shops"]} note="Type a product name. PageAlert finds shops that sell it, and you pick which ones to watch. In beta." />
      <div style={{ position: "absolute", left: 632, top: 36 }}>
        <Screen width={414} height={484} zoom={1.42} padding={24} footer={<WatchBar ticked={3} />}>
          <ShopPicker ticked={3} />
        </Screen>
      </div>
    </Page>
  );
}
