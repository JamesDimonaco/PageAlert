import { Check, Mail, Radar } from "lucide-react";
import {
  STORY_CHECKS,
  STORY_HOST,
  STORY_ITEMS,
  STORY_MINUTES,
  STORY_MONITOR_NAME,
  STORY_PROMPT,
  STORY_SHOP,
  checkedPrice,
  itemPrice,
  ruledOut,
  storyClock,
  storyStatus,
  type StoryFrame,
  type StoryItem,
} from "@/lib/story";
import { cn } from "@/lib/utils";

/**
 * A made-up shop with PageAlert working on top of it. The shop keeps its own
 * light look in both themes, because it stands for somebody else's site. It is
 * a picture of the captions, so screen readers skip it.
 */
export function StoryStage({ frame }: { frame: StoryFrame }) {
  return (
    <div
      aria-hidden
      className="relative flex h-[min(25rem,58svh)] w-full flex-col select-none lg:h-[min(38rem,calc(100svh-7rem))] still:h-100 still:lg:h-140"
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-white text-zinc-900 shadow-lg shadow-black/10">
        <div className="flex shrink-0 items-center justify-between gap-3 bg-zinc-200 px-3 py-1.5 text-[11px] text-zinc-600 lg:py-2 lg:text-xs">
          <span className="truncate rounded-md bg-white px-2.5 py-0.5">{STORY_HOST}/graphics-cards</span>
          {/* COPY: label that marks the shop as made up */}
          <span className="shrink-0">Demo shop</span>
        </div>
        <div className="flex shrink-0 items-baseline justify-between bg-amber-300 px-3 py-1.5 lg:px-4 lg:py-2.5">
          <span className="text-sm font-extrabold tracking-tight lg:text-lg">{STORY_SHOP}</span>
          {/* COPY: demo shop menu */}
          <span className="text-[11px] font-medium lg:text-xs">Graphics cards</span>
        </div>
        <ul className="grid min-h-0 flex-1 grid-rows-6 gap-px bg-zinc-200 pb-3 lg:grid-cols-3 lg:grid-rows-2">
          {STORY_ITEMS.map((item, i) => (
            <Listing key={item.title} item={item} index={i} frame={frame} />
          ))}
        </ul>
      </div>

      <Phone shown={frame.alerted} />
      <MonitorPanel frame={frame} />
    </div>
  );
}

function Listing({ item, index, frame }: { item: StoryItem; index: number; frame: StoryFrame }) {
  const price = itemPrice(item, frame.minute);
  const judged = index < frame.read;
  // The verdict stands until the next check, even after the shop changes a price.
  const reason = judged ? ruledOut(item, checkedPrice(item, Math.max(1, frame.checks))) : null;
  const matched = judged && reason === null;
  const newMatch = matched && item.priceChanges !== undefined;
  const faded = cn("transition-opacity duration-300", reason && "opacity-35");

  return (
    <li
      className={cn(
        "relative flex min-h-0 items-center gap-2 bg-white px-3 inset-ring-0 inset-ring-transparent transition-[background-color,box-shadow] duration-300 lg:flex-col lg:items-stretch lg:justify-end lg:gap-0 lg:p-3",
        index === frame.reading && "bg-blue-50 inset-ring-2 inset-ring-blue-500",
        matched && "bg-emerald-50 inset-ring-2 inset-ring-emerald-600",
      )}
    >
      <div className={cn("w-10 shrink-0 lg:flex lg:min-h-0 lg:w-full lg:flex-1 lg:items-center lg:justify-center lg:pt-5", faded)}>
        <GraphicsCard fans={item.fans} colour={item.colour} spinning={newMatch} />
      </div>
      <span className={cn("min-w-0 flex-1 truncate text-xs font-medium lg:flex-none lg:text-sm", faded)}>{item.title}</span>
      {judged && (
        <span
          className={cn(
            "flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold lg:absolute lg:top-2 lg:left-2",
            matched ? "bg-emerald-700 text-white" : "bg-zinc-200 text-zinc-700",
          )}
        >
          {matched && <Check className="size-3" strokeWidth={3} />}
          {/* COPY: tag on a matching listing */}
          {reason ?? (newMatch ? "New match" : "Match")}
        </span>
      )}
      <div className={cn("w-12 shrink-0 text-right leading-none lg:flex lg:w-full lg:items-baseline lg:gap-1.5 lg:text-left", faded)}>
        <span className="block text-sm/none font-bold tabular-nums lg:text-lg">£{price.toLocaleString("en-GB")}</span>
        {price < item.price ? (
          <s className="block text-[10px] text-zinc-500 tabular-nums lg:text-xs">£{item.price}</s>
        ) : (
          // COPY: stock text on demo listings
          <span className={cn("block text-[10px] lg:text-xs", item.inStock ? "text-emerald-700" : "text-red-700")}>
            {item.inStock ? "In stock" : "Sold out"}
          </span>
        )}
      </div>
    </li>
  );
}

const FAN_BLADES = [0, 51, 103, 154, 206, 257, 309];

