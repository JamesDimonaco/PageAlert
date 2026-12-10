import { describe, expect, it, vi } from "vitest";

const PAGE = "Kingston FURY 16GB £199. ".repeat(20);

vi.mock("../services/scraper.js", () => ({
  FALLBACK_PROVIDER_ERROR: "Fallback provider",
  scrapeUrl: vi.fn(async () => ({ url: "https://shop.test/ram", text: PAGE, title: "RAM", scrapedAt: "2026-12-10T00:00:00.000Z" })),
}));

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
});
