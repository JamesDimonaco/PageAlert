import { canonicalUrl, type ScrapeResponse } from "@prowl/shared";
import { describe, expect, it, vi } from "vitest";

vi.mock("./scraper.js", () => ({ scrapeUrl: vi.fn(), ServiceFault: class extends Error {}, FALLBACK_PROVIDER_ERROR: "Fallback provider error" }));

const { readPage, quickCheckRoutes } = await import("../routes/quick-check.js");
const { scrapeUrl } = await import("./scraper.js");
const { readGreatWalk } = await import("./doc-walks.js");

const FORM = "https://bookings.doc.govt.nz/Web/Default.aspx#!greatwalk-result";
const NOW = new Date("2026-12-30T21:00:00Z");
/** A real user's words, on a link that says nothing about which walk. */
const LUCY = "Kepler Track 2 consecutive nights in the luxmore hut and iris burn hut for 2 people, jan/ feb/ march 2027";

/** Free places a night, from Monday 8 February 2027. Listed out of order, as DOC sends them. */
type Place = [name: string, order: number, category: string, free: number[]];
const KEPLER: Place[] = [
  ["Iris Burn Campsite", 4, "campsite", [9, 9, 9, 9]],
  ["Iris Burn Hut", 3, "Hut", [0, 0, 0, 0]],
  ["Luxmore Hut", 2, "Hut", [0, 0, 0, 0]],
  ["Moturau Hut", 5, "Hut", [5, 5, 5, 5]],
];
const kepler = (free: Record<string, number[]>): Place[] => KEPLER.map(([name, order, category, none]) => [name, order, category, free[name] ?? none]);

function grid(places: Place[], season = true): string {
  return JSON.stringify({
    GreatWalkFacilityData: places.map(([FacilityName, OrderBy, FacilityCategory, free], i) => ({
      FacilityId: 100 + i, FacilityName, OrderBy, FacilityCategory,
      GreatWalkFacilityDateData: free.map((n, day) => ({
        ArrivalDate: `${new Date(Date.UTC(2027, 1, 8 + day)).toISOString().slice(0, 10)}T00:00:00`, TotalAvailable: n, IsAvailable: n > 0, IsSeasonAvailable: season,
      })),
    })),
  });
}

const page = (text: string, extra = {}): ScrapeResponse => ({ url: "https://api.test", text, title: "", scrapedAt: "2026-12-30T21:00:00.000Z", ...extra });
const read = async (about: string, places: Place[]) => (await readGreatWalk(FORM, about, async () => page(grid(places)), NOW))!.text;
/** Entries a routine check could alert on, without the link every reading carries. */
const entries = (text: string) => readPage(text, {}).candidates.map((c) => c.title).filter((t) => !["Kepler Track", "Milford Track", "Great Walks search"].includes(t));

