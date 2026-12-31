"use client";

import type { ReactNode } from "react";
import { stockWords, type MatchConditions } from "@prowl/shared";
import { parkReasonOf } from "@/convex/shared";
import { formatPrice, toSafeUrl } from "@/lib/format";
import { dayAndTime, duration } from "@/lib/time";
import { channelList, goneAfter, timelineRows, type TimelineEvent } from "@/lib/timeline";
import { cn } from "@/lib/utils";

/** Items one event names before the rest fold away. */
const ITEMS_NAMED = 3;

const DOT: Record<TimelineEvent["kind"], string> = {
  found: "bg-success",
  in_stock: "bg-success",
  recovered: "bg-success",
  failed: "bg-destructive",
  stopped: "bg-destructive",
  gone: "bg-muted-foreground",
  out_of_stock: "bg-muted-foreground",
  price: "bg-info",
  edited: "bg-muted-foreground",
};

/** What happened on this monitor and when, newest first. Checks with no news fold into a count. */
export function Timeline({
  events,
  windowDays,
  cut,
  createdAt,
  checkCount,
  countedFrom,
  conditions,
  now,
}: {
  events: TimelineEvent[];
  windowDays: number;
  /** There are older events that did not fit. */
  cut: boolean;
  createdAt: number;
  checkCount: number;
  /** The monitor's timelineFrom. */
  countedFrom: number | undefined;
  conditions: MatchConditions;
  now: number;
}) {
  const reachesStart = !cut && createdAt >= now - windowDays * 24 * 60 * 60 * 1000;
  const rows = timelineRows(events, checkCount, { reachesStart, countedFrom });
  return (
    <section aria-label="What happened">
      <h2 className="section-title mb-3">What happened</h2>
      <ol className="ml-1.5 border-l-2 border-border pl-5">
        {rows.map((row, i) =>
          row.type === "quiet" ? (
            <Entry key={i} dot="bg-muted">
              <p className="text-sm text-muted-foreground">
                {row.checks.toLocaleString("en-GB")} check{row.checks === 1 ? "" : "s"}, nothing new
              </p>
            </Entry>
          ) : (
            <Entry key={row.event._id} dot={DOT[row.event.kind]}>
              <EventText event={row.event} events={events} conditions={conditions} now={now} />
            </Entry>
          ),
        )}
        {reachesStart ? (
          <Entry dot="bg-muted-foreground">
            <p className="text-sm font-medium">You started this monitor</p>
            <When>{dayAndTime(createdAt, now)}</When>
          </Entry>
        ) : (
          <Entry dot="bg-muted">
            <p className="text-sm text-muted-foreground">
              {cut ? `Only the newest ${events.length} show here.` : events.length === 0 ? `Nothing recorded in the last ${windowDays} days.` : `Your plan shows the last ${windowDays} days.`}
            </p>
          </Entry>
        )}
      </ol>
    </section>
  );
}

function Entry({ dot, children }: { dot: string; children: ReactNode }) {
  return (
    <li className="relative pb-5 last:pb-0">
      <span className={cn("absolute top-1.5 -left-[26px] h-2.5 w-2.5 rounded-full ring-4 ring-background", dot)} aria-hidden="true" />
      {children}
    </li>
  );
}

function When({ children }: { children: ReactNode }) {
  return <p className="mt-0.5 text-xs text-muted-foreground first-letter:uppercase">{children}</p>;
}

function EventText({ event, events, conditions, now }: { event: TimelineEvent; events: TimelineEvent[]; conditions: MatchConditions; now: number }) {
  const words = stockWords(conditions);
  const items = event.items ?? [];
  const count = event.total ?? items.length;
  const one = count === 1 ? items[0]! : null;
  const noun = conditions.booking ? "openings" : "matches";
  const stayed = event.kind === "gone" ? goneAfter(events, event) : undefined;
  const prices = event.prices ?? [];
  const dropped = prices.every((change) => change.change < 0);

  const title = {
    found: one ? <>Found: <ItemName item={one} /></> : `Found ${count} ${noun}`,
    gone: one ? `Gone: ${one.title}` : `${count} ${noun} gone`,
    price: (event.total ?? prices.length) === 1 ? `Price ${dropped ? "dropped" : "went up"}: ${prices[0]?.title}` : `${event.total ?? prices.length} prices changed`,
    in_stock: conditions.booking ? "Available again" : "Back in stock",
    out_of_stock: words.no,
    failed: "We couldn't read the page",
    stopped: "Checks stopped",
    recovered: "We can read the page again",
    edited: "You changed what to look for",
  }[event.kind];

  return (
    <>
      <p className="text-sm font-medium break-words">{title}</p>
      {!one && <Named rows={items.map((item) => <ItemName key={item.key} item={item} />)} total={count} />}
      {prices.length > 0 && (
        <Named
          rows={prices.map((change) => (
            <span key={change.title} className="tabular-nums">
              {prices.length > 1 && `${change.title}: `}
              {money(change.oldPrice, change.currency)} to {money(change.newPrice, change.currency)}
            </span>
          ))}
          total={event.total ?? prices.length}
        />
      )}
      {event.note && <p className="mt-0.5 text-sm text-muted-foreground break-words">{event.kind === "stopped" ? parkReasonOf(event.note) : event.note}</p>}
      <When>
        {[
          dayAndTime(event.at, now),
          stayed !== undefined && `it was there for ${duration(stayed)}`,
          event.told && `we told you by ${channelList(event.told)}`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </When>
    </>
  );
}

/** A price with no known currency shows the number alone, not dollars. */
function money(amount: number, currency: string | undefined): string | null {
  return currency ? formatPrice(amount, currency) : amount.toLocaleString("en-GB");
}

function ItemName({ item }: { item: NonNullable<TimelineEvent["items"]>[number] }) {
  const url = toSafeUrl(item.url);
  const price = item.price !== undefined ? `, ${money(item.price, item.currency)}` : "";
  return url ? (
    <a href={url} target="_blank" rel="noopener noreferrer" className="hover:underline">
      {item.title}{price}
    </a>
  ) : (
    <>{item.title}{price}</>
  );
}

function Named({ rows, total }: { rows: ReactNode[]; total: number }) {
  if (rows.length === 0) return null;
  const list = (part: ReactNode[]) => (
    <ul className="mt-0.5 space-y-0.5 text-sm text-muted-foreground">
      {part.map((row, i) => <li key={i} className="break-words">{row}</li>)}
    </ul>
  );
  const rest = rows.slice(ITEMS_NAMED);
  return (
    <>
      {list(rows.slice(0, ITEMS_NAMED))}
      {rest.length > 0 && (
        <details className="text-sm">
          <summary className="mt-0.5 cursor-pointer text-muted-foreground hover:text-foreground">{total - ITEMS_NAMED} more</summary>
          {list(rest)}
          {total > rows.length && <p className="mt-0.5 text-muted-foreground">and {total - rows.length} we did not keep</p>}
        </details>
      )}
    </>
  );
}
