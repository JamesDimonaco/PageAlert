"use client";

import { useState } from "react";
import { ExternalLink, RotateCw, TrendingDown, TrendingUp } from "lucide-react";
import { itemIdentity, matchConfidence, MATCH_CONFIDENCE_LABEL, type ExtractedItem, type PriceChange } from "@prowl/shared";
import { Button, buttonVariants } from "@/components/ui/button";
import { matchKey } from "@/convex/shared";
import { formatPrice, toSafeUrl } from "@/lib/format";
import { dayAndTime, timeUntil } from "@/lib/time";
import { foundAt, type TimelineEvent } from "@/lib/timeline";
import { cn } from "@/lib/utils";

const ROWS_SHOWN = 8;

export type Scores = Record<string, { matchScore: number; matchReason: string }>;

interface LatestProps {
  matches: ExtractedItem[];
  /** Everything on the page, matching or not. */
  totalItems: number;
  booking: boolean;
  scores: Scores;
  events: TimelineEvent[];
  status: string;
  /** The last check failed, so what matched is only what was there before it. */
  failing: boolean;
  nextCheckAt?: number;
  displayInterval: string;
  now: number;
  onRescan: () => void;
}

const titleOf = (item: ExtractedItem) => String(item.title ?? item.name ?? "Item");

