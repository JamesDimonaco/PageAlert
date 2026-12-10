import { describe, expect, it } from "vitest";
import { applyMatchConditions } from "./match";
import { alertsOnScore, findPrices, matchPageSegments, segmentPage } from "./segment";
import { canonicalUrl } from "./url-identity";

/**
 * A listing page holding one cheap accessory and one expensive laptop — the
 * shape that produced the false alerts this module exists to stop.
 */
const LISTING = `
Results for laptop
[Laptop sleeve 13 inch](https://shop.test/sleeve)
£24.99
In stock
[MacBook Pro M4 Max 16 inch](https://shop.test/mbp)
£3,499.00
In stock
[Refurbished ThinkPad X1](https://shop.test/x1)
£450.00
In stock
`;

describe("segmentPage", () => {
  it("gives one block per link and drops the chrome above the first", () => {
    const segments = segmentPage(LISTING);
    expect(segments.map((s) => s.url)).toEqual([
      "https://shop.test/sleeve",
      "https://shop.test/mbp",
      "https://shop.test/x1",
    ]);
    expect(segments[0]!.text).not.toContain("Results for laptop");
    expect(segments[1]!.text).toContain("£3,499.00");
  });

  it("treats a page with no links as a single block", () => {
    const segments = segmentPage("Out of stock");
    expect(segments).toEqual([{ url: null, title: "", text: "Out of stock" }]);
  });

  it("takes the entry title from the link text", () => {
    expect(segmentPage(LISTING).map((s) => s.title)).toEqual([
      "Laptop sleeve 13 inch",
      "MacBook Pro M4 Max 16 inch",
      "Refurbished ThinkPad X1",
    ]);
  });
});