function GraphicsCard({ fans, colour, spinning }: { fans: 1 | 2 | 3; colour: string; spinning: boolean }) {
  const width = fans * 34 + 10;
  return (
    <svg viewBox="0 0 112 46" className="block w-full max-w-36">
      <g transform={`translate(${(112 - width) / 2} 0)`}>
        <rect x="6" y="38" width={width * 0.5} height="6" fill="#ca8a04" />
        <rect width={width} height="40" rx="5" fill={colour} />
        {Array.from({ length: fans }, (_, fan) => (
          <g key={fan} transform={`translate(${22 + fan * 34} 20)`}>
            <circle r="15" fill="#18181b" />
            <g className={cn(spinning && "animate-spin motion-reduce:animate-none")}>
              {FAN_BLADES.map((angle) => (
                <path key={angle} d="M0 -3 Q7 -6 5 -13 Q-1 -14 -2 -3Z" fill="#71717a" transform={`rotate(${angle})`} />
              ))}
            </g>
            <circle r="4" fill="#a1a1aa" />
          </g>
        ))}
      </g>
    </svg>
  );
}

function MonitorPanel({ frame }: { frame: StoryFrame }) {
  const typing = frame.typed < STORY_PROMPT.length;
  return (
    <div className="relative z-10 mx-2 -mt-3 rounded-xl border bg-card p-3 shadow-xl shadow-black/15 lg:mx-8 lg:p-4">
      <p className="flex items-center gap-2 text-sm font-medium lg:gap-3 lg:text-lg">
        <Radar className="size-4 shrink-0 text-primary lg:size-5" />
        <span className="truncate">
          {STORY_PROMPT.slice(0, frame.typed)}
          {typing && <span className="-mr-0.5 inline-block h-[1em] w-0.5 animate-pulse bg-primary align-[-0.125em]" />}
          {/* COPY: placeholder before the prompt is typed */}
          {frame.typed === 0 && <span className="ml-1.5 text-muted-foreground">What are you looking for?</span>}
        </span>
      </p>
      <div className="relative mt-3 h-1 rounded-full bg-muted-foreground/25">
        <div
          className="absolute inset-0 origin-left rounded-full bg-primary"
          style={{ transform: `scaleX(${frame.minute / STORY_MINUTES})` }}
        />
        {Array.from({ length: STORY_CHECKS }, (_, i) => (
          <span
            key={i}
            className={cn(
              "absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card transition-colors",
              i >= frame.checks ? "bg-muted-foreground/60" : i === STORY_CHECKS - 1 ? "bg-success" : "bg-primary",
            )}
            style={{ left: `${(i / (STORY_CHECKS - 1)) * 100}%` }}
          />
        ))}
      </div>
      <p className="mt-2.5 flex justify-between gap-3 text-xs text-muted-foreground lg:text-sm">
        <span className="shrink-0 font-medium text-foreground tabular-nums">{storyClock(frame.minute)}</span>
        <span className={cn("truncate", frame.checks === STORY_CHECKS && "font-medium text-success")}>{storyStatus(frame)}</span>
      </p>
    </div>
  );
}

/** Both messages use the wording of the real push and email in convex/scheduler.ts and convex/emails.ts. */
function Phone({ shown }: { shown: boolean }) {
  return (
    <div
      className={cn(
        "absolute right-4 bottom-14 h-[47%] w-66 rounded-t-3xl border-4 border-b-0 border-zinc-700 bg-[oklch(0.3_0.09_265)] px-2 pt-2 text-white shadow-2xl shadow-black/40 transition-[transform,opacity] duration-500 ease-out lg:right-11 lg:bottom-20 lg:h-[68%] lg:w-64 lg:rounded-t-4xl lg:px-2.5 lg:pt-6",
        shown ? "translate-y-0 opacity-100" : "translate-y-16 opacity-0",
      )}
    >
      <div className="flex items-baseline justify-center gap-2 lg:flex-col lg:items-center">
        <p className="text-lg leading-none font-semibold tabular-nums lg:text-5xl">09:00</p>
        {/* COPY: day on the demo phone */}
        <p className="text-xs lg:text-sm">Tuesday</p>
      </div>
      <div className="mt-2 space-y-1.5 lg:mt-6 lg:space-y-2">
        <Notification
          icon={<Radar className="size-4" />}
          title={`${STORY_MONITOR_NAME} — 1 new match`}
          body={`1 new match out of ${STORY_ITEMS.length} items on ${STORY_HOST}.`}
        />
        <Notification
          icon={<Mail className="size-4" />}
          title={`Match found: ${STORY_MONITOR_NAME}`}
          body={`Your monitor found 1 new match out of ${STORY_ITEMS.length} items on ${STORY_HOST}.`}
        />
      </div>
    </div>
  );
}

function Notification({ icon, title, body }: { icon: React.ReactNode; title: string; body: string }) {
  return (
    <div className="flex gap-2 rounded-xl bg-white/95 p-2 text-zinc-900 lg:p-2.5">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-blue-600 text-white">{icon}</span>
      <div className="min-w-0 text-[11px] leading-snug lg:text-xs">
        <p className="truncate font-semibold lg:whitespace-normal">{title}</p>
        <p className="line-clamp-1 text-zinc-600 lg:line-clamp-2">{body}</p>
      </div>
    </div>
  );
}
