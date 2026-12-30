import { isDocBooking, type ScrapeResponse } from "@prowl/shared";
import { z } from "zod";
import { calendarText, capSpace, DOC_API, docWindow, longDate, readDocData } from "./doc-huts.js";

/**
 * New Zealand's Great Walks. Their page is a search form whose address never
 * changes, so the walk and its huts are read from the user's own words. Its
 * results are colours with no text, so this reads the data behind them.
 */

const FORM = "https://bookings.doc.govt.nz/Web/Default.aspx#!greatwalk-result";

/** `fixed` is sold only as every hut in order, one night each. */
type Walk = { id: number; name: string; key: string; oneWay?: true; fixed?: true };
const WALKS: Walk[] = [
  { id: 875, name: "Abel Tasman Coast Track", key: "abel tasman" },
  { id: 876, name: "Heaphy Track", key: "heaphy" },
  { id: 872, name: "Kepler Track", key: "kepler" },
  { id: 878, name: "Lake Waikaremoana Track", key: "waikaremoana" },
  { id: 873, name: "Milford Track", key: "milford", oneWay: true, fixed: true },
  { id: 880, name: "Paparoa Track", key: "paparoa" },
  { id: 877, name: "Rakiura Track", key: "rakiura" },
  { id: 874, name: "Routeburn Track", key: "routeburn" },
  { id: 879, name: "Tongariro Northern Circuit", key: "tongariro" },
  { id: 881, name: "Whanganui Journey", key: "whanganui", oneWay: true },
];

const gridSchema = z.object({
  GreatWalkFacilityData: z.array(
    z.object({
      FacilityId: z.number(),
      FacilityName: z.string(),
      FacilityCategory: z.string(),
      /** Its place along the walk. */
      OrderBy: z.number(),
      GreatWalkFacilityDateData: z.array(
        z.object({ ArrivalDate: z.string(), IsAvailable: z.boolean(), IsSeasonAvailable: z.boolean(), TotalAvailable: z.number() })
      ),
    })
  ).min(1),
});
type Place = z.infer<typeof gridSchema>["GreatWalkFacilityData"][number];

function isGreatWalkForm(url: string): boolean {
  if (!isDocBooking(url)) return false;
  const { hash, pathname } = new URL(url);
  return hash.startsWith("#!greatwalk-result") || /\/SearchViewGreatWalk\.aspx$/i.test(pathname);
}

/** Lower case, no macrons or punctuation, and a space each side so whole words can be looked for. */
function plain(text: string): string {
  return ` ${text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
}

/** What people call it. "Iris Burn Hut" and "Iris Burn Campsite" are both " iris burn ", and "Lake Mackenzie Hut" is " mackenzie ". */
function baseName(place: Place): string {
  return plain(place.FacilityName.replace(/\(.*\)/, "").replace(/( Great Walk)? (Hut|Campsite|Bunkroom)\s*$/i, "").replace(/^(Lake|James) /, ""));
}

/** The huts and campsites the user named, in walking order. */
function namedPlaces(words: string, walk: Walk, places: Place[]): Place[] {
  const camping = /\b(camp\w*|tents?)\b/.test(words) && !/\bhuts?\b/.test(words);
  return places.filter((place) => {
    if (words.includes(plain(place.FacilityName))) return true;
    const base = baseName(place);
    // "The Heaphy" is the walk, not Heaphy Hut
    if (!words.includes(base) || plain(walk.name).includes(base)) return false;
    const beside = places.filter((other) => other !== place && baseName(other) === base);
    if (beside.some((other) => words.includes(plain(other.FacilityName)))) return false;
    return beside.length === 0 || (place.FacilityCategory.toLowerCase() === "campsite") === camping;
  });
}

/** Whether the user would take any one of the places they named: "Luxmore or Iris Burn". */
function wantsEither(words: string, named: Place[]): boolean {
  const at = named.map((place) => words.indexOf(baseName(place)));
  return words.slice(Math.min(...at), Math.max(...at) + 1).includes(" or ");
}

/** Page text for a form the user has not said enough to fill in. The AI passes the question on. */
function askText(missing: string, choices: string[]): string {
  return `DOC's Great Walks search form. It shows no availability until ${missing} chosen, and the user has not named one. `
    + "Nothing can be watched until they do. Your first notice must ask them to add it to what they are looking for, and give the choices.\n\n"
    + `Choices: ${choices.join(", ")}\n\n[Great Walks search](${FORM})`;
}

