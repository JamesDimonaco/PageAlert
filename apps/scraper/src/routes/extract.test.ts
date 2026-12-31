import { describe, expect, it, vi } from "vitest";

const soldOut = { title: "Kingston FURY 16GB", price: 199, url: "https://shop.test/ram", inStock: null };
const wanted = { title: "Corsair Vengeance 16GB", price: 179, url: "https://shop.test/corsair", inStock: true };

const PageGone = vi.hoisted(() => class extends Error {
  constructor(status: number, readonly picture?: object) {
    super(`Page not found (HTTP ${status}). The shop may have removed or moved it.`);
  }
});

vi.mock("../services/scraper.js", () => ({
  FALLBACK_PROVIDER_ERROR: "Fallback provider",
  ServiceFault: class ServiceFault extends Error {},
  PageGone,
  scrapeUrl: vi.fn(async () => ({ text: "page", scrapedAt: "2026-11-14T00:00:00.000Z", blocked: false })),
}));
vi.mock("../services/extractor.js", () => ({
  extractWithAI: vi.fn(async () => ({
    schema: { fields: {}, items: [soldOut, wanted], matchConditions: { inStockOnly: true } },
    matches: [soldOut, wanted],
  })),
  scoreCandidates: vi.fn(async (candidates: { title: string }[]) =>
    candidates.map((c) => ({
      ...c,
      matchScore: 90,
      matchReason: "",
      stock: { inStock: c.title !== soldOut.title, price: null, currency: null },
    }))
  ),
}));

const { extractRoutes } = await import("./extract.js");
const { extractWithAI } = await import("../services/extractor.js");
const { scrapeUrl, ServiceFault } = await import("../services/scraper.js");

describe("extract route", () => {
  // Every first scan, preview and full re-read comes through here, so the
  // judging has to happen here for all of them.
  it("returns only the matches the scorer passes, with the sold-out one marked in the items", async () => {
    const res = await extractRoutes.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://shop.test/ram-list", prompt: "16GB RAM in stock" }),
    });
    const body = (await res.json()) as { matches: { title: string }[]; schema: { items: { inStock: unknown }[] } };
    expect(res.status).toBe(200);
    expect(body.matches.map((m) => m.title)).toEqual([wanted.title]);
    expect(body.schema.items.map((i) => i.inStock)).toEqual([false, true]);
  });

  // A walk is often named only in the monitor's name.
  it("hands the scraper the name and the prompt, or the words it was sent", async () => {
    const send = (extra: object) => extractRoutes.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://shop.test/form", prompt: "luxmore hut", ...extra }),
    });
    await send({ name: "Kepler" });
    expect(scrapeUrl).toHaveBeenLastCalledWith("https://shop.test/form", expect.objectContaining({ about: "Kepler luxmore hut" }));
    await send({ about: "Heaphy luxmore hut" });
    expect(scrapeUrl).toHaveBeenLastCalledWith("https://shop.test/form", expect.objectContaining({ about: "Heaphy luxmore hut" }));
  });

  // The scheduler shows this message as the monitor's error. "Extraction
  // failed" would hide that the listing was removed.
  it("passes a gone page's message through as a 404", async () => {
    vi.mocked(scrapeUrl).mockRejectedValueOnce(new Error("Page not found (HTTP 404). The shop may have removed or moved it."));
    const res = await extractRoutes.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://shop.test/gone", prompt: "in stock" }),
    });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { message: string }).message).toMatch(/^Page not found \(HTTP 404\)/);
  });

  // A monitor whose first scan failed is retried here, not by a quick check.
  it("sends the picture back whether the page was read, blocked or gone", async () => {
    const picture = { jpeg: "/9j/", of: "hash" };
    const send = async (extra = {}) => (await extractRoutes.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://shop.test/ram-list", prompt: "in stock", pictureUnless: "old", ...extra }),
    })).json();
    const page = { url: "", title: "", text: "page", scrapedAt: "2026-11-14T00:00:00.000Z", picture };
    vi.mocked(scrapeUrl).mockResolvedValueOnce(page);
    expect(await send()).toMatchObject({ totalItems: 2, picture });
    expect(scrapeUrl).toHaveBeenLastCalledWith("https://shop.test/ram-list", expect.objectContaining({ pictureUnless: "old" }));
    vi.mocked(scrapeUrl).mockResolvedValueOnce({ ...page, blocked: true });
    expect(await send()).toMatchObject({ error: "blocked", picture });
    vi.mocked(scrapeUrl).mockResolvedValueOnce({ ...page, blocked: true });
    expect(await send({ skipBlockCheck: true })).toMatchObject({ totalItems: 2, blocked: true, picture });
    vi.mocked(extractWithAI).mockRejectedValueOnce(new Error("overloaded"));
    vi.mocked(scrapeUrl).mockResolvedValueOnce({ ...page, blocked: true });
    expect(await send({ skipBlockCheck: true })).toMatchObject({ error: "extract_failed", picture });
    // The page was fine, so its picture is not of a failure
    vi.mocked(extractWithAI).mockRejectedValueOnce(new Error("overloaded"));
    vi.mocked(scrapeUrl).mockResolvedValueOnce(page);
    expect(await send()).not.toHaveProperty("picture");
    vi.mocked(scrapeUrl).mockRejectedValueOnce(new PageGone(404, picture));
    expect(await send()).toMatchObject({ error: "extract_failed", picture });
  });

  // The scheduler's third attempt on a paid plan comes through here.
  it("marks a fault of the scraper's own as a service fault", async () => {
    vi.mocked(scrapeUrl).mockRejectedValueOnce(new ServiceFault("browserType.launch: Executable doesn't exist"));
    const res = await extractRoutes.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://shop.test/ram-list", prompt: "in stock" }),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: "extract_failed", fault: "service" });
  });
});
