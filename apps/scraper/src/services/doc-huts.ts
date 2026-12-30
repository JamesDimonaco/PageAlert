import { isDocBooking, PAGE_NOT_FOUND, type ScrapeResponse } from "@prowl/shared";
import { z } from "zod";

/**
 * Huts on New Zealand's DOC booking site. The page's own calendar stops at
 * three weeks and its nights have no links, so a routine check could never
 * see one as new. This reads the data behind the calendar instead, and gives
 * each night DOC will sell its own link.
 */

const GRID_API = "https://prod-nz-rdr.recreation-management.tylerapp.com/nzrdr/rdr/search/occupancygrid";
const MONTHS_AHEAD = 5;
/**
 * A night is a new entry each time its space changes, up to here. Someone
 * waiting for two beds hears when one becomes two, and a night with plenty of
 * room says nothing as it fills.
 */
const MOST_SPACE_TOLD_APART = 6;
/** Every night of the window, and the hut's own link. */
export const MAX_DOC_ENTRIES = 200;
const DAY_MS = 24 * 60 * 60 * 1000;

type Grid = z.infer<typeof gridSchema>;
const gridSchema = z.object({
  Facility: z.object({
    Name: z.string(),
    /** Sold by the person. Lodges let by the room count something else. */
    EnableCheckOccupancy: z.boolean(),
    Dates: z.record(
      z.string(),
      // Not TotalAvailableUnit: it counts bunks nobody is named on, and stays above zero when the hut is full.
      z.object({ Date: z.string().date(), IsAvailable: z.boolean(), InSeason: z.boolean(), TotalAvailable: z.number() })
    ),
  }),
});

function hutHash(url: string): { hash: string; facilityId: string } | null {
  if (!URL.canParse(url)) return null;
  const { hash } = new URL(url);
  const facilityId = /^#!park\/\d+\/(\d+)$/.exec(hash)?.[1];
  return isDocBooking(url) && facilityId ? { hash, facilityId } : null;
}

/**
 * The data behind a hut's calendar, or null for any other page. Ends on the
 * last day of a month: an end that moved daily would show a new night daily.
 */
export function docGridUrl(url: string, now: Date): string | null {
  const hut = hutHash(url);
  if (!hut) return null;
  const today = now.toLocaleDateString("en-CA", { timeZone: "Pacific/Auckland" });
  const start = new Date(today);
  const end = Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + MONTHS_AHEAD + 1, 1);
  return `${GRID_API}/${hut.facilityId}/startdate/${today}/nights/${(end - start.getTime()) / DAY_MS}/0`;
}

function longDate(date: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return parts.format(new Date(date)).replace(",", "");
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function hutText({ Name: name, Dates }: Grid["Facility"], hash: string): string {
  const nights = Object.values(Dates).sort((a, b) => a.Date.localeCompare(b.Date));
  const page = "https://bookings.doc.govt.nz/Web/Default.aspx";
  const open = nights.filter((n) => n.IsAvailable && n.TotalAvailable > 0);
  // By month, because the AI lists at most 50 entries and a hut can be full for longer
  const full = new Map<string, string[]>();
  for (const n of nights.filter((n) => n.InSeason && !open.includes(n))) {
    const [weekday, day, month, year] = longDate(n.Date).split(" ");
    const key = `${month} ${year}`;
    full.set(key, [...(full.get(key) ?? []), `${weekday} ${day}`]);
  }
  return [
    `DOC booking calendar for ${name}, from ${longDate(nights[0]!.Date)} to ${longDate(nights.at(-1)!.Date)}. `
      + "Space is counted in people, one bed or bunk each. Each night that can be booked is listed below with its own link. "
      + "Each month's full nights are listed together as one sold-out entry, which has no link. "
      + "A night that is in neither list is outside the booking season.",
    ...[...full].map(([month, days]) =>
      `${name}, ${month}: ${days.length} ${days.length === 1 ? "night" : "nights"} full (${days.join(", ")})`
    ),
    `[${name}](${page}${hash})`,
    ...open.map((n) => {
      // In the query, because a listing's identity leaves the hash out
      const link = `${page}?night=${n.Date}&space=${Math.min(n.TotalAvailable, MOST_SPACE_TOLD_APART)}${hash}`;
      return `[${name}, ${longDate(n.Date)}: space for ${n.TotalAvailable} ${n.TotalAvailable === 1 ? "person" : "people"}](${link})`;
    }),
  ].join("\n\n");
}

/**
 * A hut's nights as page text, or null if the page should be read as usual.
 *
 * Throws when DOC's data cannot be read, so the check fails and is retried.
 * Reading the page instead would record its menu as the hut's nights, and the
 * next good check would then alert on every open night as new.
 */
export async function readDocHut(
  url: string,
  scrape: (gridUrl: string) => Promise<ScrapeResponse>,
  now = new Date()
): Promise<ScrapeResponse | null> {
  const hut = hutHash(url);
  const gridUrl = docGridUrl(url, now);
  if (!hut || !gridUrl) return null;
  const unreadable = () => new Error("DOC's availability data could not be read.");
  const scraped = await scrape(gridUrl).catch((error: unknown) => {
    // Passed on, this would say the hut's own page had gone and stop the monitor for good
    throw error instanceof Error && error.message.startsWith(PAGE_NOT_FOUND) ? unreadable() : error;
  });
  if (scraped.blocked) return { ...scraped, url };
  const grid = gridSchema.safeParse(parseJson(scraped.text));
  if (!grid.success || Object.keys(grid.data.Facility.Dates).length === 0) throw unreadable();
  if (!grid.data.Facility.EnableCheckOccupancy) return null;
  return { ...scraped, url, text: hutText(grid.data.Facility, hut.hash) };
}
