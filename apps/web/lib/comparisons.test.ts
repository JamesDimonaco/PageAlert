import { afterEach, expect, test, vi } from "vitest";
import sitemap from "@/app/sitemap";
import { PLANS } from "@/lib/plans";
import { COMPARISONS, comparisonTable } from "./comparisons";

afterEach(() => {
  vi.doUnmock("@/lib/plans");
  vi.resetModules();
});

// A page missing from the sitemap is slow to be found, and a new competitor
// added to the data would otherwise ship unlisted.
test("the sitemap lists the comparison index and every comparison page", () => {
  const urls = sitemap().map((entry) => entry.url);
  expect(urls).toContain("https://pagealert.io/vs");
  for (const c of COMPARISONS) expect(urls).toContain(`https://pagealert.io/vs/${c.slug}`);
});

// Google cuts titles near 60 characters and descriptions near 160, and two
// pages with the same title compete with each other.
test("each page has its own title and description, short enough to show in full", () => {
  const titles = COMPARISONS.map((c) => c.title);
  const descriptions = COMPARISONS.map((c) => c.description);
  expect(new Set(titles).size).toBe(titles.length);
  expect(new Set(descriptions).size).toBe(descriptions.length);
  for (const c of COMPARISONS) {
    expect(c.title.length, c.title).toBeLessThanOrEqual(60);
    expect(c.description.length, c.description).toBeLessThanOrEqual(160);
    expect(c.description.length, c.description).toBeGreaterThanOrEqual(120);
  }
});

// A claim about a competitor we can't trace to their own site is a claim we
// can't defend. Every cell names the page it came from and when we read it.
test("every competitor fact cites the competitor's own site and a check date", () => {
  for (const c of COMPARISONS) {
    expect(c.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(Number.isNaN(Date.parse(c.checked))).toBe(false);
    const ownHost = new URL(c.website).hostname.replace(/^www\./, "");
    for (const row of comparisonTable(c)) {
      const source = new URL(row.source);
      const host = source.hostname.replace(/^www\./, "");
      expect(source.protocol).toBe("https:");
      expect(host === ownHost || host.endsWith(`.${ownHost}`), `${c.slug}: ${row.label} cites ${row.source}`).toBe(true);
    }
  }
});

// The free plan's check interval is changing. Copy that hard-codes it would
// quietly go stale on every comparison page.
test("PageAlert's plan facts follow PLANS, not copy written into the pages", async () => {
  vi.resetModules();
  const actual = await vi.importActual<typeof import("@/lib/plans")>("@/lib/plans");
  const free = actual.PLANS[0]!;
  vi.doMock("@/lib/plans", () => ({
    ...actual,
    PLANS: [
      {
        ...free,
        features: free.features.map((f) =>
          /check interval/.test(f.text) ? { text: "6 hour check interval" } : f
        ),
      },
      ...actual.PLANS.slice(1),
    ],
  }));
  const mocked = await import("./comparisons");
  const everything = JSON.stringify(
    mocked.COMPARISONS.map((c) => ({ ...c, table: mocked.comparisonTable(c) }))
  );
  expect(everything).toContain("6 hour check interval");
  expect(everything).not.toMatch(/1 hour|1-hour|hourly|every hour/i);
});

// "Where X is stronger" says Visualping, Distill and PageCrawl have bigger free
// plans and Visualping checks faster. Those sentences read PageAlert's numbers
// from PLANS, so a plan change could make them false while still rendering.
test("the claims that rivals beat PageAlert still hold against PLANS", () => {
  const featureNumber = (slug: string | undefined, pattern: RegExp) =>
    parseInt(PLANS.find((p) => p.slug === slug)!.features.find((f) => pattern.test(f.text))!.text, 10);
  // Visualping's free plan has 5 pages, PageCrawl's 6, Distill's 25.
  expect(featureNumber(undefined, /monitors$/)).toBeLessThan(5);
  // Visualping's fastest check is every 2 minutes.
  expect(featureNumber("max", /check interval$/)).toBeGreaterThan(2);
});
