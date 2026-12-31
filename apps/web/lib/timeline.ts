import type { Doc } from "@/convex/_generated/dataModel";

export type TimelineEvent = Pick<Doc<"monitorEvents">, "kind" | "at" | "checkCount" | "items" | "prices" | "total" | "note" | "told">;

export type TimelineRow = { type: "event"; event: TimelineEvent } | { type: "quiet"; checks: number };

/** Kinds no successful check brings: the owner's own edit, and checks that failed. */
const NOT_A_CHECK = new Set<TimelineEvent["kind"]>(["edited", "failed", "stopped"]);

/**
 * Events newest first, with the checks between them folded into one row.
 * `checkCount` is the monitor's count now. `reachesStart` is false when older
 * events exist past what the plan shows, so nothing is claimed about those.
 */
export function timelineRows(events: TimelineEvent[], checkCount: number, reachesStart: boolean): TimelineRow[] {
  const rows: TimelineRow[] = [];
  const quiet = (newer: number | undefined, older: number | undefined) => {
    if (newer !== undefined && older !== undefined && newer > older) rows.push({ type: "quiet", checks: newer - older });
  };
  // Checks made before the event last pushed, its own left out.
  let before: number | undefined = checkCount;
  for (const event of events) {
    quiet(before, event.checkCount);
    rows.push({ type: "event", event });
    before = event.checkCount === undefined || NOT_A_CHECK.has(event.kind) ? event.checkCount : event.checkCount - 1;
  }
  if (reachesStart) quiet(before, 0);
  return rows;
}

/** When a match was last found, by its key. Events are newest first. */
export function foundAt(events: TimelineEvent[], key: string): number | undefined {
  return events.find((event) => event.kind === "found" && event.items?.some((item) => item.key === key))?.at;
}

/** How long the one match in a "gone" event had been there. */
export function goneAfter(events: TimelineEvent[], gone: TimelineEvent): number | undefined {
  const [item, ...others] = gone.items ?? [];
  if (!item || others.length > 0) return undefined;
  const found = foundAt(events.filter((event) => event.at < gone.at), item.key);
  return found === undefined ? undefined : gone.at - found;
}

export const CHANNEL_NAMES: Record<string, string> = { email: "email", push: "browser", telegram: "Telegram", discord: "Discord", sms: "text" };

/** "email, browser and Telegram" */
export function channelList(channels: string[]): string {
  const names = channels.map((channel) => CHANNEL_NAMES[channel] ?? channel);
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