describe("findPrices", () => {
  it("reads non-dollar currencies", () => {
    expect(findPrices("£24.99 and €1,200 and $3.50 and 99 USD")).toEqual([
      24.99, 1200, 3.5, 99,
    ]);
  });

  // Every value here is what main read before European formats were added,
  // taken by running main's parser. A UK or US shop must read exactly as before.
  it.each([
    ["£24.99", [24.99]],
    ["£1,299.00", [1299]],
    ["£1,299", [1299]],
    ["£5", [5]],
    ["£ 5", [5]],
    ["£0.99", [0.99]],
    ["£10,000", [10000]],
    ["£1,234,567.89", [1234567.89]],
    ["£19.99 inc. VAT", [19.99]],
    ["Was £49.99 Now £29.99", [49.99, 29.99]],
    ["RRP £120.00 Save £20.00", [120, 20]],
    ["£24.99\n", [24.99]],
    ["Price\n£24.99", [24.99]],
    ["£\n24.99", [24.99]],
    ["From £9.99/month", [9.99]],
    ["£3.50 delivery", [3.5]],
    ["2 for £10", [10]],
    ["£12.5", [12.5]],
    ["£1.5m", [1.5]],
    ["Only £299!", [299]],
    ["(£12.99)", [12.99]],
    ["£99.00 - £149.00", [99, 149]],
    ["£49.99 £39.99", [49.99, 39.99]],
    ["Qty 1 £49.99\nQty 2 £19.99", [49.99, 19.99]],
    ["12 GBP", [12]],
    ["99.99 GBP", [99.99]],
    ["1,299 GBP", [1299]],
    ["1,299.00 gbp", [1299]],
    ["$5", [5]],
    ["$49.99", [49.99]],
    ["$1,299", [1299]],
    ["$1,299.99", [1299.99]],
    ["$ 19", [19]],
    ["$0.99", [0.99]],
    ["$10,000.00", [10000]],
    ["US$49.99", [49.99]],
    ["CA$1,299.00", [1299]],
    ["A$249", [249]],
    ["$49.99 USD", [49.99]],
    ["49.99 USD", [49.99]],
    ["1,000 USD", [1000]],
    ["99 AUD", [99]],
    ["120 CAD", [120]],
    ["$19.95/mo", [19.95]],
    ["Save $50 on orders over $200", [50, 200]],
    ["$1.5k", [1.5]],
    ["$49.99 - $99.99", [49.99, 99.99]],
    ["Starting at $9", [9]],
    ["$12,345,678", [12345678]],
    ["Was: $129.99\nNow: $99.99", [129.99, 99.99]],
    ["$3.50 each", [3.5]],
    ["$100.00 off", [100]],
    ["$7.5", [7.5]],
    ["£1.250m", [1.25]],
    ["£3\u00a0250g", [3]],
    ["$1\u00a0500 off", [1]],
    ["$ 49.99 USD", [49.99]],
    ["iPhone 15 $799.00 USD", [799]],
    ["Pack of 3 $12.00 USD", [12]],
    ["Qty 1 $49.99 USD\nQty 2 $19.99 USD", [49.99, 19.99]],
  ] as [string, number[]][])("reads the UK or US price %j as it always did", (text, prices) => {
    expect(findPrices(text)).toEqual(prices);
  });

  // Fuel, energy and unit prices have three decimals or more. Pounds and
  // dollars write the decimal mark as a dot, so one dot is never a thousands
  // mark there: "£1.459 per litre" read as 1459 is a thousand times out.
  it.each([
    ["£1.459 per litre", [1.459]],
    ["$3.459/gal", [3.459]],
    ["$1.299", [1.299]],
    ["£10.999", [10.999]],
    ["1.299 USD", [1.299]],
    ["$12.3456", [12.3456]],
    ["$1,234.5678", [1234.5678]],
    ["$64,231.123", [64231.123]],
    ["$12345.678", [12345.678]],
    // A second mark settles it: these dots group thousands.
    ["$1.234.567", [1234567]],
    ["$1.299,00", [1299]],
    // Nothing groups thousands under a leading zero, in any currency.
    ["$0.125 each", [0.125]],
    ["£0.245 per kWh", [0.245]],
    ["$0.005", [0.005]],
    ["€0,125", [0.125]],
    ["€0.999", [0.999]],
    ["0,289 €/kWh", [0.289]],
    ["0,999 €", [0.999]],
    // Nor after four digits or more.
    ["12345,678 €", [12345.678]],
    // Still ambiguous, and read as thousands: a euro price of 1 or more with
    // three decimals looks the same as "€1.299" for a laptop.
    ["€1.459", [1459]],
    ["1,459 €/l", [1459]],
    ["€ 2,159", [2159]],
  ] as [string, number[]][])("reads the decimals of %j as %j", (text, prices) => {
    expect(findPrices(text)).toEqual(prices);
  });

  // The ambiguous ones. One mark followed by exactly three digits groups
  // thousands, except a dot after a pound or dollar amount. Any other count of
  // digits after the last mark is the decimal part.
  it.each([
    ["€1.299", [1299]],
    ["1.299 €", [1299]],
    ["€1,299", [1299]],
    ["£1,299", [1299]],
    ["1.299,00 €", [1299]],
    ["1,299.00 €", [1299]],
    ["1.234.567,89 €", [1234567.89]],
    ["€1.234.567,89", [1234567.89]],
    ["€1.000", [1000]],
    ["€1.00", [1]],
    ["€1.0", [1]],
    ["€12,5", [12.5]],
    ["€12,50", [12.5]],
    ["0,99 €", [0.99]],
    ["1299€", [1299]],
    ["1.299 EUR", [1299]],
    ["1.299 eur", [1299]],
    ["1.299,00 € inkl. MwSt.", [1299]],
    ["10,00 € - 20,00 €", [10, 20]],
    ["Statt 59,99 € jetzt 49,99 €", [59.99, 49.99]],
    ["€ 99,-", [99]],
    ["99,- €", [99]],
    ["99.- €", [99]],
    ["99,– €", [99]],
    ["1.299,— €", [1299]],
    ["€ 99,–", [99]],
    // A minus sign is not read, as before: a discount line reads as a price.
    ["-5,00 €", [5]],
    // Thousands grouped by a no-break space, as French shops write them. A
    // plain space never groups: it is far more often the end of a title.
    ["1 299,00 €", [299]],
    ["PlayStation 5 549,99 €", [549.99]],
    ["iPhone 15 799,00 €", [799]],
    ["Galaxy S24 899 €", [899]],
    ["Menge 2 499,00 €", [499]],
    ["1\u00a0299,00 €", [1299]],
    ["1\u202f299,00 €", [1299]],
    ["1\u00a0299,00 EUR", [1299]],
    ["1 299,00 EUR", [299]],
    ["£3 250g", [3]],
    // Never part of a longer number: a wrong price is worse than none.
    ["$1,23,456", []],
    ["1,23,456 €", []],
    [`${"9".repeat(400)} €`, []],
    [`$${"9".repeat(400)}`, []],
    // Not read, as before: a currency code before the number, Swiss and Indian grouping.
    ["EUR 1.299", []],
    ["CHF 1'299.00", []],
    ["₹1,23,456.00", []],
  ] as [string, number[]][])("reads %j as %j", (text, prices) => {
    expect(findPrices(text)).toEqual(prices);
  });
});

