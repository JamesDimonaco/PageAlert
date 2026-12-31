"use client";

import { useQuery } from "convex/react";
import { isDocBooking } from "@prowl/shared";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { dayAndTime } from "@/lib/time";
import { cn } from "@/lib/utils";

/** The page as the last check saw it, or what was there instead when it could not be read. */
export function Picture({ monitorId, url, failing, now }: { monitorId: Id<"monitors">; url: string; failing: boolean; now: number }) {
  const picture = useQuery(api.pictures.latest, { monitorId });
  // Once the page reads again, what blocked it is old news.
  if (!picture || (picture.failed && !failing)) return null;
  const drawn = isDocBooking(url) && !picture.failed;
  const title = picture.failed ? "What we saw instead" : failing ? "The page when we last read it" : "What we saw";
  const when = dayAndTime(picture.at, now);
  return (
    <section aria-label={title}>
      <h2 className="section-title mb-3">{title}</h2>
      <a
        href={picture.url}
        target="_blank"
        rel="noopener noreferrer"
        className="block max-w-xl overflow-hidden rounded-xl border border-border bg-white"
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- a one-off file on Convex's own CDN */}
        <img
          src={picture.url}
          alt={drawn ? "Calendar of open and full nights" : "Screenshot of the page"}
          className={cn("w-full", !drawn && "aspect-[8/5] object-cover object-top")}
        />
      </a>
      <p className="mt-2 text-xs text-muted-foreground">
        {drawn ? `Drawn from the site's booking data, ${when}.` : `Taken ${when}.`}
        {!failing && ` We ${drawn ? "draw" : "take"} a new one when the page changes.`}
        {!drawn && " Open it to see more."}
      </p>
    </section>
  );
}
