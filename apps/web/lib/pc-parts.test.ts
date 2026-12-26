import { expect, test } from "vitest";
import { guessAlertOn, WATCHED_PAGES } from "@prowl/shared";
import sitemap from "@/app/sitemap";
import { PLANS } from "@/lib/plans";
import {
  PART_TEMPLATES,
  PC_PARTS_DESCRIPTION,
  PC_PARTS_FAQ,
  PC_PARTS_TITLE,
  PC_PARTS_URL,
  PRICE_FACTS,
  SCAN_BOARD,
  SCAN_EXAMPLES,
  signUpHref,
  templateHref,
  type PartTemplate,
} from "./pc-parts";

const page = (id: string) => {
  const found = PART_TEMPLATES.find((t) => t.id === id);
  if (!found) throw new Error(`No template ${id}`);
  return found;
};

function params(t: PartTemplate): URLSearchParams {
  const href = templateHref(t);
  // The dashboard layout sends a signed-out visitor to /login?next=<this>, and
  // the login page only follows a same-origin path.
  expect(href.startsWith("/dashboard?")).toBe(true);
  return new URL(href, "https://pagealert.io").searchParams;
}

// The dashboard opens the create sheet from ?try= and ?prompt=, and takes the
// monitor's name from ?name=. A link with any other spelling lands on the
// dashboard and does nothing: a "Watch this" button that leads nowhere.
test("a shop-page template links to the dashboard's try deep link with its name", () => {
  const t = page("rtx-5070-ti-scan");
  if (t.kind !== "page") throw new Error("expected a shop-page template");
  const p = params(t);
  expect(p.get("try")).toBe(t.url);
  expect(p.get("prompt")).toBe(t.prompt);
  expect(p.get("name")).toBe(t.name);
  expect(p.has("find")).toBe(false);
});

// ?find= opens Find a product with the search typed in. With ?try= as well the
// sheet would open twice, once on each tab.
test("a product template links to the dashboard's find deep link", () => {
  const t = page("samsung-990-pro-2tb");
  if (t.kind !== "product") throw new Error("expected a product template");
  const p = params(t);
  expect(p.get("find")).toBe(t.name);
  expect(p.get("prompt")).toBe(t.prompt);
  expect(p.has("try")).toBe(false);
});

// Shop URLs carry their own query strings and prompts carry "&" and "£". One
// unescaped character cuts the prompt short or drops the price from it.
test("every template survives the trip through the query string unchanged", () => {
  for (const t of PART_TEMPLATES) {
    const p = params(t);
    expect(p.get("prompt"), t.id).toBe(t.prompt);
    if (t.kind === "page") expect(p.get("try"), t.id).toBe(t.url);
    else expect(p.get("find"), t.id).toBe(t.name);
  }
});

test("template ids are unique, and every shop page is an https link", () => {
  const ids = PART_TEMPLATES.map((t) => t.id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const t of PART_TEMPLATES) {
    if (t.kind === "page") expect(new URL(t.url).protocol, t.id).toBe("https:");
  }
});

// Each card shows "Price alert" and "Stock alert" badges. Find a product ticks
// its alert boxes from the prompt (guessAlertOn), so a badge the prompt does
// not back up is a promise the product is not set up to keep.
test("a product template's badges match the alerts its prompt switches on", () => {
  for (const t of PART_TEMPLATES) {
    if (t.kind !== "product") continue;
    const guess = guessAlertOn(t.prompt);
    expect(guess.priceDrop || guess.priceBelow !== null, `${t.id} price`).toBe(t.alerts.includes("price"));
    expect(guess.backInStock, `${t.id} stock`).toBe(t.alerts.includes("stock"));
  }
});

// A UK shop template with a dollar target would never match anything.
test("a shop-page template's price target is in the shop's own currency", () => {
  for (const t of PART_TEMPLATES) {
    if (t.kind !== "page") continue;
    const target = guessAlertOn(t.prompt).priceBelow;
    expect(target !== null, `${t.id} has a price target`).toBe(t.alerts.includes("price"));
    if (!target) continue;
    if (t.region === "UK") expect(target.currency, t.id).toBe("GBP");
    else expect(target.symbol, t.id).toBe("$");
    expect(/\bin stock\b/i.test(t.prompt), `${t.id} stock`).toBe(t.alerts.includes("stock"));
  }
});