describe("matchPageSegments", () => {
  // Run against the old pattern: "€ 49,99" read as 4999, "€1.299,00" as
  // 1.29, "1.299,00 €" as nothing and "299,95 EUR" as 29995. An "under €100"
  // monitor on a German or Dutch shop dropped its real matches, and a €1.299
  // laptop passed the filter.
  it.each([
    ["€ 49,99", [49.99]],
    ["€1.299,00", [1299]],
    ["1.299,00 €", [1299]],
    ["299,95 EUR", [299.95]],
    ["49,99 €", [49.99]],
    ["1\u00a0299,00 €", [1299]],
    ["€1.299", [1299]],
    // The same amounts written the other way still read as before.
    ["£1,299.00", [1299]],
    ["$1,299", [1299]],
    ["£24.99", [24.99]],
    ["$5", [5]],
    ["12 GBP", [12]],
  ])("reads %j as %j", (text, prices) => {
    expect(findPrices(text)).toEqual(prices);
  });

  // "Qty 1 $49.99" must not read the quantity as a price because a $ follows
  // it. A symbol with a number on both sides reads the way round the rest of
  // the page writes its prices, and symbol-first when the page does not say.
  it("reads a symbol between two numbers the way round that page writes its prices", () => {
    expect(findPrices("Qty 1 $49.99\nQty 2 $19.99\nQty 1 $5.00")).toEqual([49.99, 19.99, 5]);
    expect(findPrices("79,99 € 59,99 €\n12,50 €")).toEqual([79.99, 59.99, 12.5]);
    expect(findPrices("49,99 € 2 Stück\n19,99 €\n5,00 €")).toEqual([49.99, 19.99, 5]);
    expect(findPrices("Qty 1 $49.99\n$5.00 shipping\n$7.00 tax\nTop 10 $ deals")).toEqual([49.99, 5, 7, 10]);
  });

  it("does not read a number on the line above a symbol as its price", () => {
    expect(findPrices("Maat 16\n€ 12,50\nMaat 14\n€ 9,99\nVerzending 4,95 €")).toEqual([12.5, 9.99, 4.95]);
  });

  // A review count or a warranty line under the price starts with a number.
  // Read symbol-first, a €1.299 laptop was a 24 euro one.
  it("does not read a number on the line below a price as the price", () => {
    expect(findPrices("1.299,00 €\n24 Bewertungen")).toEqual([1299]);
    expect(findPrices("1.299,00 €\n3 Jahre Garantie\n49,99 €\n12 Bewertungen")).toEqual([1299, 49.99]);
  });

  // Each price is read from its own symbol. Counting hits across the page let
  // one banner, or one item with no review count, change every other price.
  it("reads a price the same whatever else is on the page", () => {
    const item = "49,99 €\n12 Bewertungen";
    expect(findPrices(item)).toEqual([49.99]);
    expect(findPrices(`${item}\n19,99 €\nNeu`)).toEqual([49.99, 19.99]);
    expect(findPrices(`Gratis Versand ab €50\n${item}`)).toEqual([50, 49.99]);
  });

  // A run of three-digit numbers took minutes: every one started a thousands
  // group that ran to the end of the page.
  it("reads a page of three-digit numbers in linear time", () => {
    const page = "123\u00a0".repeat(32_000);
    const started = performance.now();
    expect(findPrices(page)).toEqual([]);
    expect(findPrices(page.replaceAll("\u00a0", " "))).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("applies a price limit when a review count follows each price", () => {
    const page = [
      "[Laptop Pro 16](https://shop.test/laptop)",
      "1.299,00 €",
      "24 Bewertungen",
      "[Laptop sleeve](https://shop.test/sleeve)",
      "49,99 €",
      "3 Bewertungen",
    ].join("\n");
    expect(
      matchPageSegments(page, { mustInclude: ["laptop"], priceMax: 100 }).map((m) => [m.title, m.pricesInRange])
    ).toEqual([["Laptop sleeve", [49.99]]]);
  });

  it("applies a price limit on a page that writes prices the European way", () => {
    const page = [
      "[Laptop Pro 16](https://shop.test/laptop)",
      "1.299,00 €",
      "[Laptop sleeve](https://shop.test/sleeve)",
      "49,99 €",
    ].join("\n");
    expect(matchPageSegments(page, { mustInclude: ["laptop"], priceMax: 100 }).map((m) => m.title)).toEqual(["Laptop sleeve"]);
  });

  it("does not pair one entry's keyword with another entry's price", () => {
    const matches = matchPageSegments(LISTING, {
      mustInclude: ["macbook"],
      priceMax: 500,
    });
    expect(matches).toEqual([]);
  });

  it("still matches when both facts come from the same entry", () => {
    const matches = matchPageSegments(LISTING, {
      mustInclude: ["macbook"],
      priceMax: 4000,
    });
    expect(matches.map((m) => m.url)).toEqual(["https://shop.test/mbp"]);
    expect(matches[0]!.pricesInRange).toEqual([3499]);
  });

  it("rejects an entry carrying no price when a price filter is set", () => {
    const matches = matchPageSegments(
      `[Sold out item](https://shop.test/a)\nCurrently unavailable\n[Other](https://shop.test/b)\n£10`,
      { mustInclude: ["sold out"], priceMax: 100 }
    );
    expect(matches).toEqual([]);
  });

  it("falls back to page-level prices when no entry carries one", () => {
    // Price sits above the link that names the item, so no block holds both.
    const matches = matchPageSegments(
      `£299\n[Nice Chair](https://shop.test/chair)\nFree delivery`,
      { mustInclude: ["chair"], priceMax: 400 }
    );
    expect(matches.map((m) => m.url)).toEqual(["https://shop.test/chair"]);
  });

  it("reads the link target for includes but not for excludes", () => {
    // Listing markup truncates link text, so the slug is often the only place
    // the full title survives; an exclude firing on one drops a wanted listing.
    const page = `[Red kettle](https://shop.test/black-friday/kettle)\n£40`;
    expect(matchPageSegments(page, { mustInclude: ["black"] })).toHaveLength(1);
    expect(matchPageSegments(page, { mustExclude: ["black"] })).toHaveLength(1);
  });

  it("matches a title that only the link target spells out in full", () => {
    const page = `[A Light in the ...](https://books.test/a-light-in-the-attic_1000/)\n£51.77`;
    const matches = matchPageSegments(page, { mustInclude: ["light-in-the-attic"], priceMax: 60 });
    expect(matches).toHaveLength(1);
  });

  it("attributes prices correctly when the price sits above the title", () => {
    const page = [
      "£10.00",
      "[Cheap Thing](https://shop.test/cheap)",
      "Free delivery",
      "£2,000.00",
      "[Pricey Thing](https://shop.test/pricey)",
      "Free delivery",
    ].join("\n");

    // The old split handed Cheap Thing the £2,000 sitting below it.
    expect(matchPageSegments(page, { mustInclude: ["cheap"], priceMax: 50 }))
      .toHaveLength(1);
    expect(matchPageSegments(page, { mustInclude: ["pricey"], priceMax: 50 }))
      .toEqual([]);
    expect(matchPageSegments(page, { mustInclude: ["pricey"], priceMax: 3000 })[0]!.pricesInRange)
      .toEqual([2000]);
  });

  it("honours excludes within the entry", () => {
    const matches = matchPageSegments(LISTING, {
      mustInclude: ["thinkpad"],
      mustExclude: ["refurbished"],
    });
    expect(matches).toEqual([]);
  });
});

describe("applyMatchConditions", () => {
  it("does not match a keyword against a field name", () => {
    const items = [{ title: "Blue hat", price: 10, url: "https://shop.test/hat" }];
    expect(applyMatchConditions(items, { mustInclude: ["price"] })).toEqual([]);
    expect(applyMatchConditions(items, { mustExclude: ["url"] })).toEqual(items);
  });

  it("drops an item with no price when a price filter is set", () => {
    const items = [{ title: "Mystery box", price: null, url: "https://shop.test/x" }];
    expect(applyMatchConditions(items, { priceMax: 50 })).toEqual([]);
    expect(applyMatchConditions(items, {})).toEqual(items);
  });
});

describe("alertsOnScore", () => {
  it("lets an unjudged entry through", () => {
    // A scoring outage must not retire a real restock into the seen set.
    expect(alertsOnScore(null)).toBe(true);
    expect(alertsOnScore(undefined)).toBe(true);
  });

  it("holds back an entry the judge rejected", () => {
    expect(alertsOnScore(0)).toBe(false);
    expect(alertsOnScore(59)).toBe(false);
    expect(alertsOnScore(60)).toBe(true);
    expect(alertsOnScore(98)).toBe(true);
  });
});

describe("canonicalUrl", () => {
  it("collapses two scrapes of the same Amazon listing to one identity", () => {
    // Real shape: `qid` is a timestamp and `dib` a per-request token, so these
    // two are the same product seen a minute apart.
    const a =
      "https://www.amazon.co.uk/Crucial-Internal/dp/B0DC8RVRBZ/ref=sr_1_6?dib=eyJ2IjoiMSJ9.AAA&dib_tag=se&keywords=ssd&qid=1789400936&sr=8-6";
    const b =
      "https://www.amazon.co.uk/Crucial-Internal/dp/B0DC8RVRBZ/ref=sr_1_9?dib=eyJ2IjoiMSJ9.ZZZ&dib_tag=se&keywords=ssd&qid=1789400999&sr=8-9";
    expect(canonicalUrl(a)).toBe(canonicalUrl(b));
    expect(canonicalUrl(a)).toBe("amazon.co.uk/Crucial-Internal/dp/B0DC8RVRBZ");
  });

  it("collapses a facet link whose token is regenerated per request", () => {
    // Amazon's sidebar filters carry a `ds` token that changes every scrape
    // while the filter they describe stays put.
    const a = "https://www.amazon.co.uk/s?dc=&ds=v1%3aAAAA&k=ssd&rh=p_6%3aA11MV5";
    const b = "https://www.amazon.co.uk/s?dc=&ds=v1%3aZZZZ&k=ssd&rh=p_6%3aA11MV5";
    expect(canonicalUrl(a)).toBe(canonicalUrl(b));
  });

  it("does not merge ids that differ only in case", () => {
    // Folding case would make the second entry read as already seen.
    expect(canonicalUrl("https://shop.test/i?id=aB3")).not.toBe(
      canonicalUrl("https://shop.test/i?id=Ab3")
    );
  });

  it("keeps two different facets apart", () => {
    const a = "https://www.amazon.co.uk/s?ds=v1%3aAAAA&k=ssd&rh=p_6%3aA11MV5";
    const b = "https://www.amazon.co.uk/s?ds=v1%3aAAAA&k=ssd&rh=p_6%3aB99XYZ";
    expect(canonicalUrl(a)).not.toBe(canonicalUrl(b));
  });

  it("keeps a fragment-only difference from splitting one entry in two", () => {
    expect(canonicalUrl("https://shop.test/a?x=1#reviews")).toBe(canonicalUrl("https://shop.test/a?x=1"));
  });

  it("does not merge genuinely different products", () => {
    expect(canonicalUrl("https://shop.test/dp/AAA")).not.toBe(canonicalUrl("https://shop.test/dp/BBB"));
  });

  it("keeps parameters that identify the thing", () => {
    // A listing whose id lives in the query, not the path.
    expect(canonicalUrl("https://shop.test/item?id=42&utm_source=x")).toBe("shop.test/item?id=42");
  });

  it("leaves anything that is not an http URL alone", () => {
    // A key built from a title, not a link. `new URL` reads "Sony:" as a
    // scheme, which handed every brand with the same model one identity.
    expect(canonicalUrl("Sony: WH-1000XM5-249")).toBe("Sony: WH-1000XM5-249");
    expect(canonicalUrl("Sony: WH-1000XM5-249")).not.toBe(canonicalUrl("Bose: WH-1000XM5-249"));
    expect(canonicalUrl("not a url")).toBe("not a url");
    expect(canonicalUrl("")).toBe("");
  });

  it("keeps a parameter that is load-bearing off Amazon", () => {
    expect(canonicalUrl("https://shop.test/list?tag=sale")).not.toBe(
      canonicalUrl("https://shop.test/list?tag=clearance")
    );
  });

  it("keeps the path tail when ref sits mid-path", () => {
    expect(canonicalUrl("https://shop.test/a/ref=x/B0PRODUCT")).toBe("shop.test/a/B0PRODUCT");
  });
});
