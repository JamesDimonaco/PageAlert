import { isDocBooking, PAGE_NOT_FOUND, type ScrapeResponse } from "@prowl/shared";
import { z } from "zod";
import type { BookingCalendar } from "./picture.js";

/**
 * Huts on New Zealand's DOC booking site. The page's own calendar stops at
 * three weeks and its nights have no links, so a routine check could never
 * see one as new. This reads the data behind the calendar instead, and gives
 * each night DOC will sell its own link.
 */

export const DOC_API = "https://prod-nz-rdr.recreation-management.tylerapp.com/nzrdr/rdr/search";
const MONTHS_AHEAD = 5;
/**
 * A night is a new entry each time its space changes, up to here. Someone
 * waiting for two beds hears when one becomes two, and a night with plenty of
 * room says nothing as it fills.
 */
const MOST_SPACE_TOLD_APART = 6;
const DAY_MS = 24 * 60 * 60 * 1000;

type Grid = z.infer<typeof gridSchema>;
const gridSchema = z.object({
  Facility: z.object({
    Name: z.string(),
    /** Sold by the person. Otherwise the space is in sites or rooms. */
    EnableCheckOccupancy: z.boolean(),
    Dates: z.record(
      z.string(),
      // Not TotalAvailableUnit: it counts bunks nobody is named on, and stays above zero when the hut is full.
      z.object({ Date: z.string().date(), IsAvailable: z.boolean(), InSeason: z.boolean(), TotalAvailable: z.number() })
    ).refine((dates) => Object.keys(dates).length > 0),
  }),
});

function hutHash(url: string): { hash: string; facilityId: string } | null {
  if (!URL.canParse(url)) return null;
  const { hash } = new URL(url);
  const facilityId = /^#!park\/\d+\/(\d+)$/.exec(hash)?.[1];
  return isDocBooking(url) && facilityId ? { hash, facilityId } : null;
}

/**
 * The nights to ask DOC for, from today in New Zealand. Ends on the last day
 * of a month: an end that moved daily would show a new night daily.
 */
export function docWindow(now: Date): { today: string; nights: number } {
  const today = now.toLocaleDateString("en-CA", { timeZone: "Pacific/Auckland" });
  const start = new Date(today);
  const end = Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + MONTHS_AHEAD + 1, 1);
  return { today, nights: (end - start.getTime()) / DAY_MS };
}

export function longDate(date: string): string {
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

/** A night's space as told in its link. See MOST_SPACE_TOLD_APART. */
export const capSpace = (space: number): number => Math.min(space, MOST_SPACE_TOLD_APART);

/** A booking calendar as page text. Only the open entries have links, so only they can alert. */
export function calendarText({ name, url, dates, about, full, fullOf, open }: {
  name: string;
  url: string;
  dates: string[];
  about: string;
  full: string[];
  /** What is full on those dates: a "night". */
  fullOf: string;
  open: string[];
}): string {
  // By month, because the AI lists at most 50 entries and a hut can be full for longer
  const months = new Map<string, string[]>();
  for (const date of full) {
    const [weekday, day, month, year] = longDate(date).split(" ");
    const key = `${month} ${year}`;
    months.set(key, [...(months.get(key) ?? []), `${weekday} ${day}`]);
  }
  return [
    `DOC booking calendar for ${name}, from ${longDate(dates[0]!)} to ${longDate(dates.at(-1)!)}. ${about}. `
      + "Each one that can be booked is listed below with its own link. "
      + `Each month's full ${fullOf}s are listed together as one sold-out entry, which has no link. `
      + `A ${fullOf} that is in neither list is outside the booking season.`,
    ...[...months].map(([month, days]) => `${name}, ${month}: ${days.length} ${fullOf}${days.length === 1 ? "" : "s"} full (${days.join(", ")})`),
    `[${name}](${url})`,
    ...open,
  ].join("\n\n");
}

/** A page read from its data, and the nights to draw when a picture is wanted. */
export type BookingRead = ScrapeResponse & { calendar?: BookingCalendar };

function readNights({ Name: name, EnableCheckOccupancy: byPerson, Dates }: Grid["Facility"], hash: string): { text: string; calendar: BookingCalendar } {
  const nights = Object.values(Dates).sort((a, b) => a.Date.localeCompare(b.Date));
  const page = "https://bookings.doc.govt.nz/Web/Default.aspx";
  const open = nights.filter((n) => n.IsAvailable && n.TotalAvailable > 0);
  const dates = nights.map((n) => n.Date);
  const full = nights.filter((n) => n.InSeason && !open.includes(n)).map((n) => n.Date);
  const text = calendarText({
    name,
    url: `${page}${hash}`,
    dates,
    about: byPerson ? "Space is counted in people, one bed or bunk each" : "Space is counted in sites or rooms, not people",
    full,
    fullOf: "night",
    open: open.map((n) => {
      // In the query, because a listing's identity leaves the hash out
      const link = `${page}?night=${n.Date}&space=${capSpace(n.TotalAvailable)}${hash}`;
      const space = byPerson ? `space for ${n.TotalAvailable} ${n.TotalAvailable === 1 ? "person" : "people"}` : `${n.TotalAvailable} free`;
      return `[${name}, ${longDate(n.Date)}: ${space}](${link})`;
    }),
  });
  return { text, calendar: { title: name, dates, open: open.map((n) => n.Date), full } };
}

/**
 * DOC's data, checked, or null when the request was blocked.
 *
 * Throws when it cannot be read, so the check fails and is retried. Reading
 * the page instead would record its menu as the nights on offer, and the
 * next good check would then alert on every open night as new.
 */
export async function readDocData<T>(schema: z.ZodType<T>, scrape: () => Promise<ScrapeResponse>): Promise<{ scraped: ScrapeResponse; data: T | null }> {
  const unreadable = () => new Error("DOC's availability data could not be read.");
  const scraped = await scrape().catch((error: unknown) => {
    // Passed on, this would say the user's own page had gone and stop the monitor for good
    throw error instanceof Error && error.message.startsWith(PAGE_NOT_FOUND) ? unreadable() : error;
  });
  if (scraped.blocked) return { scraped, data: null };
  const parsed = schema.safeParse(parseJson(scraped.text));
  if (!parsed.success) throw unreadable();
  return { scraped, data: parsed.data };
}

/** A hut's nights as page text, or null if the page should be read as usual. */
export async function readDocHut(
  url: string,
  scrape: (gridUrl: string) => Promise<ScrapeResponse>,
  now = new Date()
): Promise<BookingRead | null> {
  const hut = hutHash(url);
  if (!hut) return null;
  const { today, nights } = docWindow(now);
  const { scraped, data } = await readDocData(gridSchema, () => scrape(`${DOC_API}/occupancygrid/${hut.facilityId}/startdate/${today}/nights/${nights}/0`));
  return { ...scraped, url, ...(data ? readNights(data.Facility, hut.hash) : {}) };
}
