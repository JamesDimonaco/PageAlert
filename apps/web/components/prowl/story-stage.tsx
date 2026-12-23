import { applyMatchConditions } from "@prowl/shared";
import { Bell, Clock, LayoutDashboard, List, History, Mail, Radar } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import {
  STORY_CHECK_HOURS,
  STORY_CHECKS,
  STORY_CONDITIONS,
  STORY_HOST,
  STORY_ITEMS,
  STORY_MINUTES,
  STORY_MONITOR_NAME,
  STORY_PROMPT,
  STORY_SHOP,
  STORY_URL,
  checkedAgo,
  pageAt,
  pounds,
  storyClock,
  type StoryFrame,
  type StoryItem,
} from "@/lib/story";
import { cn } from "@/lib/utils";
import { DemoItemCounts, DemoItemRow } from "./demo-item-row";
import { StatusBadge } from "./status-badge";

/** Fixed, because the rows inside are: a height that followed the screen would cut the last one off. */
export const STAGE_HEIGHT = "h-98 lg:h-152 short:lg:h-132";
const WINDOW = "overflow-hidden rounded-xl border shadow-lg shadow-black/10";
const SCENE = "absolute inset-0 transition-[transform,opacity] ease-out";
/** One scene is gone before the next shows, so the app is never seen on top of the shop. */
const ENTER = "delay-200 duration-500";
const LEAVE = "opacity-0 duration-200";

/**
 * First somebody else's shop with the app's New monitor form under it, then the
 * monitor's own page in the app. PageAlert never draws on the shop, so neither
 * does this. It is a picture of the captions, so screen readers skip it.
 */
export function StoryStage({ frame }: { frame: StoryFrame }) {
  return (
    <div
      aria-hidden
      className={cn("flex w-full flex-col select-none", STAGE_HEIGHT)}
    >
      <div className="relative min-h-0 flex-1">
        {/* The clock is not running yet, so the shop has its space too. */}
        <div className={cn(SCENE, "-bottom-9 flex flex-col gap-3 lg:-bottom-11 lg:gap-5 short:lg:gap-3", frame.opened ? cn(LEAVE, "-translate-y-12") : ENTER)}>
          <Shop />
          <NewMonitorForm frame={frame} />
        </div>
        <div className={cn(SCENE, frame.opened ? ENTER : cn(LEAVE, "translate-y-1/4"))}>
          <MonitorPage frame={frame} />
          <Phone shown={frame.alerted} />
        </div>
      </div>
      <DayClock frame={frame} />
    </div>
  );
}

