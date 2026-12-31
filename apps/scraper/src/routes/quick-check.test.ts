import { describe, expect, it, vi } from "vitest";

const ENTRY = "Kingston FURY 16GB £199. ";
const PAGE = ENTRY.repeat(20);
const scraped = (text: string) => ({ url: "https://shop.test/ram", text, title: "RAM", scrapedAt: "2026-12-10T00:00:00.000Z" });

const PageGone = vi.hoisted(() => class extends Error {
  constructor(status: number, readonly picture?: object) {
    super(`Page not found (HTTP ${status}). The shop may have removed or moved it.`);
  }
});

vi.mock("../services/scraper.js", () => ({
  FALLBACK_PROVIDER_ERROR: "Fallback provider",
  ServiceFault: class ServiceFault extends Error {},
  PageGone,
  scrapeUrl: vi.fn(async () => scraped(PAGE)),
}));

const { scrapeUrl, ServiceFault } = await import("../services/scraper.js");
const { quickCheckRoutes } = await import("./quick-check.js");

const post = (extra: Record<string, unknown>) =>
  quickCheckRoutes.request("/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://shop.test/ram", matchConditions: {}, ...extra }),
  });
const check = async (extra: Record<string, unknown>) => (await (await post(extra)).json()) as { accessible: boolean; text?: string };

