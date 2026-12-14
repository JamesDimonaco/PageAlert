import { describe, expect, it, vi } from "vitest";

const ENTRY = "Kingston FURY 16GB £199. ";
const PAGE = ENTRY.repeat(20);
const scraped = (text: string) => ({ url: "https://shop.test/ram", text, title: "RAM", scrapedAt: "2026-12-10T00:00:00.000Z" });

vi.mock("../services/scraper.js", () => ({
  FALLBACK_PROVIDER_ERROR: "Fallback provider",
  scrapeUrl: vi.fn(async () => scraped(PAGE)),
}));

const { scrapeUrl } = await import("../services/scraper.js");
const { quickCheckRoutes } = await import("./quick-check.js");

const check = async (extra: Record<string, unknown>) => {
  const res = await quickCheckRoutes.request("/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://shop.test/ram", matchConditions: {}, ...extra }),
  });
  return (await res.json()) as { accessible: boolean; text?: string };
};

describe("quick-check route", () => {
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
});