// The template is the "track this" for the price history of the page with its
// id. On another URL it would watch something other than what the chart shows.
test("each page with a price history has a template on the same shop page", () => {
  for (const watched of WATCHED_PAGES) {
    const t = page(watched.id);
    expect(t.kind === "page" && t.url, watched.id).toBe(watched.url);
  }
});

// The page says what prices are doing. A claim with no dated source is one we
// cannot defend, and one we cannot tell is stale.
test("every price fact and example scan names a source and the day it was read", () => {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  expect(PRICE_FACTS.checked).toMatch(day);
  for (const fact of PRICE_FACTS.facts) {
    expect(fact.sources.length, fact.heading).toBeGreaterThan(0);
    for (const s of fact.sources) {
      expect(new URL(s.url).protocol, s.url).toBe("https:");
      expect(s.date, s.url).toMatch(day);
    }
  }
  for (const example of [SCAN_BOARD, ...SCAN_EXAMPLES]) {
    expect(example.scanned, example.templateId).toMatch(day);
    // An example of a template that has since been removed shows a scan nobody can repeat.
    expect(PART_TEMPLATES.some((t) => t.id === example.templateId), example.templateId).toBe(true);
  }
});

test("the sitemap lists the PC parts page", () => {
  expect(PC_PARTS_URL).toBe("https://pagealert.io/pc-parts");
  expect(sitemap().map((entry) => entry.url)).toContain(PC_PARTS_URL);
});

// Google cuts titles near 60 characters and descriptions near 160.
test("the title and description are short enough to show in full", () => {
  expect(PC_PARTS_TITLE.length).toBeLessThanOrEqual(60);
  expect(PC_PARTS_DESCRIPTION.length).toBeLessThanOrEqual(160);
  expect(PC_PARTS_DESCRIPTION.length).toBeGreaterThanOrEqual(120);
});

// The FAQ tells builders how many monitors the free plan holds and how often
// each plan checks. Those are written into the copy, so a plan change would
// leave the page promising the old numbers.
test("the plan numbers written into the FAQ still hold against PLANS", () => {
  const feature = (slug: string | undefined, pattern: RegExp) =>
    PLANS.find((p) => p.slug === slug)!.features.find((f) => pattern.test(f.text))!.text;
  expect(feature(undefined, /monitors$/)).toBe("3 monitors");
  expect(feature(undefined, /check interval$/)).toBe("6 hour check interval");
  expect(feature("pro", /check interval$/)).toBe("15 minute check interval");
  expect(feature("max", /check interval$/)).toBe("5 minute check interval");
  const faq = PC_PARTS_FAQ.map((entry) => entry.a).join(" ");
  expect(faq).toContain("Free monitors check every 6 hours, Pro every 15 minutes and Max every 5 minutes");
  expect(faq).toContain("The free plan holds 3 monitors");
});

// The board draws the target as a line above every row and says "0 matches".
// A row in stock under the target would be a match the board denies.
test("the hero board's target is the template's, and no listed price beats it", () => {
  const template = page(SCAN_BOARD.templateId);
  expect(guessAlertOn(template.prompt).priceBelow?.amount).toBe(SCAN_BOARD.target / 100);
  for (const row of SCAN_BOARD.rows) {
    if (row.price !== null) expect(row.price, row.title).toBeGreaterThanOrEqual(SCAN_BOARD.target);
  }
});

// A new visitor who clicks a template met "Welcome back" and a sign-in form.
// The template must still open once they have an account.
test("a signed-out visitor signs up, then lands on the template they clicked", () => {
  for (const t of PART_TEMPLATES) {
    const url = new URL(signUpHref(templateHref(t)), "https://pagealert.io");
    expect(url.pathname).toBe("/login");
    expect(url.searchParams.get("mode")).toBe("signup");
    expect(url.searchParams.get("next")).toBe(templateHref(t));
  }
});