/** The newest news first: what matches now and when it turned up, or that nothing does yet. */
export function Latest(props: LatestProps) {
  const { matches, events, booking, status, failing, now } = props;
  const [showAll, setShowAll] = useState(false);
  if (matches.length === 0) return <NothingYet {...props} />;

  const dated = matches
    .map((item) => ({ item, found: foundAt(events, matchKey(item)) }))
    .sort((a, b) => (b.found ?? 0) - (a.found ?? 0));
  const [newest, ...others] = dated;
  const shown = showAll ? others : others.slice(0, ROWS_SHOWN);
  const live = status === "active" && !failing;
  const url = toSafeUrl(newest!.item.url);
  const word = booking ? "Available" : "Matching";

  return (
    <section aria-label="Latest" className={cn("overflow-hidden rounded-xl border border-l-4 border-border bg-card", live ? "border-l-success" : "border-l-warning")}>
      <div className="p-4 sm:p-5">
        <p className={cn("text-sm font-semibold", live ? "text-success" : "text-warning")}>
          {live ? `${word} now` : `${word} when we last looked`}
        </p>
        <h2 className="mt-1 text-lg font-semibold leading-snug">{titleOf(newest!.item)}</h2>
        <Price item={newest!.item} events={events} className="mt-1" />
        <Verdict item={newest!.item} scores={props.scores} />
        {newest!.found !== undefined && <p className="mt-1 text-sm text-muted-foreground">Found {dayAndTime(newest!.found, now)}</p>}
        {url && (
          <a href={url} target="_blank" rel="noopener noreferrer" className={cn(buttonVariants(), "mt-4 gap-1.5 max-sm:h-11 max-sm:w-full")}>
            {booking ? "Go and book" : "Open it"} <ExternalLink className="h-4 w-4" />
          </a>
        )}
      </div>

      {others.length > 0 && (
        <div className="divide-y divide-border border-t border-border">
          <p className="px-4 py-2 text-xs font-medium text-muted-foreground sm:px-5">
            {others.length} more {booking ? "available" : others.length === 1 ? "match" : "matches"}
          </p>
          {shown.map(({ item, found }, i) => (
            <MatchRow key={`${matchKey(item)}-${i}`} item={item} found={found} events={events} scores={props.scores} now={now} />
          ))}
          {shown.length < others.length && (
            <Button variant="ghost" size="sm" className="m-2" onClick={() => setShowAll(true)}>
              Show {others.length - shown.length} more
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

function MatchRow({ item, found, events, scores, now }: { item: ExtractedItem; found?: number; events: TimelineEvent[]; scores: Scores; now: number }) {
  const url = toSafeUrl(item.url);
  const Row = url ? "a" : "div";
  return (
    <Row
      {...(url ? { href: url, target: "_blank", rel: "noopener noreferrer" } : {})}
      className={cn(
        "flex items-center justify-between gap-3 px-4 py-3 sm:px-5",
        url && "transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-none",
      )}
    >
      <div className="min-w-0">
        <p className="text-sm font-medium leading-snug line-clamp-2">{titleOf(item)}</p>
        <Price item={item} events={events} className="mt-0.5" />
        <Verdict item={item} scores={scores} />
        {found !== undefined && <p className="mt-0.5 text-xs text-muted-foreground">Found {dayAndTime(found, now)}</p>}
      </div>
      {url && <ExternalLink className="h-4 w-4 shrink-0 text-muted-foreground" />}
    </Row>
  );
}

function Verdict({ item, scores }: { item: ExtractedItem; scores: Scores }) {
  const judged = scores[itemIdentity(item)];
  if (!judged) return null;
  const text = [MATCH_CONFIDENCE_LABEL[matchConfidence(judged.matchScore)], judged.matchReason].filter(Boolean).join(" · ");
  return <p className="mt-0.5 text-xs text-muted-foreground line-clamp-2" title={judged.matchReason}>{text}</p>;
}

function Price({ item, events, className }: { item: ExtractedItem; events: TimelineEvent[]; className?: string }) {
  const price = formatPrice(item.price, item.currency);
  if (!price) return null;
  const title = titleOf(item);
  // Only a change that landed on the price shown now, so a stale one never appears.
  const change: PriceChange | undefined = events
    .flatMap((event) => event.prices ?? [])
    .find((c) => c.title === title);
  const was = formatPrice(item.originalPrice, item.currency);
  const Icon = change && change.change < 0 ? TrendingDown : TrendingUp;
  return (
    <p className={cn("flex flex-wrap items-baseline gap-x-2 tabular-nums", className)}>
      <span className="text-base font-semibold">{price}</span>
      {change && change.newPrice === item.price ? (
        <span className={cn("inline-flex items-center gap-1 text-xs", change.change < 0 ? "text-success" : "text-destructive")}>
          <Icon className="h-3 w-3" />
          {Math.abs(change.changePercent)}% <s className="text-muted-foreground">{formatPrice(change.oldPrice, item.currency)}</s>
        </span>
      ) : was && was !== price ? (
        <s className="text-xs text-muted-foreground">{was}</s>
      ) : null}
    </p>
  );
}

function NothingYet({ totalItems, booking, events, status, failing, nextCheckAt, displayInterval, now, onRescan }: LatestProps) {
  if (status === "scanning") {
    return (
      <Panel title="Reading the page now">
        <p>What we find shows here in about a minute.</p>
      </Panel>
    );
  }
  // Never read. The banner above says why, and "nothing matches" would be a guess.
  if (totalItems === 0 && failing) return null;
  if (totalItems === 0) {
    return (
      <Panel title="We found nothing to read">
        <p>The page loaded, but we saw nothing on it to compare. Check the link opens the right page, or scan it again.</p>
        <Button variant="outline" size="sm" className="mt-3 gap-1.5" onClick={onRescan}>
          <RotateCw className="h-3.5 w-3.5" /> Rescan
        </Button>
      </Panel>
    );
  }
  const next = timeUntil(nextCheckAt);
  const last = events.find((event) => event.kind === "gone");
  return (
    <Panel title={booking ? "Nothing available yet" : "Nothing matches yet"}>
      {status === "active" && !failing && (
        <p>
          We look {displayInterval.toLowerCase()}{next ? `, next ${next}` : ""}. We tell you as soon as {booking ? "something opens up" : "something matches"}.
        </p>
      )}
      {last && (
        <p className="mt-1">
          Last one: {last.items![0]!.title}. It went {dayAndTime(last.at, now)}.
        </p>
      )}
    </Panel>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label="Latest" className="rounded-xl border border-l-4 border-border border-l-muted-foreground/40 bg-card p-4 sm:p-5">
      <h2 className="text-lg font-semibold">{title}</h2>
      <div className="mt-1 text-sm text-muted-foreground">{children}</div>
    </section>
  );
}
