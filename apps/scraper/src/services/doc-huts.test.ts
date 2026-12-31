import { canonicalUrl, PAGE_NOT_FOUND, type ScrapeResponse } from "@prowl/shared";
import { describe, expect, it, vi } from "vitest";

vi.mock("./scraper.js", () => ({ scrapeUrl: vi.fn(), ServiceFault: class extends Error {}, FALLBACK_PROVIDER_ERROR: "Fallback provider error" }));

const { readPage, quickCheckRoutes } = await import("../routes/quick-check.js");
const { scrapeUrl } = await import("./scraper.js");
const { docWindow, readDocHut } = await import("./doc-huts.js");

const HUT = "https://bookings.doc.govt.nz/Web/Default.aspx#!park/747/2487";
/** 10:00 on 31 December in New Zealand, still the 30th in UTC. */
const NOW = new Date("2026-12-30T21:00:00Z");

/** A night as DOC sends it. Its unit count stays above zero on a full night. */
const night = (date: string, free: number, extra = {}) => ({
  Date: date, IsAvailable: free > 0, TotalAvailable: free, TotalAvailableUnit: 15, InSeason: true, IsBlocked: false, ...extra,
});
type Night = ReturnType<typeof night>;

function grid(nights: Night[], facility = {}): string {
  return JSON.stringify({
    Message: `Built in ${Math.random()} ms`,
    Facility: { Name: "Mueller Hut", EnableCheckOccupancy: true, Dates: Object.fromEntries(nights.map((n) => [`${n.Date}T00:00:00`, n])), ...facility },
  });
}

const page = (text: string, extra = {}): ScrapeResponse => ({ url: "https://api.test", text, title: "", scrapedAt: "2026-12-30T21:00:00.000Z", ...extra });
const read = async (nights: Night[]) => (await readDocHut(HUT, async () => page(grid(nights)), NOW))!.text;
/** What a routine check compares with the last check's, to find new entries. */
const keys = (text: string) => readPage(text, { mustInclude: ["Mueller Hut"] }).candidates.map((c) => canonicalUrl(c.url!));

describe("docWindow", () => {
  // Her prompt asked for March; the page's own calendar stops at three weeks.
  it("runs from today in New Zealand to the end of the fifth month on", () => {
    expect(docWindow(NOW)).toEqual({ today: "2026-12-31", nights: 152 });
  });

  // An end that moved daily would show a new free night every day, and alert on it.
  it("ends on the same night all month", () => {
    expect(docWindow(new Date("2027-01-01T00:00:00Z"))).toEqual({ today: "2027-01-01", nights: 181 });
    expect(docWindow(new Date("2027-01-11T00:00:00Z"))).toEqual({ today: "2027-01-11", nights: 171 });
  });
});