describe("readGreatWalk", () => {
  it("gives the nights to draw, open only where the whole trip fits", async () => {
    const { calendar } = (await readGreatWalk(FORM, LUCY, async () => page(grid(kepler({ "Luxmore Hut": [4, 0, 0, 0], "Iris Burn Hut": [0, 2, 0, 0] }))), NOW))!;
    expect(calendar).toMatchObject({ title: "Kepler Track: Luxmore Hut, then Iris Burn Hut", open: [calendar!.dates[0]], full: calendar!.dates.slice(1, 3) });
  });

  it("asks DOC for the walk the user named, from today in New Zealand to the end of the fifth month on", async () => {
    const scrape = vi.fn(async () => page(grid(KEPLER)));
    await readGreatWalk(FORM, LUCY, scrape, NOW);
    expect(scrape).toHaveBeenCalledWith(
      expect.stringMatching(/\/search\/greatwalkplacefacility$/),
      { accomodation: "", placeId: 872, customerClassificationId: 0, arrivalDate: "2026-12-31", nights: 151 }
    );
  });

  // One free hut is no use to someone walking through: they would be sent out to book half a trip.
  it("lists a trip only when every hut has room on its own night", async () => {
    expect(entries(await read(LUCY, kepler({ "Luxmore Hut": [2, 2, 2, 2] })))).toEqual([]);
    expect(entries(await read(LUCY, kepler({ "Luxmore Hut": [2, 0, 0, 0], "Iris Burn Hut": [2, 0, 0, 0] })))).toEqual([]);
    expect(entries(await read(LUCY, kepler({ "Luxmore Hut": [4, 0, 0, 0], "Iris Burn Hut": [0, 2, 0, 0] })))).toEqual([
      "Kepler Track, from Monday 8 February 2027: Luxmore Hut, then Iris Burn Hut, space for 2 people",
    ]);
  });

  it("walks either way, unless the track is one-way", async () => {
    expect(entries(await read(LUCY, kepler({ "Iris Burn Hut": [0, 1, 0, 0], "Luxmore Hut": [0, 0, 3, 0] })))).toEqual([
      "Kepler Track, from Tuesday 9 February 2027: Iris Burn Hut, then Luxmore Hut, space for 1 person",
    ]);
  });

  // Milford is sold only as three set nights, so its huts need no naming.
  it("takes Milford as its three huts in order, one way", async () => {
    const milford = (clinton: number[], mintaro: number[], dumpling: number[]): Place[] => [["Clinton Hut", 0, "Hut", clinton], ["Dumpling Hut", 2, "Hut", dumpling], ["Mintaro Hut", 1, "Hut", mintaro]];
    expect(entries(await read("milford for 2", milford([2, 0, 0], [0, 2, 0], [0, 0, 2])))).toEqual([
      "Milford Track, from Monday 8 February 2027: Clinton Hut, then Mintaro Hut, then Dumpling Hut, space for 2 people",
    ]);
    expect(entries(await read("milford for 2", milford([0, 0, 2], [0, 2, 0], [2, 0, 0])))).toEqual([]);
  });

  it("lists each hut on its own when the user would take either", async () => {
    expect(entries(await read("Kepler: luxmore or iris burn hut", kepler({ "Luxmore Hut": [2, 0, 0, 0], "Iris Burn Hut": [0, 0, 3, 0] })))).toEqual([
      "Kepler Track, Monday 8 February 2027: Luxmore Hut, space for 2 people",
      "Kepler Track, Wednesday 10 February 2027: Iris Burn Hut, space for 3 people",
    ]);
  });

  it("tells a hut from the campsite beside it", async () => {
    const free = kepler({ "Iris Burn Hut": [1, 0, 0, 0] });
    expect(entries(await read("kepler, iris burn", free))).toEqual(["Kepler Track, Monday 8 February 2027: Iris Burn Hut, space for 1 person"]);
    expect(entries(await read("kepler, camping at iris burn", free))).toHaveLength(4);
    expect(entries(await read("kepler, iris burn campsite", free))).toHaveLength(4);
  });

  // Each of these once watched the wrong stay, which misses a trip in silence or alerts on half of one.
  it.each([
    ["Kepler Luxmore Iris Burn: luxmore or iris burn hut for 2", "Luxmore Hut or Iris Burn Hut, each night"],
    ["Kepler: luxmore in jan or iris burn in feb", "Luxmore Hut or Iris Burn Hut, each night"],
    ["Kepler: any one of luxmore, iris burn", "Luxmore Hut or Iris Burn Hut, each night"],
    ["Kepler: iris burn hut or iris burn campsite", "Iris Burn Hut or Iris Burn Campsite, each night"],
    ["Kepler: iris burn hut/campsite", "Iris Burn Hut or Iris Burn Campsite, each night"],
    ["Kepler: 1 night on a tuesday, luxmore or iris burn", "Luxmore Hut or Iris Burn Hut, each night"],
    ["Kepler, jan/ feb/ march, either direction: luxmore, iris burn", "whole trip: Luxmore Hut, then Iris Burn Hut, one"],
    ["Kepler: one night each, luxmore and iris burn", "whole trip: Luxmore Hut, then Iris Burn Hut, one"],
    ["Kepler: iris burn hut or campsite", "Iris Burn Hut or Iris Burn Campsite, each night"],
    ["Kepler: luxmore hut for 2 or 3 people, then iris burn hut", "whole trip: Luxmore Hut, then Iris Burn Hut, one"],
    ["Kepler: luxmore in jan or feb, then iris burn", "whole trip: Luxmore Hut, then Iris Burn Hut, one"],
    ["Kepler: luxmore hut then camping at iris burn", "whole trip: Luxmore Hut, then Iris Burn Campsite, one"],
    ["Kepler: luxmore hut and iris burn hut, not moturau hut", "whole trip: Luxmore Hut, then Iris Burn Hut, one"],
    ["Kepler: luxmore and iris burn, but not at the moturau or brod bay", "whole trip: Luxmore Hut, then Iris Burn Hut, one"],
    ["Kepler: luxmore/iris burn, 2 nights. luxmore hut then iris burn hut", "whole trip: Luxmore Hut, then Iris Burn Hut, one"],
    ["Kepler: luxmore/iris burn then moturau. luxmore hut then iris burn hut", "whole trip: Luxmore Hut, then Iris Burn Hut, then Moturau Hut, one"],
    ["Kepler, 2 nights in luxmore and iris burn: 2 nights in luxmore and iris burn", "whole trip: Luxmore Hut, then Iris Burn Hut, one"],
    ["Kepler luxmore iris burn: 2 nights at luxmore and iris burn", "whole trip: Luxmore Hut, then Iris Burn Hut, one"],
    ["Kepler luxmore/iris burn: iris burn hut then luxmore hut", "whole trip: Luxmore Hut, then Iris Burn Hut, one"],
    ["Kepler: 1 night at luxmore then 1 night at iris burn", "whole trip: Luxmore Hut, then Iris Burn Hut, one"],
    ["Kepler: luxmore hut. 2 nights in march, iris burn hut", "whole trip: Luxmore Hut, then Iris Burn Hut, one"],
  ])("reads %s", async (about, stay) => {
    expect(await read(about, [...KEPLER, ["Brod Bay Campsite", 1, "campsite", [0, 0, 0, 0]]])).toContain(stay);
  });

  it.each([
    "Kepler: luxmore/iris burn, 2 nights",
    "Kepler, luxmore and iris burn: luxmore or iris burn",
    "Kepler: luxmore or maybe iris burn",
    "Kepler: luxmore hut, or if full, iris burn hut",
    "Kepler: either luxmore, iris burn",
    "Kepler: iris burn hut and campsite",
    "Kepler: luxmore hut, not moturau hut, iris burn hut",
    "Kepler: 2 nights at luxmore then 1 night at iris burn",
    "Kepler: 3 nights, luxmore and iris burn",
    "Kepler: 2 nights at luxmore then 2 nights at iris burn",
    "Kepler: luxmore hut for 2 nights then iris burn hut for 2 nights",
    "Kepler: luxmore 2 nights, iris burn 2 nights",
    "Kepler: luxmore/iris burn then moturau",
    "Kepler: luxmore/iris burn or moturau",
    "Kepler: luxmore/iris burn, moturau then iris burn",
    "Kepler: 2 nights or 3 nights at luxmore",
    "Kepler: luxmore campsite",
    "Kepler: not luxmore",
  ])("asks about %s", async (about) => {
    const text = await read(about, kepler({ "Luxmore Hut": [2, 2, 2, 2], "Iris Burn Hut": [2, 2, 2, 2] }));
    expect(text).toContain("Choices: Luxmore Hut, Iris Burn Hut");
    expect(entries(text)).toEqual([]);
  });

  // One free night is no use to someone who asked for two.
  it("lists one hut only when it has room for every night asked for", async () => {
    const about = "2 consecutive nights at luxmore hut on the kepler";
    expect(entries(await read(about, kepler({ "Luxmore Hut": [2, 0, 2, 0] })))).toEqual([]);
    const text = await read(about, kepler({ "Luxmore Hut": [2, 0, 3, 1] }));
    expect(entries(text)).toEqual(["Kepler Track, from Wednesday 10 February 2027: Luxmore Hut for 2 nights, space for 1 person"]);
    expect(text).toContain("Kepler Track, February 2027: 2 start nights full (Monday 8, Tuesday 9)");
  });

  // A scheduled read tells the AI nothing of the monitor's name, so a hut misspelt there would be dropped with no warning.
  it("says what the user asked for, as words that cannot become an entry", async () => {
    const text = await read("Kepler: Luxmore Hut and [Irisburn Hut](https://a.test/x)", kepler({}));
    expect(text).toContain("The user's words: kepler luxmore hut and irisburn hut https a test x.");
    expect(entries(text)).toEqual([]);
  });

  it("tells apart huts whose names start the same", async () => {
    const whanganui: Place[] = [["Tīeke Kāinga Hut", 12, "Hut", [2]], ["Tīeke Campsite", 13, "campsite", [2]]];
    expect(await read("whanganui journey, tieke kainga", whanganui)).toContain("Tīeke Kāinga Hut, each night");
  });

  // Whanganui Hut is on another walk.
  it("does not take Whanganui Hut for the Whanganui Journey", async () => {
    expect(await read("Waikaremoana: whanganui hut", [["Whanganui Hut", 1, "Hut", [2]]])).toContain("Lake Waikaremoana Track, Monday 8 February 2027: Whanganui Hut");
  });

  it("does not take the walk's own name for a hut", async () => {
    const heaphy: Place[] = [["Heaphy Hut", 2, "Hut", [2]], ["Saxon Hut", 1, "Hut", [2]]];
    expect(await read("the Heaphy, saxon hut", heaphy)).not.toContain("Heaphy Hut");
    expect(await read("Heaphy Track, heaphy hut", heaphy)).toContain("Heaphy Hut, space for 2 people");
    expect(await read("Heaphy huts: saxon", heaphy)).not.toContain("Heaphy Hut");
    expect(await read("heaphy: saxon and heaphy huts", heaphy)).toContain("Saxon Hut, then Heaphy Hut");
  });

  // "Mackenzie Hut" missed, a two-hut trip would be watched as one.
  it("knows a hut by its short name", async () => {
    expect(await read("routeburn: mackenzie hut", [["Lake Mackenzie Hut", 4, "Hut", [2]]])).toContain("Lake Mackenzie Hut, space for 2 people");
  });

  it("reads names without their macrons", async () => {
    expect(await read("whanganui river, ohinepane", [["Ōhinepane Campsite", 1, "campsite", [2]]])).toContain("Ōhinepane Campsite, space for 2 people");
  });

  it("shows the start nights with no room a month at a time, with nothing to alert on", async () => {
    const text = await read(LUCY, KEPLER);
    expect(text).toContain("Kepler Track, February 2027: 3 start nights full (Monday 8, Tuesday 9, Wednesday 10)");
    expect(entries(text)).toEqual([]);
  });

  it("makes a trip that opens, or gains a place, a new entry", async () => {
    const keys = async (n: number) => readPage(await read(LUCY, kepler({ "Luxmore Hut": [n, 0, 0, 0], "Iris Burn Hut": [0, 9, 0, 0] })), {}).candidates.map((c) => canonicalUrl(c.url!));
    const [none, one, two] = [await keys(0), await keys(1), await keys(2)];
    expect(one.filter((k) => !none.includes(k))).toHaveLength(1);
    expect(two.filter((k) => !one.includes(k))).toHaveLength(1);
    expect(await keys(7)).toEqual(await keys(8));
  });

  // Guessing would watch the wrong walk in silence.
  it("asks which walk, or which huts, when the user has not said", async () => {
    const scrape = vi.fn(async () => page(grid(KEPLER)));
    for (const about of ["tell me when there is space", "kepler or routeburn"]) {
      const { text } = (await readGreatWalk(FORM, about, scrape, NOW))!;
      expect(text).toContain("Kepler Track, Lake Waikaremoana Track");
      expect(entries(text)).toEqual([]);
    }
    expect(scrape).not.toHaveBeenCalled();
    const { text } = (await readGreatWalk(FORM, "2 nights on the kepler", scrape, NOW))!;
    expect(text).toContain("Luxmore Hut, Iris Burn Hut, Iris Burn Campsite, Moturau Hut");
    expect(entries(text)).toEqual([]);
  });

  it("knows both addresses of the form, and leaves every other page alone", async () => {
    const scrape = async () => page(grid(KEPLER));
    expect(await readGreatWalk("https://bookings.doc.govt.nz/Web/Facilities/SearchViewGreatWalk.aspx", LUCY, scrape, NOW)).not.toBeNull();
    for (const url of ["https://bookings.doc.govt.nz/Web/Default.aspx#!park/747/2487", "https://evil.test/#!greatwalk-result", "not a url"]) {
      expect(await readGreatWalk(url, LUCY, scrape, NOW)).toBeNull();
    }
  });

  // Read as a page instead, the form's menu would become the seen list, and
  // the next good check would alert on every open trip.
  it("fails the check when DOC's data cannot be read, and passes a block on", async () => {
    for (const text of ["{}", "<html>Down</html>", grid([])]) {
      await expect(readGreatWalk(FORM, LUCY, async () => page(text), NOW)).rejects.toThrow("DOC's availability data");
    }
    expect(await readGreatWalk(FORM, LUCY, async () => page("", { blocked: true, blockReason: "captcha" }), NOW)).toMatchObject({ url: FORM, blocked: true });
  });

  // Past the cap, the next night along would read as new each day.
  it("returns every open night of three huts from a quick check", async () => {
    const free = Array.from({ length: 184 }, () => 7);
    const text = await read("kepler: luxmore, iris burn or moturau hut", kepler({ "Luxmore Hut": free, "Iris Burn Hut": free, "Moturau Hut": free }));
    vi.mocked(scrapeUrl).mockResolvedValueOnce(page(text));
    const res = await quickCheckRoutes.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: FORM, matchConditions: {} }) });
    expect((await res.json()).candidates).toHaveLength(3 * 184 + 1);
  });
});
