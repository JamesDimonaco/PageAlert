import type { ScrapeResponse } from "@prowl/shared";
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
const DAY_MS = 24 * 60 * 60 * 1000;

const gridSchema = z.object({
  Facility: z.object({
    Name: z.string(),
    // Sold by the person. Lodges let by the room count something else.
    EnableCheckOccupancy: z.literal(true),
    Dates: z.record(
      z.string(),
      // Not TotalAvailableUnit: it counts bunks nobody is named on, and stays above zero when the hut is full.
      z.object({ Date: z.string().date(), IsAvailable: z.boolean(), InSeason: z.boolean(), TotalAvailable: z.number() })
    ),
  }),
});

function hutHash(url: string): { hash: string; facilityId: string } | null {
  if (!URL.canParse(url)) return null;
  const { hostname, hash } = new URL(url);
  const facilityId = /^#!park\/\d+\/(\d+)$/.exec(hash)?.[1];
  return hostname === "bookings.doc.govt.nz" && facilityId ? { hash, facilityId } : null;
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

function hutText(json: string, hash: string): string | null {
  const grid = gridSchema.safeParse(parseJson(json));
  if (!grid.success) return null;
  const { Name: name, Dates } = grid.data.Facility;
  const nights = Object.values(Dates).sort((a, b) => a.Date.localeCompare(b.Date));
  if (nights.length === 0) return null;

  const page = "https://bookings.doc.govt.nz/Web/Default.aspx";
  const open = nights.filter((n) => n.IsAvailable && n.TotalAvailable > 0);
  const full = nights.filter((n) => n.InSeason && !open.includes(n));
  return [
    `DOC booking calendar for ${name}, from ${longDate(nights[0]!.Date)} to ${longDate(nights.at(-1)!.Date)}. `
      + "Space is counted in people, one bed or bunk each. Each night that can be booked is listed below with its own link. "
      + "A night that is neither listed nor full is outside the booking season.",
    `Full nights: ${full.map((n) => longDate(n.Date)).join(", ") || "none"}`,
    `[${name}](${page}${hash})`,
    ...open.map((n) => {
      // In the query, because a listing's identity leaves the hash out
      const link = `${page}?night=${n.Date}&space=${Math.min(n.TotalAvailable, MOST_SPACE_TOLD_APART)}${hash}`;
      return `[${name}, ${longDate(n.Date)}: space for ${n.TotalAvailable} ${n.TotalAvailable === 1 ? "person" : "people"}](${link})`;
    }),
  ].join("\n\n");
}

/** A hut's nights as page text, or null if the page should be read as usual. */
export async function readDocHut(
  url: string,
  scrape: (gridUrl: string) => Promise<ScrapeResponse>,
  now = new Date()
): Promise<ScrapeResponse | null> {
  const hut = hutHash(url);
  const gridUrl = docGridUrl(url, now);
  if (!hut || !gridUrl) return null;
  const grid = await scrape(gridUrl);
  if (grid.blocked) return { ...grid, url };
  const text = hutText(grid.text, hut.hash);
  if (text === null) {
    console.warn(`[scraper] No hut calendar in DOC's answer for ${url}, reading the page instead`);
    return null;
  }
  return { ...grid, url, text };
}