describe("readDocHut", () => {
  it("asks DOC for the hut in the link, and leaves every other page alone", async () => {
    const scrape = vi.fn(async () => page(grid([night("2027-01-01", 1)])));
    await readDocHut(HUT, scrape, NOW);
    expect(scrape).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/\/occupancygrid\/2487\/startdate\/2026-12-31\/nights\/152\/0$/));
    for (const url of ["https://bookings.doc.govt.nz/Web/Default.aspx", "https://bookings.doc.govt.nz/Web/Default.aspx#!park/928", "https://evil.test/#!park/747/2487", "not a url"]) {
      expect(await readDocHut(url, scrape, NOW)).toBeNull();
    }
  });

  it("offers only nights DOC will sell", async () => {
    const text = await read([night("2027-01-01", 0), night("2027-01-03", 1), night("2027-05-03", 28, { IsAvailable: false, InSeason: false })]);
    expect(readPage(text, {}).candidates.map((c) => c.title)).toEqual(["Mueller Hut", "Mueller Hut, Sunday 3 January 2027: space for 1 person"]);
    expect(text).toContain("Mueller Hut, January 2027: 1 night full (Friday 1)");
    expect(text).not.toContain("28 people");
  });

  // Someone waiting for February saw only April's free nights on their monitor.
  it("lists the full nights a month at a time, for a page of what is being watched", async () => {
    const text = await read([night("2027-01-30", 0), night("2027-01-31", 0), night("2027-02-09", 0), night("2027-04-05", 3)]);
    expect(text).toContain("Mueller Hut, January 2027: 2 nights full (Saturday 30, Sunday 31)\n\nMueller Hut, February 2027: 1 night full (Tuesday 9)");
    expect(text).not.toContain("April 2027: 0");
  });

  // Anything a routine check can pick up can send an alert, and a full month must not.
  it("never offers a full month to a routine check", async () => {
    expect(keys(await read([night("2027-02-09", 0)]))).toEqual(["bookings.doc.govt.nz/Web/Default.aspx"]);
  });

  it("makes a night that opens, or gains a bed, a new entry", async () => {
    const full = keys(await read([night("2027-02-09", 0), night("2027-02-10", 0)]));
    const one = keys(await read([night("2027-02-09", 1), night("2027-02-10", 0)]));
    const two = keys(await read([night("2027-02-09", 2), night("2027-02-10", 0)]));
    expect(one.filter((k) => !full.includes(k))).toHaveLength(1);
    expect(two.filter((k) => !one.includes(k))).toHaveLength(1);
  });

  // 28 bunks going one by one would otherwise be 28 alerts.
  it("does not make a new entry of a night with plenty of room that loses a bed", async () => {
    expect(keys(await read([night("2027-04-28", 28)]))).toEqual(keys(await read([night("2027-04-28", 7)])));
    expect(keys(await read([night("2027-04-28", 7)]))).not.toEqual(keys(await read([night("2027-04-28", 5)])));
  });

  it("reads the same text from the same nights, whatever DOC's build time says", async () => {
    const nights = [night("2027-01-01", 0), night("2027-01-03", 1)];
    expect(await read(nights)).toBe(await read(nights));
  });

  // Under 200 characters, a check calls the page empty and fails.
  it("still has something to read when every night is full", async () => {
    expect((await read([night("2027-01-01", 0)])).length).toBeGreaterThan(200);
  });

  it("gives the nights to draw as a calendar", async () => {
    const nights = [night("2027-01-01", 0), night("2027-01-03", 1), night("2027-05-03", 28, { IsAvailable: false, InSeason: false })];
    expect((await readDocHut(HUT, async () => page(grid(nights)), NOW))!.calendar)
      .toEqual({ title: "Mueller Hut", dates: ["2027-01-01", "2027-01-03", "2027-05-03"], open: ["2027-01-03"], full: ["2027-01-01"] });
  });

  it("links each night to the hut's booking page", async () => {
    const { candidates } = readPage(await read([night("2027-01-03", 1)]), {});
    expect(new URL(candidates[1]!.url!).hash).toBe("#!park/747/2487");
  });

  it("reports the user's own address, and passes a block on", async () => {
    expect(await readDocHut(HUT, async () => page("", { blocked: true, blockReason: "captcha" }), NOW)).toMatchObject({ url: HUT, blocked: true });
    expect((await readDocHut(HUT, async () => page(grid([night("2027-01-03", 1)])), NOW))!.url).toBe(HUT);
  });

  // A campsite read as a page showed three full weeks, so a user was told
  // there was nothing while most nights in March were free.
  it("counts sites, not people, where DOC lets by the site", async () => {
    const bySite = grid([night("2027-03-09", 15), night("2027-03-10", 0)], { Name: "White Horse Hill Campsite", EnableCheckOccupancy: false });
    const { text } = (await readDocHut(HUT, async () => page(bySite), NOW))!;
    expect(readPage(text, {}).candidates.map((c) => c.title)).toEqual(["White Horse Hill Campsite", "White Horse Hill Campsite, Tuesday 9 March 2027: 15 free"]);
    expect(text).toContain("sites or rooms, not people");
  });

  it("leaves any other site to be read as a page", async () => {
    const scrape = vi.fn();
    expect(await readDocHut("https://shop.test/", scrape, NOW)).toBeNull();
    expect(scrape).not.toHaveBeenCalled();
  });

  // Reading the page instead would record its menu as the hut's nights, and
  // the next good check would alert on every open night as new.
  it("fails the check when DOC's data cannot be read", async () => {
    for (const text of [grid([]), "<html>Down for maintenance</html>", "{}"]) {
      await expect(readDocHut(HUT, async () => page(text), NOW)).rejects.toThrow("DOC's availability data");
    }
  });

  // "Page not found" stops a monitor for good and tells its owner the page went away.
  it("does not call the hut's page gone when only the data has moved", async () => {
    const gone = async () => { throw new Error(`${PAGE_NOT_FOUND} (HTTP 404). The shop may have removed or moved it.`); };
    await expect(readDocHut(HUT, gone, NOW)).rejects.toThrow("DOC's availability data");
  });
});

describe("quick check of a hut", () => {
  // Past the usual 100, the next night along would read as new each day.
  it("returns every open night", async () => {
    const nights = Array.from({ length: 150 }, (_, i) => night(new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10), 7));
    const text = await read(nights);
    vi.mocked(scrapeUrl).mockResolvedValueOnce(page(text));
    const res = await quickCheckRoutes.request("/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: HUT, matchConditions: {} }) });
    expect((await res.json()).candidates).toHaveLength(151);
  });
});