describe("quick-check route", () => {
  // Scan's addresses run past 150 characters and repeat, which pushed the
  // price and stock out of the part of the entry the AI judges.
  it("sends the entry's price and stock, not its link addresses", async () => {
    const url = `https://shop.test/products/${"a-very-long-slug-".repeat(20)}`;
    const card = `[Kingston FURY 32GB](${url})\nLN1\nKey Specifications [(7)](${url}#reviews)Get it Sunday £234.98Free delivery In stock`;
    vi.mocked(scrapeUrl).mockResolvedValueOnce(scraped(card));
    const body = await check({ matchConditions: { mustInclude: ["32GB"], priceMax: 300 } });
    expect(body).toMatchObject({
      candidates: [{ url, price: 234.98, snippet: "[Kingston FURY 32GB] LN1 Key Specifications [(7)]Get it Sunday £234.98Free delivery In stock" }],
    });
  });

  // Proshop names a card by its whole spec sheet, so the AI saw neither price nor stock.
  it("keeps the price and what stands round it when an entry is too long", async () => {
    const card = (specs: number) => `[Radeon RX 9070 ${"x".repeat(specs)}](https://shop.test/9070)\nOn stock - 2 days\n£899\nBuy ${"more ".repeat(100)}`;
    const snippetOf = async (specs: number) => {
      vi.mocked(scrapeUrl).mockResolvedValueOnce(scraped(card(specs)));
      const { candidates } = (await check({ matchConditions: { mustInclude: ["9070"], priceMax: 900 } })) as unknown as { candidates: { snippet: string }[] };
      return candidates[0]!.snippet;
    };
    const long = await snippetOf(900);
    expect(long).toMatch(/^\[Radeon RX 9070 x+ … x+\] On stock - 2 days £899 Buy more/);
    expect(long).toHaveLength(600);
    vi.mocked(scrapeUrl).mockResolvedValueOnce(scraped(card(900).replace("£899", "1\u00a0299,00 €")));
    const euros = (await check({ matchConditions: { mustInclude: ["9070"], priceMin: 900 } })) as unknown as { candidates: { snippet: string }[] };
    expect(euros.candidates[0]!.snippet).toContain("1\u00a0299,00 €");
    // One with room for them is cut at the end, as before.
    expect(await snippetOf(400)).toMatch(/^\[Radeon RX 9070 x{400}\] On stock - 2 days £899 Buy (?:more )+/);
  });

  // Only the scheduler calls this route, and it waits 90s. See PROXY_WAIT_MS.
  it("gives a routine check 75s to come back through the proxy", async () => {
    await check({ useProxy: true });
    expect(vi.mocked(scrapeUrl)).toHaveBeenLastCalledWith("https://shop.test/ram", expect.objectContaining({ useProxy: true, proxyTimeout: 75_000 }));
  });

  it("hands the scraper what the user is looking for", async () => {
    await check({ about: "Kepler" });
    expect(vi.mocked(scrapeUrl)).toHaveBeenLastCalledWith("https://shop.test/ram", expect.objectContaining({ about: "Kepler" }));
  });

  // The drift refresh hands this text to /api/extract, so the page is fetched once.
  it("sends the page text back when asked", async () => {
    const body = await check({ includeText: true });
    expect(body.accessible).toBe(true);
    expect(body.text).toBe(PAGE);
  });

  // Most checks never read it, and a page's text runs to megabytes.
  it("leaves the text out otherwise", async () => {
    expect(await check({})).not.toHaveProperty("text");
  });

  // Ten checks share one Convex action's 64 MiB, and each holds the text
  // several times over. Past the cap /api/extract fetches the page itself.
  it("keeps back text longer than 250,000 characters", async () => {
    const atCap = ENTRY.repeat(10_000);
    expect(atCap).toHaveLength(250_000);
    vi.mocked(scrapeUrl).mockResolvedValueOnce(scraped(atCap));
    expect((await check({ includeText: true })).text).toHaveLength(250_000);

    vi.mocked(scrapeUrl).mockResolvedValueOnce(scraped(`${atCap}x`));
    const over = await check({ includeText: true });
    expect(over.accessible).toBe(true);
    // Keys, so a failure does not print the page.
    expect(Object.keys(over)).not.toContain("text");
  });

  // Prod, 24/12/2026: beslist.nl never prints the product's exact title, and
  // hashing the whole page there bought 96 reads a day of one unchanged text.
  it("gives an unmatched product the same hash while the text the AI would read is the same", async () => {
    const page = (footer: string) => scraped(`${"nav ".repeat(100)}Headphones £299.00 Out of stock ${"x ".repeat(600)}${footer}`);
    const product = async (footer: string) => {
      vi.mocked(scrapeUrl).mockResolvedValueOnce(page(footer));
      return ((await check({ productTitle: "Sony WH-1000XM5" })) as { product?: { hash: string; matched: boolean } }).product;
    };
    const first = await product("3 people are looking");
    expect(first?.matched).toBe(false);
    expect((await product("8 people are looking"))?.hash).toBe(first?.hash);
  });

  it("sends the picture back whether the page was read, blocked, empty or gone", async () => {
    const picture = { jpeg: "/9j/", of: "hash" };
    vi.mocked(scrapeUrl).mockResolvedValueOnce({ ...scraped(PAGE), picture });
    expect(await check({ pictureUnless: "old" })).toMatchObject({ accessible: true, picture });
    expect(vi.mocked(scrapeUrl)).toHaveBeenLastCalledWith("https://shop.test/ram", expect.objectContaining({ pictureUnless: "old" }));
    vi.mocked(scrapeUrl).mockResolvedValueOnce({ ...scraped(PAGE), blocked: true, picture });
    expect(await check({})).toMatchObject({ blocked: true, picture });
    vi.mocked(scrapeUrl).mockResolvedValueOnce({ ...scraped("x"), picture });
    expect(await check({})).toMatchObject({ accessible: false, picture });
    vi.mocked(scrapeUrl).mockRejectedValueOnce(new PageGone(404, picture));
    expect(await check({})).toMatchObject({ message: expect.stringMatching(/^Page not found \(HTTP 404\)/), picture });
  });

  // The web app counts a failed check against the monitor and, on the
  // third, emails its owner. A fault of the scraper's own is not the page's,
  // so it says so in a field an older web app ignores.
  it("marks a fault of the scraper's own as a service fault", async () => {
    vi.mocked(scrapeUrl).mockRejectedValueOnce(new ServiceFault("browserType.launch: Executable doesn't exist"));
    const res = await post({});
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: "check_failed", fault: "service" });
  });

  it("does not mark a page that failed to load", async () => {
    vi.mocked(scrapeUrl).mockRejectedValueOnce(new Error("page.goto: net::ERR_CONNECTION_REFUSED"));
    const res = await post({});
    expect(res.status).toBe(500);
    expect(await res.json()).not.toHaveProperty("fault");
  });
});
