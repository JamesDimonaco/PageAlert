import { Gauge, List, LoaderCircle, Radar, TrendingDown } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { C } from "../theme";
import { ChannelChips } from "./ChannelChips";
import { Button, Chip, Field, Input, Screen, Select, Textarea } from "./kit";
import { SheetTop } from "./SheetTop";

interface NewMonitorSheetProps {
  height: number;
  zoom: number;
  scroll: number;
  name: ReactNode;
  url: ReactNode;
  prompt: ReactNode;
  focus?: "name" | "url" | "prompt";
  /** How far the "Scan page" button is pushed in. */
  press?: number;
  /** The spinner's angle once the scan has started. */
  spin?: number;
  overlay?: ReactNode;
  style?: CSSProperties;
}

/** The "New monitor" sheet from create-monitor-sheet.tsx. */
export function NewMonitorSheet({ height, zoom, scroll, name, url, prompt, focus, press, spin, overlay, style }: NewMonitorSheetProps) {
  return (
    <Screen
      width={480}
      height={height}
      zoom={zoom}
      padding={24}
      scroll={scroll}
      style={style}
      overlay={overlay}
      footer={
        <>
          <Button variant="ghost" style={{ marginLeft: "auto" }}>Cancel</Button>
          <Button press={press}>
            {spin === undefined ? <Radar size={16} /> : <LoaderCircle size={16} style={{ transform: `rotate(${spin}deg)` }} />}
            Scan page
          </Button>
        </>
      }
    >
      <SheetTop tab="url" />
      <Field label="Name">
        <Input focused={focus === "name"}>{name}</Input>
      </Field>
      <Field label="URL to monitor">
        <Input focused={focus === "url"}>{url}</Input>
      </Field>
      <Field label="What are you watching?">
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <Chip icon={Gauge} height={32}>Watch a value</Chip>
          <Chip icon={List} height={32}>Watch a list</Chip>
          <Chip icon={TrendingDown} height={32}>Track a price</Chip>
        </div>
      </Field>
      <Field label="What are you looking for?">
        <Textarea focused={focus === "prompt"}>{prompt}</Textarea>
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
  );
}
