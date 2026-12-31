import { describe, expect, it, vi } from "vitest";

vi.mock("../services/scraper.js", () => ({
  FALLBACK_PROVIDER_ERROR: "Fallback provider error",
  scrapeUrl: vi.fn(),
}));

const { scrapeRoutes } = await import("./scrape.js");
const { scrapeUrl } = await import("../services/scraper.js");

async function scrapeFailingWith(message: string, useProxy?: boolean) {
  vi.mocked(scrapeUrl).mockRejectedValueOnce(new Error(message));
  const res = await scrapeRoutes.request("/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://shop.test/item", useProxy }),
  });
  return { status: res.status, message: ((await res.json()) as { message: string }).message };
}

// A Great Walk's link does not say which walk. Dropped here, every one would be asked about.
it("hands the scraper what the user is looking for", async () => {
  vi.mocked(scrapeUrl).mockResolvedValueOnce({ url: "", text: "", title: "", scrapedAt: "" });
  await scrapeRoutes.request("/", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: "https://shop.test/item", about: "Kepler" }) });
  expect(scrapeUrl).toHaveBeenLastCalledWith("https://shop.test/item", expect.objectContaining({ about: "Kepler" }));
});

// A first scan shows this message and saves it as the monitor's error. The
// scheduler parks a gone page and treats a slow one as a block by these exact
// words, so "Scrape failed" hid the reason and skipped both.
describe("scrape route errors", () => {
  it("passes a gone page's message through as a 404", async () => {
    expect(await scrapeFailingWith("Page not found (HTTP 404). The shop may have removed or moved it.")).toEqual({
      status: 404,
      message: "Page not found (HTTP 404). The shop may have removed or moved it.",
    });
  });

  it("reports a timeout in the quick check's words, without the internal text", async () => {
    expect(await scrapeFailingWith("page.goto: Timeout 30000ms exceeded.")).toEqual({
      status: 504,
      message: "Page took too long to load. The site may be slow or blocking automated access.",
    });
    expect(await scrapeFailingWith("The operation was aborted due to timeout", true)).toEqual({
      status: 504,
      message: "Page took too long to load, even through the proxy.",
    });
  });

  it("still hides anything else", async () => {
    expect(await scrapeFailingWith("browserType.launch: secret path /opt/x")).toEqual({ status: 500, message: "Scrape failed" });
  });
});