/**
 * The trips a user could book on a Great Walk as page text, or null for any
 * other page. `about` is the monitor's name and what its owner is looking for.
 */
export async function readGreatWalk(
  url: string,
  about: string,
  scrape: (url: string, post: object) => Promise<ScrapeResponse>,
  now = new Date()
): Promise<ScrapeResponse | null> {
  if (!isGreatWalkForm(url)) return null;
  const words = plain(about);
  const walks = WALKS.filter((w) => words.includes(` ${w.key} `));
  const walk = walks[0];
  if (!walk || walks.length > 1) {
    return { url, title: "", scrapedAt: now.toISOString(), text: askText("one walk is", WALKS.map((w) => w.name)) };
  }

  const { today, nights } = docWindow(now);
  const { scraped, data } = await readDocData(gridSchema, () =>
    scrape(`${DOC_API}/greatwalkplacefacility`, { accomodation: "", placeId: walk.id, customerClassificationId: 0, arrivalDate: today, nights: nights - 1 })
  );
  if (!data) return { ...scraped, url };
  const places = data.GreatWalkFacilityData.sort((a, b) => a.OrderBy - b.OrderBy);
  const named = walk.fixed ? places : namedPlaces(words, walk, places);
  if (named.length === 0) {
    return { ...scraped, url, text: askText(`the huts or campsites on the ${walk.name} are`, places.map((p) => p.FacilityName)) };
  }

  const single = named.length === 1 || (!walk.fixed && wantsEither(words, named));
  const trips = single ? named.map((place) => [place]) : [named, ...(walk.oneWay ? [] : [[...named].reverse()])];
  const open: string[] = [];
  const full: string[] = [];
  const dates = named[0]!.GreatWalkFacilityDateData.map((d) => d.ArrivalDate.slice(0, 10)).sort();
  const nightsOf = new Map(named.map((p) => [p, new Map(p.GreatWalkFacilityDateData.map((d) => [d.ArrivalDate.slice(0, 10), d]))]));

  dates.forEach((date, i) => {
    let booked = false;
    let fits = false;
    for (const trip of trips) {
      const stay = trip.map((place, night) => nightsOf.get(place)!.get(dates[i + night] ?? ""));
      if (!stay.every((night) => night?.IsSeasonAvailable)) continue;
      const space = Math.min(...stay.map((night) => (night!.IsAvailable ? night!.TotalAvailable : 0)));
      if (space <= 0) {
        booked = true;
        continue;
      }
      fits = true;
      // In the query, because a listing's identity leaves the hash out
      const link = `https://bookings.doc.govt.nz/Web/Default.aspx?walk=${walk.id}&stay=${trip.map((p) => p.FacilityId).join("-")}&night=${date}&space=${capSpace(space)}#!greatwalk-result`;
      open.push(`[${walk.name}, ${single ? "" : "from "}${longDate(date)}: ${trip.map((p) => p.FacilityName).join(", then ")}, space for ${space} ${space === 1 ? "person" : "people"}](${link})`);
    }
    if (booked && !fits) full.push(date);
  });

  const route = named.map((p) => p.FacilityName).join(single ? " or " : ", then ");
  return {
    ...scraped,
    url,
    text: calendarText({
      name: walk.name,
      url: FORM,
      dates,
      about: single
        ? `${route}, each night on its own. Space is counted in people`
        : `The whole trip: ${route}, one night each, one night after another${walk.oneWay ? "" : ", in either direction"}. `
          + "It is listed only when every night of it can be booked together. Space is counted in people, and is the space on its fullest night",
      full,
      fullOf: single ? "night" : "start night",
      open,
    }),
  };
}
