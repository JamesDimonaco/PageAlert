import { isGreatWalkForm, type ScrapeResponse } from "@prowl/shared";
import { z } from "zod";
import { calendarText, capSpace, DOC_API, docWindow, longDate, readDocData, type BookingRead } from "./doc-huts.js";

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

/** Lower case, no macrons or punctuation, and a space each side so whole words can be looked for. */
function plain(text: string): string {
  return ` ${text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
}

/** What people call it. "Iris Burn Hut" and "Iris Burn Campsite" are both "iris burn", and "Lake Mackenzie Hut" is "mackenzie". */
function baseName(place: Place): string {
  return plain(place.FacilityName.replace(/\(.*\)/, "").replace(/( Great Walk)? (Hut|Campsite|Bunkroom)\s*$/i, "").replace(/^(Lake|James) /, "")).trim();
}

const KIND = "huts?|bunkrooms?|camp\\w*|tents?";
/** The words just before a hut's name, which say how it goes with the one before it. */
const SMALL = "(?: (?:the|a|at|in|near|for|to|want|stay|staying))*";
const AFTER_NOT = new RegExp(` (?:not|no|except|avoid|without|excluding|skip|dont|don t)${SMALL} $`);
const AFTER_CAMPING = new RegExp(` (?:camp\\w*|tents?)${SMALL} $`);
const AFTER_OR = new RegExp(` or${SMALL} $`);
const AFTER_AND = new RegExp(` (?:and|then)${SMALL} $`);
const ONLY_JOINS = new RegExp(`^(?: (?:and|or|nor))?${SMALL} $`);
const NUMBERS = ["one", "two", "three", "four", "five", "six", "seven"];
const NIGHTS = new RegExp(` ([1-9]\\d?|${NUMBERS.join("|")})(?: consecutive| straight)? nights?(?= )`, "g");

type Stay = { named: Place[]; either: boolean; nights: number };

/**
 * The huts and campsites the user named, in walking order, whether any one of
 * them would do, and how many nights they want at each. Null when their words leave that in doubt: a wrong guess
 * watches the wrong nights in silence, so the user is asked instead.
 */
function namedStay(about: string, walk: Walk, places: Place[]): Stay | null {
  const bases = [...new Set(places.map(baseName))].sort((a, b) => b.length - a.length).join("|");
  const words = plain(about.replaceAll("/", " slash "))
    // "Iris Burn hut or campsite" names both. With "and", which nights are where is not said.
    .replace(new RegExp(` (${bases}) (${KIND}) (?:or|slash) (?:the |a )?(${KIND})(?= )`, "g"), " $1 $2 or $1 $3")
    .replace(new RegExp(` (${bases}) (${KIND}) and (?:the |a )?(${KIND})(?= )`, "g"), " $1 $2 slash $1 $3");
  const allCamping = /\b(camp\w*|tents?)\b/.test(words) && !/\bhuts?\b/.test(words);

  const named = new Set<Place>();
  let either = / (any|one|either) of /.test(words);
  let together = false;
  const eitherOf = / either (?!direction|way)/.test(words);
  /** Pairs like "Luxmore/Iris Burn", until the same two are joined by a plain "or", "and" or "then". */
  const unsure = new Set<string>();
  const joined = new Set<string>();
  let end = 0;
  let last: Place | undefined;
  let ruledOut = false;
  for (const mention of words.matchAll(new RegExp(` (${bases})(?: great walk)?(?: (${KIND}))?(?= )`, "g"))) {
    const [all, base, kind] = mention;
    const between = `${words.slice(end, mention.index)} `;
    // "The Heaphy" and "Heaphy huts" are the walk, "Saxon and Heaphy huts" are two huts
    const isHut = /^(hut|campsite)$/.test(kind ?? "") || (kind && (AFTER_AND.test(between) || AFTER_OR.test(between)));
    if (plain(walk.name).includes(` ${base} `) && !isHut) continue;
    end = mention.index + all.length;
    // "Not Moturau, Iris Burn" could mean either
    if (ruledOut && between === " ") return null;
    ruledOut = AFTER_NOT.test(between) || (ruledOut && ONLY_JOINS.test(between));
    if (ruledOut) {
      last = undefined;
      continue;
    }
    const camping = kind ? /^(camp|tent)/.test(kind) : AFTER_CAMPING.test(between) || allCamping;
    const same = places.filter((place) => baseName(place) === base);
    const place = same.find((p) => (p.FacilityCategory.toLowerCase() === "campsite") === camping) ?? (kind || camping ? undefined : same[0]);
    if (!place) return null;
    if (last) {
      const or = AFTER_OR.test(between);
      const and = AFTER_AND.test(between);
      either ||= or;
      together ||= and;
      const pair = [last.FacilityId, place.FacilityId].sort().join();
      if (or || and) joined.add(pair);
      // "Luxmore or if full Iris Burn", "Luxmore/Iris Burn"
      else if (/ (or|slash) /.test(between)) unsure.add(pair);
    }
    named.add(place);
    last = place;
  }
  if (named.size === 0 || (either && together) || (eitherOf && !either && !together)) return null;
  if ([...unsure].some((pair) => !joined.has(pair))) return null;
  const counts = new Set([...words.matchAll(NIGHTS)].map(([, n]) => Number(n) || NUMBERS.indexOf(n!) + 1));
  const [nights = 1] = counts;
  if (counts.size > 1) return null;
  // A trip is one night at each hut, so "2 nights" for two huts, or "1 night at each"
  if (named.size > 1 && !either && nights !== 1 && nights !== named.size) return null;
  // "2 nights at Luxmore then 2 nights at Iris Burn" is four nights, not two
  const eachCounted = [`${NIGHTS.source}${SMALL} (?<base>${bases})(?= )`, ` (?<base>${bases})(?: (?:${KIND}))?(?: for)?${NIGHTS.source}`]
    .some((order) => new Set([...words.matchAll(new RegExp(order, "g"))].map((m) => m.groups!.base)).size > 1);
  if (!either && nights > 1 && eachCounted) return null;
  return { named: places.filter((place) => named.has(place)), either, nights };
}

/** Page text for a form the user has not said enough to fill in. The AI passes the question on. */
function askText(missing: string, choices: string[]): string {
  return `DOC's Great Walks search form. It shows no availability until ${missing}, and the user's words do not say which. `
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
): Promise<BookingRead | null> {
  if (!isGreatWalkForm(url)) return null;
  // Whanganui Hut is on the Lake Waikaremoana Track
  const words = plain(about).replaceAll(" whanganui hut ", " ");
  const walks = WALKS.filter((w) => words.includes(` ${w.key} `));
  const walk = walks[0];
  if (!walk || walks.length > 1) {
    return { url, title: "", scrapedAt: now.toISOString(), text: askText("one walk is chosen", WALKS.map((w) => w.name)) };
  }

  const { today, nights } = docWindow(now);
  const { scraped, data } = await readDocData(gridSchema, () =>
    scrape(`${DOC_API}/greatwalkplacefacility`, { accomodation: "", placeId: walk.id, customerClassificationId: 0, arrivalDate: today, nights: nights - 1 })
  );
  if (!data) return { ...scraped, url };
  const places = data.GreatWalkFacilityData.sort((a, b) => a.OrderBy - b.OrderBy);
  const stay: Stay | null = walk.fixed ? { named: places, either: false, nights: 1 } : namedStay(about, walk, places);
  if (!stay) {
    const missing = `the huts or campsites on the ${walk.name} are chosen, with "then" between them for one night at each in turn, or "or" if any one of them would do. Several nights are watched only at a single hut`;
    return { ...scraped, url, text: askText(missing, places.map((p) => p.FacilityName)) };
  }

  const { named } = stay;
  const single = named.length === 1 || stay.either;
  const stays = single ? stay.nights : 1;
  const trips = single ? named.map((place) => Array<Place>(stays).fill(place)) : [named, ...(walk.oneWay ? [] : [[...named].reverse()])];
  const open: string[] = [];
  const openDates: string[] = [];
  const full: string[] = [];
  const dates = named[0]!.GreatWalkFacilityDateData.map((d) => d.ArrivalDate.slice(0, 10)).sort();
  const nightsOf = new Map(named.map((p) => [p, new Map(p.GreatWalkFacilityDateData.map((d) => [d.ArrivalDate.slice(0, 10), d]))]));

  dates.forEach((date, i) => {
    let booked = false;
    let fits = false;
    for (const trip of trips) {
      const booking = trip.map((place, night) => nightsOf.get(place)!.get(dates[i + night] ?? ""));
      if (!booking.every((night) => night?.IsSeasonAvailable)) continue;
      const space = Math.min(...booking.map((night) => (night!.IsAvailable ? night!.TotalAvailable : 0)));
      if (space <= 0) {
        booked = true;
        continue;
      }
      fits = true;
      // In the query, because a listing's identity leaves the hash out
      const link = `https://bookings.doc.govt.nz/Web/Default.aspx?walk=${walk.id}&stay=${trip.map((p) => p.FacilityId).join("-")}&night=${date}&space=${capSpace(space)}#!greatwalk-result`;
      const where = single ? `${trip[0]!.FacilityName}${stays > 1 ? ` for ${stays} nights` : ""}` : trip.map((p) => p.FacilityName).join(", then ");
      open.push(`[${walk.name}, ${trip.length > 1 ? "from " : ""}${longDate(date)}: ${where}, space for ${space} ${space === 1 ? "person" : "people"}](${link})`);
    }
    if (fits) openDates.push(date);
    else if (booked) full.push(date);
  });

  const route = named.map((p) => p.FacilityName).join(single ? " or " : ", then ");
  return {
    ...scraped,
    url,
    calendar: { title: `${walk.name}: ${route}`, dates, open: openDates, full },
    text: calendarText({
      name: walk.name,
      url: FORM,
      dates,
      about: (single
        ? `${route}, ${stays > 1 ? `for ${stays} nights in a row, listed only when all of them can be booked together` : "each night on its own"}. Space is counted in people`
        : `The whole trip: ${route}, one night each, one night after another${walk.oneWay ? "" : ", in either direction"}. `
          + "It is listed only when every night of it can be booked together. Space is counted in people, and is the space on its fullest night")
        // So the AI can warn of a hut that was not recognised
        + `. The user's words: ${plain(about).trim()}`,
      full,
      fullOf: trips[0]!.length > 1 ? "start night" : "night",
      open,
    }),
  };
}