/** Keeps its own light look in both themes, because it stands for somebody else's site. */
function Shop() {
  return (
    <div className={cn(WINDOW, "flex min-h-0 flex-1 flex-col bg-white text-zinc-900")}>
      <div className="flex shrink-0 items-center justify-between gap-3 bg-zinc-200 px-3 py-1 text-[11px] text-zinc-600 lg:py-1.5 lg:text-xs">
        <span className="truncate rounded-md bg-white px-2.5 py-0.5">{STORY_URL.replace("https://", "")}</span>
        <span className="shrink-0">Demo shop</span>
      </div>
      <div className="flex shrink-0 items-baseline justify-between bg-amber-300 px-3 py-1 lg:px-4 lg:py-2">
        <span className="text-sm font-extrabold tracking-tight lg:text-lg">{STORY_SHOP}</span>
        <span className="text-[11px] font-medium lg:text-xs">Graphics cards</span>
      </div>
      {/* On a phone the second row runs off the bottom, as a long page does. */}
      <ul className="grid min-h-0 flex-1 auto-rows-[5rem] grid-cols-3 gap-px bg-zinc-200 lg:auto-rows-fr">
        {STORY_ITEMS.map((item) => (
          <li key={item.title} className="flex min-h-0 flex-col bg-white p-2 lg:px-3">
            <div className="flex min-h-0 flex-1 items-center justify-center pb-1">
              <GraphicsCard fans={item.fans} colour={item.colour} />
            </div>
            <span className="truncate text-[10px] font-medium lg:text-xs">{item.title}</span>
            <span className="flex flex-wrap items-baseline gap-x-1.5 leading-tight">
              <span className="text-xs font-bold tabular-nums lg:text-sm">{pounds(item.prices[0])}</span>
              <span className={cn("text-[10px] lg:text-xs", item.inStock ? "text-emerald-700" : "text-red-700")}>
                {item.inStock ? "In stock" : "Sold out"}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const FAN_BLADES = [0, 51, 103, 154, 206, 257, 309];

function GraphicsCard({ fans, colour }: Pick<StoryItem, "fans" | "colour">) {
  const width = fans * 34 + 10;
  return (
    <svg viewBox="0 0 112 46" className="block h-full max-w-full">
      <g transform={`translate(${(112 - width) / 2} 0)`}>
        <rect x="6" y="38" width={width * 0.5} height="6" fill="#ca8a04" />
        <rect width={width} height="40" rx="5" fill={colour} />
        {Array.from({ length: fans }, (_, fan) => (
          <g key={fan} transform={`translate(${22 + fan * 34} 20)`}>
            <circle r="15" fill="#18181b" />
            {FAN_BLADES.map((angle) => (
              <path key={angle} d="M0 -3 Q7 -6 5 -13 Q-1 -14 -2 -3Z" fill="#71717a" transform={`rotate(${angle})`} />
            ))}
            <circle r="4" fill="#a1a1aa" />
          </g>
        ))}
      </g>
    </svg>
  );
}

/** The app's form for a new monitor, cut down to the two answers that matter. */
function NewMonitorForm({ frame }: { frame: StoryFrame }) {
  const typing = frame.linked && frame.typed < STORY_PROMPT.length;
  return (
    <div className={cn(WINDOW, "flex shrink-0 flex-col gap-2.5 bg-background p-3 lg:gap-4 lg:p-5 short:lg:gap-2 short:lg:p-3")}>
      <p className="flex items-center gap-2 text-sm font-medium lg:text-base">
        <span className="flex size-6 items-center justify-center rounded-lg bg-primary/10 lg:size-8">
          <Radar className="size-3.5 text-primary lg:size-4" />
        </span>
        New monitor
      </p>
      <Field label="URL to monitor">
        {frame.linked ? (
          <span className="animate-in duration-300 fade-in">{STORY_URL}</span>
        ) : (
          <span className="text-muted-foreground">https://apple.com/shop/refurbished/mac</span>
        )}
      </Field>
      <Field label="What are you looking for?">
        {STORY_PROMPT.slice(0, frame.typed)}
        {typing && <span className="inline-block h-[1em] w-0.5 animate-pulse bg-primary align-[-0.125em]" />}
        {!frame.linked && <span className="text-muted-foreground">e.g. MacBook Pro 14 inch M3 gray under $1500</span>}
      </Field>
      <span className="flex h-8 items-center gap-2 self-end rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground lg:h-9 lg:text-sm">
        <Radar className="size-3.5 lg:size-4" />
        Scan page
      </span>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1 lg:space-y-2 short:lg:space-y-1">
      <p className="text-xs font-medium lg:text-sm">{label}</p>
      <p className="h-8 truncate rounded-lg border border-input px-2.5 text-xs/7.5 lg:h-9 lg:text-sm/8.5 dark:bg-input/30">{children}</p>
    </div>
  );
}

/** Where a row comes in from: the shelf its card had in the shop. */
function shelf(index: number): CSSProperties & { "--shelf": string } {
  return { "--shelf": `${((index % 3) - 1) * 8}%` };
}

/** The monitor's page in the app, open on Items. */
function MonitorPage({ frame }: { frame: StoryFrame }) {
  const items = pageAt(Math.max(1, frame.checks));
  const scanning = frame.checks === 0;
  return (
    <div className={cn(WINDOW, "flex h-full flex-col bg-background")}>
      <div className="hidden h-11 shrink-0 items-center gap-2 border-b px-5 text-sm font-bold tracking-tight lg:flex short:lg:hidden">
        <Radar className="size-4 text-primary" />
        PageAlert
      </div>
      <div className="flex min-h-0 flex-1 flex-col p-3 pb-0 lg:p-5 lg:pb-0">
        <p className="flex items-center gap-2.5 text-lg/6 font-bold tracking-tight lg:text-2xl">
          {STORY_MONITOR_NAME}
          <StatusBadge status={scanning ? "scanning" : "active"} />
        </p>
        <p className="mt-0.5 truncate text-xs text-muted-foreground lg:mt-1.5 lg:text-sm">&ldquo;{STORY_PROMPT}&rdquo;</p>
        <p className="mt-1 flex items-center gap-x-3 text-[11px] whitespace-nowrap text-muted-foreground tabular-nums lg:mt-2 lg:gap-x-4 lg:text-xs">
          <span className="flex items-center gap-1">
            <Clock className="size-3" />
            Every {STORY_CHECK_HOURS} hours
          </span>
          <span>{scanning ? "Not checked yet" : `Checked ${checkedAgo(frame.minute)}`}</span>
          <span>
            {frame.checks} check{frame.checks !== 1 && "s"}
          </span>
          <span className="hidden items-center gap-1 sm:flex">
            <Bell className="size-3" />
            email, browser
          </span>
        </p>
        <div className="mt-4 hidden h-9 w-fit items-center rounded-lg bg-muted p-[3px] text-sm font-medium text-muted-foreground lg:flex">
          <span className="flex items-center gap-1.5 px-3">
            <LayoutDashboard className="size-4" />
            Overview
          </span>
          <span className="flex h-full items-center gap-1.5 rounded-md border border-transparent bg-background px-3 text-foreground shadow-sm dark:border-input dark:bg-input/30">
            <List className="size-4" />
            Items
            {frame.read > 0 && <span className="ml-1.5 text-xs text-muted-foreground tabular-nums">{frame.read}</span>}
          </span>
          <span className="flex items-center gap-1.5 px-3">
            <History className="size-4" />
            History
          </span>
        </div>
        <div className="mt-2 lg:mt-4">
          <DemoItemCounts items={frame.read} matches={applyMatchConditions(items.slice(0, frame.read), STORY_CONDITIONS).length} />
        </div>
        <ul className="mt-2 min-h-0 flex-1 space-y-1 lg:mt-3 lg:space-y-1.5">
          {items.map((item, i) => (
            <DemoItemRow
              key={STORY_ITEMS[i].title}
              item={item}
              conditions={STORY_CONDITIONS}
              style={shelf(i)}
              className={cn(
                "h-9 transition-all duration-500 ease-out sm:h-9 lg:h-11 short:lg:h-10",
                i >= frame.read && "translate-x-(--shelf) -translate-y-10 scale-90 opacity-0",
              )}
            />
          ))}
        </ul>
      </div>
    </div>
  );
}

/** The day going by. The app has no such clock, so it stays outside the app's window. */
function DayClock({ frame }: { frame: StoryFrame }) {
  return (
    <div
      className={cn(
        "flex h-9 shrink-0 items-end gap-4 px-2 transition-opacity duration-500 lg:h-11",
        frame.checks === 0 && "opacity-0",
      )}
    >
      <span className="w-20 shrink-0 text-sm leading-none font-medium whitespace-nowrap tabular-nums lg:w-22 lg:text-base/none">
        {storyClock(frame.minute)}
      </span>
      <div className="relative mb-1.5 h-1 flex-1 rounded-full bg-muted-foreground/25">
        <div
          className="absolute inset-0 origin-left rounded-full bg-primary"
          style={{ transform: `scaleX(${frame.minute / STORY_MINUTES})` }}
        />
        {Array.from({ length: STORY_CHECKS }, (_, i) => (
          <span
            key={i}
            className={cn(
              "absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-background transition-colors",
              i >= frame.checks ? "bg-muted-foreground/60" : i === STORY_CHECKS - 1 ? "bg-success" : "bg-primary",
            )}
            style={{ left: `${(i / (STORY_CHECKS - 1)) * 100}%` }}
          />
        ))}
      </div>
    </div>
  );
}

/** Both messages use the wording of the real push and email in convex/scheduler.ts and convex/emails.ts. */
function Phone({ shown }: { shown: boolean }) {
  return (
    <div className="absolute inset-0 overflow-hidden rounded-xl">
      <div
        className={cn(
          "absolute right-3 bottom-0 h-[52%] w-66 rounded-t-3xl border-4 border-b-0 border-zinc-700 bg-[oklch(0.3_0.09_265)] px-2 pt-2 text-white shadow-2xl shadow-black/40 transition-transform duration-500 ease-out lg:right-5 lg:h-[44%] lg:w-68 lg:rounded-t-4xl lg:px-2.5 lg:pt-4 short:lg:h-[48%] short:lg:pt-2.5",
          !shown && "translate-y-[110%]",
        )}
      >
        <div className="flex items-baseline justify-center gap-2 lg:flex-col lg:items-center">
          <p className="text-lg leading-none font-semibold tabular-nums lg:text-4xl">09:00</p>
          <p className="text-xs">Tuesday</p>
        </div>
        <div className="mt-2 space-y-1.5 lg:mt-3 lg:space-y-2">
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
    </div>
  );
}

function Notification({ icon, title, body }: { icon: ReactNode; title: string; body: string }) {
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
