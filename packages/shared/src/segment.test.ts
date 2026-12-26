import { describe, expect, it } from "vitest";
import { applyMatchConditions } from "./match";
import { alertsOnScore, currencyFits, entryPrices, findPrices, matchPageSegments, segmentPage } from "./segment";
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
    ["£3 250g", [3]],
    ["£3\u00a0250g", [3]],
    ["$1\u00a0500 off", [1]],
    ["$ 49.99 USD", [49.99]],
    ["iPhone 15 $799.00 USD", [799]],
    ["Pack of 3 $12.00 USD", [12]],
    ["Qty 1 $49.99 USD\nQty 2 $19.99 USD", [49.99, 19.99]],
    ["Qty 1 $49.99\nQty 2 $19.99\nQty 1 $5.00", [49.99, 19.99, 5]],
    // Page text often has no gap between a price and what follows it.
    ["£24.9912 reviews", [24.99]],
    ["$49.994.5 out of 5", [49.99]],
    // Three decimals or more are cut to two, never read as thousands.
    ["£1.459 per litre", [1.45]],
    ["$3.459/gal", [3.45]],
    ["$1.299", [1.29]],
    ["£10.999", [10.99]],
    ["$0.125 each", [0.12]],
    ["£0.245 per kWh", [0.24]],
    ["$12.3456", [12.34]],
    ["$64,231.123", [64231.12]],
    ["$1,23,456", [123456]],
    // A number before a pound or dollar sign is not its price.
    ["Top 10 $ deals", []],
    ["Qty 1 $  49.99", []],
    ["4.5 $$ Italian", []],
    ["1 299,00 $", []],
    [`$${"9".repeat(400)}`, []],
  ] as [string, number[]][])("reads the UK or US price %j as it always did", (text, prices) => {
    expect(findPrices(text)).toEqual(prices);
  });

  // The pattern every page was read with before euros got their own.
  const OLD_PRICE_RE =
    /[$£€]\s?(\d[\d,]*(?:\.\d{1,2})?)|(\d[\d,]*(?:\.\d{1,2})?)\s?(?:USD|GBP|EUR|AUD|CAD)\b/gi;

  it("reads any text with no euros in it exactly as the old pattern did", () => {
    const pieces = [..."0123456789", "$", "£", " ", "\n", ",", ".", "-", "x", "USD", "gbp", "AUD", "CAD", "\u00a0"];
    let seed = 1;
    const below = (n: number) => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return Math.floor((seed / 2 ** 32) * n);
    };
    for (let i = 0; i < 5000; i++) {
      const text = Array.from({ length: 1 + below(24) }, () => pieces[below(pieces.length)]).join("");
      // Prices the old pattern had no way to read: "249:-", "GBP 49.99".
      if (/[,:]-|(?:USD|GBP|AUD|CAD)\s?\d/i.test(text)) continue;
      const old = [...text.matchAll(OLD_PRICE_RE)].map((m) => parseFloat((m[1] ?? m[2])!.replace(/,/g, "")));
      expect(findPrices(text), JSON.stringify(text)).toEqual(old);
    }
  });

  // The old pattern read "€ 49,99" as 4999, "€1.299,00" as 1.29, "1.299,00 €"
  // as nothing and "299,95 EUR" as 29995. An "under €100" monitor on a German
  // or Dutch shop dropped its real matches, and a €1.299 laptop passed.
  //
  // One mark followed by exactly three digits groups thousands. One or two
  // digits after the last mark are the decimal part.
  it.each([
    ["€ 49,99", [49.99]],
    ["49,99 €", [49.99]],
    ["€1.299,00", [1299]],
    ["299,95 EUR", [299.95]],
    ["€1.299", [1299]],
    ["1.299 €", [1299]],
    ["€1,299", [1299]],
    ["1.299,00 €", [1299]],
    ["1,299.00 €", [1299]],
    ["1.234.567,89 €", [1234567.89]],
    ["€1.234.567,89", [1234567.89]],
    ["1.234.567 €", [1234567]],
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
    // Thousands grouped by a no-break space, as French shops write them, but
    // only where the sign or code follows. A plain space never groups: it is
    // far more often the end of a title.
    ["1\u00a0299,00 €", [1299]],
    ["1\u202f299,00 €", [1299]],
    ["1\u00a0299,00 EUR", [1299]],
    ["€ 5\u00a0250 ml", [5]],
    ["1 299,00 €", [299]],
    ["1 299,00 EUR", [299]],
    ["PlayStation 5 549,99 €", [549.99]],
    ["iPhone 15 799,00 €", [799]],
    ["Galaxy S24 899 €", [899]],
    ["Menge 2 499,00 €", [499]],
    // Page text often has no gap between a price and what follows it. A
    // fourth digit means the mark before it did not group thousands.
    ["€24.9912 reviews", [24.99]],
    ["€49,9912 Bewertungen", [49.99]],
    ["€ 1.299,0024 Bewertungen", [1299]],
    // Nothing groups thousands under a leading zero.
    ["€0,125", [0.125]],
    ["€0.999", [0.999]],
    ["0,289 €/kWh", [0.289]],
    ["0,999 €", [0.999]],
    // Ambiguous when nothing else on the page shows which mark is the decimal
    // mark, and read as thousands: "€1.459" a litre looks the same as
    // "€1.299" for a laptop.
    ["€1.459", [1459]],
    ["1,459 €/l", [1459]],
    ["€ 2,159", [2159]],
    ["€24.995 reviews", [24995]],
    // No one writes thousands and decimals with the same mark, so this is a
    // price run on into a rating, or a rating run on into a price.
    ["€24.994.5 out of 5", [24.99]],
    ["Bewertung 4,549,99 €", []],
    ["1,234.567.89 €", []],
    // Never the end of a longer number: a wrong price is worse than none.
    ["1,23,456 €", []],
    [`${"9".repeat(400)} €`, []],
    // Not read, as before: a currency code before the number, Swiss and Indian grouping.
    ["EUR 1.299", []],
    ["CHF 1'299.00", []],
    ["₹1,23,456.00", [123456]],
  ] as [string, number[]][])("reads the euro price %j as %j", (text, prices) => {
    expect(findPrices(text)).toEqual(prices);
  });

  it("does not read a number on the line above a euro sign as its price", () => {
    expect(findPrices("Maat 16\n€ 12,50\nMaat 14\n€ 9,99\nVerzending 4,95 €")).toEqual([12.5, 9.99, 4.95]);
    expect(findPrices("Maat 16\n€\n12,50")).toEqual([12.5]);
  });

  // A review count, a warranty or a delivery price sits under the price and
  // starts with a number. Read sign-first, an 899 euro phone cost 3 euros.
  it("reads the number on a euro sign's own line, not the one on the line below", () => {
    expect(findPrices("899 €\n3 Bewertungen")).toEqual([899]);
    expect(findPrices("899 €\n19,99 € Versand")).toEqual([899, 19.99]);
    expect(findPrices("1.299,00 €\n3 Jahre Garantie\n49,99 €\n12 Bewertungen")).toEqual([1299, 49.99]);
  });

  // The page's own indentation is kept, so a sign in its own element can
  // stand on its own line, a few spaces in.
  it.each([
    ["49,99\n€", [49.99]],
    ["49,99\n        €\n        inkl. MwSt.", [49.99]],
    ["[Hülle 49,99\n  €](https://shop.test/a)", [49.99]],
    ["€\n        49,99", [49.99]],
    ["49,99\n€\n3 Bewertungen", [49.99]],
    ["3 Bewertungen\n49,99\n€\n1.299,00\n€", [49.99, 1299]],
    ["€\n  12,50\n€\n  9,99", [12.5, 9.99]],
    ["Maat 16\n  € 12,50", [12.5]],
    ["Top 10\n€€ Italiaans", []],
    // A blank line between them: the number belongs to something else.
    ["Preise in €\n\n16 Zoll", []],
    ["Größe 16\n\n€", []],
  ] as [string, number[]][])("reads a euro sign on its own line in %j", (text, prices) => {
    expect(findPrices(text)).toEqual(prices);
  });

  // A number belongs to one sign. An old price beside a sale price was read
  // twice and the sale price not at all.
  it("does not take a number that already has a sign of its own", () => {
    expect(findPrices("€49.99 €40")).toEqual([49.99, 40]);
    expect(findPrices("€49.99€40")).toEqual([49.99, 40]);
    expect(findPrices("€1.299,00 €999")).toEqual([1299, 999]);
    expect(findPrices("£49.99 €55")).toEqual([49.99, 55]);
    expect(findPrices("$49.99 €55")).toEqual([49.99, 55]);
    expect(findPrices("£5 €")).toEqual([5]);
    expect(findPrices("€49.99 €\n3 reviews")).toEqual([49.99]);
    // A heading's sign does not take the price below it.
    expect(findPrices("Preise in €\n49,99 €24 Bewertungen")).toEqual([49.99]);
  });

  it("reads a euro price straight after a full stop", () => {
    expect(findPrices("Sale.49.99 EUR")).toEqual([49.99]);
    expect(findPrices("inkl. MwSt.49,99 €")).toEqual([49.99]);
  });

  // An Irish "€1,299" run on into "24 reviews" was 1.29, under any limit.
  it("reads a thousand run on into a count where the page writes decimals the other way", () => {
    expect(findPrices("€19.99\n€1,29924 reviews")).toEqual([19.99, 1299]);
    expect(findPrices("€19.99\n€1,29924 reviews\n€1,4998 reviews")).toEqual([19.99, 1299, 1499]);
    expect(findPrices("€19,99\n€1.2994,5 Sterne")).toEqual([19.99, 1299]);
    expect(findPrices("€19.99\n€24.9912 reviews")).toEqual([19.99, 24.99]);
    expect(findPrices("€19.99\n€0,9912 reviews")).toEqual([19.99, 0.99]);
    // With only run-on prices to go by, they show the decimal mark.
    expect(findPrices("€24.9912 reviews\n€24.995 reviews")).toEqual([24.99, 24.995]);
  });

  // Not a kilo price: the pack size runs straight on from the price.
  it("does not read a pack size into the price before it", () => {
    expect(findPrices("£24.99500g")).toEqual([24.99]);
    expect(findPrices("€24.99500g")).toEqual([24.99]);
    expect(findPrices("24,99 €500g")).toEqual([24.99]);
  });

  it("reads the number with two decimals when a euro sign sits between two numbers", () => {
    expect(findPrices("1.299,00 €24 Bewertungen")).toEqual([1299]);
    expect(findPrices("49,99 € 2 Stück")).toEqual([49.99]);
    expect(findPrices("Maat 16 € 12,50")).toEqual([12.5]);
    expect(findPrices("MacBook 2024 € 1.299,00\nVerzending 4,95 €\nRetour 4,95 €")).toEqual([1299, 4.95, 4.95]);
    // A rating has one decimal, so it does not beat a whole-euro price.
    expect(findPrices("899 € 4,5 Sterne\n19,99 € Versand")).toEqual([899, 19.99]);
  });

  // With nothing to choose between the two numbers, the sign reads the way
  // round the other signs on the page did, and sign-first on a tie.
  it("reads a euro sign between two like numbers the way round the page writes its prices", () => {
    expect(findPrices("79,99 € 59,99 €\n12,50 €")).toEqual([79.99, 59.99, 12.5]);
    expect(findPrices("€ 12,50 € 9,99\n€ 5,00")).toEqual([12.5, 9.99, 5]);
    expect(findPrices("€ 5,00\n€ 6,00\n79,99 € 59,99 €")).toEqual([5, 6, 59.99]);
    expect(findPrices("Maat 16 € 12")).toEqual([12]);
  });

  // A page writes its euro decimals with one mark. Prices with two decimals
  // show which, and the other mark is then the one that groups thousands.
  // An Irish "€24.99" run on into "5 reviews" was 24995.
  it("reads a mark before three digits the way the page's two-decimal euro prices use it", () => {
    expect(findPrices("€19.99\n€24.995 reviews")).toEqual([19.99, 24.995]);
    expect(findPrices("€19.99\n€1,299")).toEqual([19.99, 1299]);
    expect(findPrices("49,99 €\n1,459 €/l")).toEqual([49.99, 1.459]);
    expect(findPrices("49,99 €\n1.299 €")).toEqual([49.99, 1299]);
    expect(findPrices("49,99 €\n1.234.567 €")).toEqual([49.99, 1234567]);
    // As many prices each way says nothing, so it reads as thousands.
    expect(findPrices("€19.99\n49,99 €\n€1.299\n1,299 €")).toEqual([19.99, 49.99, 1299, 1299]);
  });

  // Each price is read from its own sign. Counting hits across the page let
  // one banner, or one item with no review count, change every other price.
  it("reads a euro price the same whatever else is on the page", () => {
    const item = "49,99 €\n12 Bewertungen";
    expect(findPrices(item)).toEqual([49.99]);
    expect(findPrices(`${item}\n19,99 €\nNeu`)).toEqual([49.99, 19.99]);
    expect(findPrices(`Gratis Versand ab €50\n${item}`)).toEqual([50, 49.99]);
  });

  // Whole shops read as having no prices at all, so nothing on them could
  // alert. The spaces inside these numbers are no-break spaces, as printed.
  it.each([
    ["₹62,999 ₹21,355 66% off", [62999, 21355]],
    ["₹1,25,999", [125999]],
    ["6\u00a0790\u00a0kr 5\u00a0790\u00a0kr", [6790, 5790]],
    ["På lager 13.990,00 kr. 11.192,50 kr.", [13990, 11192.5]],
    ["kr. 1.299,00", [1299]],
    ["184\u00a0999\u00a0krExkl. moms", [184999]],
    ["3\u00a0176,53\u00a0zł", [3176.53]],
    ["1\u00a0290\u00a0Kč", [1290]],
    // French shops can put the sign where the decimal mark goes.
    ["1\u00a0179€95](https://s.test/a)", [1179.95]],
    ["89€95 Ajouter 1\u00a0599€00", [89.95, 1599]],
    ["79€59€", [79, 59]],
    ["€10€15", [10, 15]],
    ["12,50€24 avis", [12.5]],
    ["10€15,50", [15.5]],
    ["Skladem 13\u00a0390,- Do košíku", [13390]],
    ["Vit249:-2 för 399:-4.7/5", [249, 399]],
    ["Price GBP 722.24GBP722.24", [722.24]],
  ])("reads the price in %j", (text, prices) => {
    expect(findPrices(text)).toEqual(prices);
  });

  it.each([
    "Yuvarlak 5 kryddor",
    "5 krokodiler",
    "AutoCAD 2024",
    "Prices in GBP 2026",
    "10-12 ,- x",
    "€ 95,-",
    "95,- €",
  ])("takes no extra price from %j", (text) => {
    expect(findPrices(text)).toEqual(text.includes("€") ? [95] : []);
  });

  // A run of three-digit numbers took minutes: every one started a thousands
  // group that ran to the end of the page. So did a long run of digits.
  it("reads a page of numbers in linear time", () => {
    const groups = "123\u00a0".repeat(32_000);
    const started = performance.now();
    expect(findPrices(groups)).toEqual([]);
    expect(findPrices(groups.replaceAll("\u00a0", " "))).toEqual([]);
    expect(findPrices("9".repeat(100_000))).toEqual([]);
    expect(findPrices("1,".repeat(50_000))).toEqual([]);
    expect(findPrices(`5${" ".repeat(50_000)}`.repeat(2))).toEqual([]);
    expect(findPrices(`€${" ".repeat(100)}`.repeat(1_000))).toEqual([]);
    findPrices(`${"123.".repeat(50_000)}€`);
    entryPrices(`[Card](https://s.test/a) ${"(£5) ".repeat(50_000)}`);
    expect(performance.now() - started).toBeLessThan(10_000);
  }, 30_000);
});

describe("segmentPage on a long page", () => {
  // Umart, Sweetwater and Mwave print more than 500 menu links above their first product.
  it("reads the products below a long menu, and stops on an index page", () => {
    const menu = (links: number) => Array.from({ length: links }, (_, i) => `[Menu ${i}](https://s.test/menu/${i})`).join("\n");
    const item = "\n[Laptop](https://s.test/laptop) £500";
    const urls = (links: number) => segmentPage(menu(links) + item).map(({ url }) => url);
    expect(urls(2_999)).toContain("https://s.test/laptop");
    expect(urls(3_000)).not.toContain("https://s.test/laptop");
  });
});

describe("matchPageSegments", () => {
  // Scan prints "32GB(2x16GB)" on one kit and "32GB (2x16GB)" on the next.
  it.each([
    ["32GB(2x16GB) Corsair", "32GB (2x16GB)"],
    ["32GB (2x16GB) Corsair", "32gb(2x16gb)"],
    ["32GB\u00a0( 2x16GB ) Corsair", "32GB (2x16GB) Corsair"],
    ["RTX  5070\u00a0Ti", "RTX 5070 Ti"],
  ])("finds %j by the keyword %j, however it is spaced", (title, keyword) => {
    const page = `[${title}](https://s.test/kit) £529`;
    expect(matchPageSegments(page, { mustInclude: [keyword] })).toHaveLength(1);
    expect(matchPageSegments(page, { mustExclude: [keyword] })).toHaveLength(0);
    expect(matchPageSegments(`• ${page}\n\n`, { mustInclude: [keyword] })).toHaveLength(1);
    expect(matchPageSegments(`• ${page}\n\n`, { mustExclude: [keyword] })).toHaveLength(0);
    expect(applyMatchConditions([{ title }], { titleContains: [keyword], mustInclude: [keyword] })).toHaveLength(1);
    expect(applyMatchConditions([{ title }], { titleExcludes: [keyword] })).toHaveLength(0);
    expect(applyMatchConditions([{ title }], { mustExclude: [keyword] })).toHaveLength(0);
  });

  // The reviews link has the keywords in its address, and not the word that rules the product out.
  it("holds an excluded word in the name against the product's later links", () => {
    const listing = (after: string) =>
      `[ThinkPad X1 Refurbished](https://s.test/p/thinkpad-x1) 14 inch ${after} £450`;
    const conditions = { mustInclude: ["thinkpad"], mustExclude: ["refurbished"], priceMax: 500 };
    expect(matchPageSegments(listing("[(8)](https://s.test/p/thinkpad-x1#reviews)"), conditions)).toEqual([]);
    // Nor is a later link's: B&H puts one like this under everything it sells.
    expect(matchPageSegments("[ThinkPad X1](https://s.test/p/thinkpad-x1) £450 [Refurbished & more](https://s.test/p/thinkpad-x1#styles)", conditions)).toHaveLength(1);
  });

  it("does not find a keyword across the gap between two words", () => {
    expect(matchPageSegments("[Car amp](https://s.test/amp) £20", { mustInclude: ["ram"] })).toHaveLength(0);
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

  // Page text is the DOM's textContent, which puts nothing between elements.
  it("applies a price limit when a review count runs straight on from each price", () => {
    const page =
      "[Laptop Pro 16](https://shop.test/laptop)1.299,00 €24 Bewertungen" +
      "[Laptop sleeve](https://shop.test/sleeve)49,99 €3 Bewertungen";
    expect(
      matchPageSegments(page, { mustInclude: ["laptop"], priceMax: 100 }).map((m) => [m.title, m.pricesInRange])
    ).toEqual([["Laptop sleeve", [49.99]]]);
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

  // Prod pages, 24/12/2026. A card's name is one link and its price follows
  // another link to the same listing. Read link by link, no entry held both,
  // so monitors on B&H and most of Scan never saw a match between full reads.
  const BH = [
    "[Intel Core Ultra 7 270K Plus 24-Core LGA 1851 Processor](https://bh.test/c/product/1952531-REG/intel.html)BH # IN80768270K",
    "[2 Reviews](https://bh.test/c/product/1952531-REG/intel.html/reviews)Key Features24 Cores & 24 ThreadsShow MoreAvailable in other ",
    "[Styles, Configurations & Kits](https://bh.test/c/product/1952531-REG/intel.html)$299.99 ",
    "[Add to Cart](https://bh.test/a/add-to-cart/items/1952531_REG_1)In Stock",
    "[Intel Core Ultra 7 270K Plus Processor & ASUS Motherboard Kit](https://bh.test/c/product/1961867-REG/kit.html)BH # IN80768270M5",
    "[Styles, Configurations & Kits](https://bh.test/c/product/1961867-REG/kit.html)$529.98 ",
    "[Add to Cart](https://bh.test/a/add-to-cart/items/1961867_REG_1)In Stock",
  ].join("");

  it("finds a listing whose name and price follow two links to it", () => {
    const [match, ...rest] = matchPageSegments(BH, { mustInclude: ["270K Plus"], priceMax: 400 });
    expect(rest).toEqual([]);
    expect(match).toMatchObject({
      url: "https://bh.test/c/product/1952531-REG/intel.html",
      title: "Intel Core Ultra 7 270K Plus 24-Core LGA 1851 Processor",
      pricesInRange: [299.99],
    });
    // The AI judges the entry from this text alone.
    expect(match!.text).toContain("24-Core LGA 1851");
    expect(match!.text).toContain("$299.99");
  });

  // A sold-out entry only alerts once its text says it is back, and on B&H
  // that text sits after the buy button.
  it("carries the stock printed after the buy button, and stops at the next card", () => {
    const [match] = matchPageSegments(BH, { mustInclude: ["270K Plus"], priceMax: 400 });
    expect(match!.text).toMatch(/\[Add to Cart\]\(\S+\)In Stock$/);
  });

  it("finds a price that follows the listing's reviews page link", () => {
    const page = "[RTX 5080 Ventus](https://bh.test/p/5080.html)MFR # V[8 Reviews](https://bh.test/p/5080.html/reviews)Key Features $1,699.00 In Stock";
    expect(matchPageSegments(page, { mustInclude: ["RTX 5080"], priceMax: 1750 }).map((m) => m.url)).toEqual(["https://bh.test/p/5080.html"]);
  });

  // The price shown for a listing is looked up by the listing's address.
  it("lists that price under the listing, not its reviews page", () => {
    const page = "[RTX 5080 Ventus](https://bh.test/p/5080.html)MFR # V[8 Reviews](https://bh.test/p/5080.html/reviews)Key Features $1,699.00 In Stock";
    expect(entryPrices(page)).toEqual([{ url: "https://bh.test/p/5080.html", prices: [1699], currency: "$" }]);
  });

  // "Kits" is in a link B&H prints on every card. An exclude that fires on it
  // drops the listing for good, and nothing later can bring it back.
  it("excludes on the listing's name, not on the shop's other links to it", () => {
    expect(matchPageSegments(BH, { mustInclude: ["270K Plus"], mustExclude: ["Kit"] }).map((m) => m.url)).toEqual([
      "https://bh.test/c/product/1952531-REG/intel.html",
    ]);
  });

  it("keeps products apart when only the part after # differs", () => {
    const page = "[MacBook Pro](https://s.test/list#a) £3,499 [Sleeve](https://s.test/list#b) £24.99";
    expect(matchPageSegments(page, { mustInclude: ["macbook"], priceMax: 500 })).toEqual([]);
  });

  it("excludes on text printed by the price, as well as by the name", () => {
    const page = "[ThinkPad X1](https://s.test/p/1) 14 inch [(8)](https://s.test/p/1#reviews) Refurbished £450";
    expect(matchPageSegments(page, { mustInclude: ["thinkpad"], priceMax: 500 })).toHaveLength(1);
    expect(matchPageSegments(page, { mustInclude: ["thinkpad"], mustExclude: ["refurbished"], priceMax: 500 })).toEqual([]);
  });

  // The address is how a listing is known as seen or hidden, and where the alert links.
  it("points at the listing when its reviews link comes first, and is named by its own link", () => {
    const page = "[Read all 128 customer reviews](https://s.test/p/1/reviews) [ThinkPad X1](https://s.test/p/1) £450";
    expect(matchPageSegments(page, { mustInclude: ["thinkpad"], priceMax: 500 })).toMatchObject([{ url: "https://s.test/p/1", title: "ThinkPad X1" }]);
    expect(entryPrices(page)).toMatchObject([{ url: "https://s.test/p/1" }]);
  });

  it("stops the text after the buy button before the next card's price", () => {
    const page = [["£45", "Kettle", 1], ["£900", "Oven", 2], ["£30", "Toaster", 3]]
      .map(([price, name, id]) => `${price} [${name}](https://s.test/p/${id}) [Add to cart](https://s.test/cart/${id}) Free delivery on this item today `)
      .join("");
    const [match] = matchPageSegments(page, { mustInclude: ["kettle"], priceMax: 50 });
    expect(match!.text).toContain("Free delivery");
    expect(match!.text).not.toContain("£900");
  });

  it("finds a price printed above the picture, on pages that print prices first", () => {
    const card = (price: string, name: string, id: number) => `${price} [](https://s.test/p/${id})[${name}](https://s.test/p/${id}) 14 inch, 16GB memory, next day delivery `;
    const page = card("£450", "ThinkPad X1", 1) + card("£900", "MacBook", 2) + card("£700", "XPS", 3);
    expect(matchPageSegments(page, { mustInclude: ["thinkpad"], priceMax: 500 })).toMatchObject([{ title: "ThinkPad X1", pricesInRange: [450] }]);
  });

  it("reads a page that links to a reviews page's own reviews page", () => {
    const page = "[A](https://s.test/p/1) [B](https://s.test/p/1/reviews) [C](https://s.test/p/1/reviews/reviews) £450";
    expect(entryPrices(page)).toMatchObject([{ url: "https://s.test/p/1", prices: [450] }]);
  });

  // Scan prints "0 £0.00" in two basket links above its menu, and the menu names products.
  it("does not give a name the price printed above it", () => {
    const page = "[0 £0.00](https://shop.test/basket)[0](https://shop.test/basket) Menu: RTX 5080 cards [RTX 5080 Ventus](https://shop.test/p/1) £1,699.00";
    expect(matchPageSegments(page, { mustInclude: ["RTX 5080"], priceMax: 1500 })).toEqual([]);
  });

  // "Quick view" on every card links to the page itself. Joined up, they would
  // be one listing with every name and every price on the page.
  it("does not join up a link repeated across the page", () => {
    const card = (n: number) => `[Laptop ${n}](https://shop.test/laptop-${n}) 13 inch [Quick view](https://shop.test/laptops#) £${n}00.00 `;
    const page = [30, 31, 32, 33, 34, 35, 2].map(card).join("");
    expect(matchPageSegments(page, { mustInclude: ["laptop 31"], priceMax: 500 })).toEqual([]);
  });

  it("honours excludes within the entry", () => {
    const matches = matchPageSegments(LISTING, {
      mustInclude: ["thinkpad"],
      mustExclude: ["refurbished"],
    });
    expect(matches).toEqual([]);
  });
});

/** The scraper starts each card the page repeats with a bullet, and ends it with a blank line. */
describe("a page whose cards the scraper marked", () => {
  const read = (page: string) => entryPrices(page).map(({ url, prices }) => [url, prices]);

  // Thomann: each price sits right against the next product's link, so the
  // whole page read one product down.
  it("keeps a price in its card, however near the next link is", () => {
    const page = `[Keyboards](https://s.test/keys)

• [Yamaha PSR-E383](https://s.test/e383) 4.8 von 5 Sternen, 156 Bewertungen 189 €

• [Thomann NT 1215](https://s.test/nt) 4.6 von 5 Sternen, 438 Bewertungen 12,50 €

• [Casio SA-50](https://s.test/sa50) 4.8 von 5 Sternen, 14 Bewertungen 49 €

Versand kostenlos ab 99 €, sonst nach Gewicht, Land, Lieferart und Gewicht der Verpackung
[Hilfe](https://s.test/help)`;
    expect(read(page)).toEqual([
      ["https://s.test/e383", [189]],
      ["https://s.test/nt", [12.5]],
      ["https://s.test/sa50", [49]],
      ["https://s.test/help", [99]],
    ]);
    expect(matchPageSegments(page, { mustInclude: ["yamaha"], priceMax: 200 })).toMatchObject([{ url: "https://s.test/e383", pricesInRange: [189] }]);
    expect(matchPageSegments(page, { mustInclude: ["yamaha"], priceMax: 100 })).toEqual([]);
  });

  // Waterstones and Sweetwater: the price and stock follow some other link.
  const SHARED = `• [Compare](https://s.test/compare) [Private Eye Annual](https://s.test/annual)
by [Ian Hislop](https://s.test/hislop) £12.99 In stock

• [Compare](https://s.test/compare) [The Eights](https://s.test/eights)
by [Joanna Miller](https://s.test/miller) £8.49 Sold out

• [Compare](https://s.test/compare) [Orbital](https://s.test/orbital)
by [Samantha Harvey](https://s.test/harvey) £9.99 In stock

`;
  it("gives a card's price to its product, not to the maker's or the compare link", () => {
    expect(read(SHARED)).toEqual([["https://s.test/annual", [12.99]], ["https://s.test/eights", [8.49]], ["https://s.test/orbital", [9.99]]]);
  });

  it("matches on the whole card, and hands on its stock", () => {
    const [match, ...rest] = matchPageSegments(SHARED, { mustInclude: ["eights", "miller"], priceMax: 10 });
    expect(rest).toEqual([]);
    expect(match).toMatchObject({ url: "https://s.test/eights", title: "The Eights", pricesInRange: [8.49] });
    expect(match!.text).toContain("Sold out");
  });

  it("excludes on the product's name and the card's own text, not on its other links", () => {
    expect(matchPageSegments(SHARED, { mustExclude: ["compare", "hislop"] })).toHaveLength(3);
    expect(matchPageSegments(SHARED, { mustExclude: ["annual"] }).map((m) => m.title)).toEqual(["The Eights", "Orbital"]);
    expect(matchPageSegments(SHARED, { mustExclude: ["sold out"] }).map((m) => m.title)).toEqual(["Private Eye Annual", "Orbital"]);
  });

  it("reads the link target for includes", () => {
    expect(matchPageSegments(SHARED, { mustInclude: ["s.test/orbital"] }).map((m) => m.title)).toEqual(["Orbital"]);
    expect(matchPageSegments(SHARED, { mustInclude: ["s.test/harvey"] })).toEqual([]);
  });

  it("keeps a link above the cards out of the first one", () => {
    const page = `[Alpha](https://s.test/a)

• [Add to cart](https://s.test/cart?a) New [Alpha laptop](https://s.test/a) [Alpha](https://s.test/a) £10

`;
    expect(matchPageSegments(page, {}).map((m) => m.text)).toEqual([
      "[Alpha](https://s.test/a)",
      page.slice(page.indexOf("[Add"), -2),
    ]);
    expect(matchPageSegments(page.replace("[Add to cart](https://s.test/cart?a) New ", ""), {})).toHaveLength(2);
    expect(matchPageSegments(page.replace("[Add to cart](https://s.test/cart?a)", ""), { mustInclude: ["new"] })).toHaveLength(1);
  });

  it("leaves a price above the cards with the link above them", () => {
    expect(read("[Keyboards](https://s.test/keys) All of our keyboards start at 12 €\n\n• [Casio](https://s.test/c) 49 €")).toEqual([
      ["https://s.test/keys", [12]],
      ["https://s.test/c", [49]],
    ]);
  });

  it("points at the product when its reviews link comes first", () => {
    expect(read("• [(28)](https://s.test/a/reviews) [Alpha](https://s.test/a) £10")).toEqual([["https://s.test/a", [10]]]);
    expect(matchPageSegments("• [(28)](https://s.test/a/reviews) [Alpha](https://s.test/a) £10", {})[0]!.url).toBe("https://s.test/a");
  });

  it("names a card by the link it repeats", () => {
    const page = `• [Gigabyte](https://s.test/gigabyte) [View](https://s.test/a) [RTX 5080 Windforce](https://s.test/a) £999

`;
    expect(matchPageSegments(page, {})).toMatchObject([{ url: "https://s.test/a", title: "RTX 5080 Windforce", pricesInRange: [999] }]);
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

describe("entryPrices", () => {
  it("gives every listing's prices, in or out of anyone's range", () => {
    const text = "[Menu](https://s.test/m)\n[Card A](https://s.test/a) £1,729 £49\n[Card B](https://s.test/b) £1,449";
    expect(entryPrices(text)).toEqual([
      { url: "https://s.test/a", prices: [1729, 49], currency: "GBP" },
      { url: "https://s.test/b", prices: [1449], currency: "GBP" },
    ]);
  });
});

// Scan, 23/12/2026. Each card links twice, the second time from its review
// count, and prints a monthly payment after the price.
describe("a shop that prints finance and struck-out prices", () => {
  const SCAN = `
[PALIT GeForce RTX 5080 INFINITY 3](https://scan.test/palit-rtx-5080)
[(28)](https://scan.test/palit-rtx-5080#infotabs=reviews)Get it Tomorrow, 24 DecWas: £1,859.99£1,699.99Free delivery on this itemFrom £42.46 per month for 48 months*SCAN FINANCE
[ZOTAC GeForce RTX 5080 SOLID](https://scan.test/zotac-rtx-5080)
[(8)](https://scan.test/zotac-rtx-5080#infotabs=reviews)Get it Tomorrow, 24 Dec£1,449.98Free deliveryFrom £36.23 per month for 48 months*SCAN FINANCE
`;

  it("reads the price, not the monthly payment or the old one", () => {
    expect(entryPrices(SCAN).map((e) => e.prices)).toEqual([[1699.99], [1449.98]]);
  });

  it("matches a card on its price, not its monthly payment, under its own name", () => {
    const matches = matchPageSegments(SCAN, { mustInclude: ["5080"], priceMax: 1500 });
    expect(matches.map((m) => [m.title, m.pricesInRange])).toEqual([["ZOTAC GeForce RTX 5080 SOLID", [1449.98]]]);
  });

  // Dropping "£1,250 pcm" beside a deposit silenced the monitor.
  it.each(["£1,250 pcm Deposit £1,442", "£1,250 per month, deposit: £1,442", "£1,250 pcm £288 holding fee", "£1,250 a month £2,500 upfront", "£1,250 pcm Initial payment £2,500", "£1,250 pcm Deposit (5 weeks' rent) £1,442", "£1,250 pcm Bills £150"])(
    "matches a rental on its rent in %j",
    (line) => {
      expect(matchPageSegments(`[2 bed flat](https://let.test/1) ${line}`, { priceMax: 1300, priceMin: 1000 })).toHaveLength(1);
    }
  );

  it("matches a subscription sold by the month or the year", () => {
    expect(matchPageSegments("[Music](https://s.test/a) £9.99/mo or £99 a year", { priceMax: 10 })).toHaveLength(1);
  });

  it.each([
    ["£1,250 pcm Deposit £1,442", [1250]],
    ["£20/mo Save £50", [20]],
    ["Black Friday Savings £50 £100", [50, 100]],
    ["Black Friday Savings £1,449 £1,679 Save £230", [1449, 1679]],
    ["Black Friday Savings £1,449 £1,679 Savings £230", [1449, 1679]],
    ["£1,679 Black Friday Savings £1,449", [1679, 1449]],
    ["Subscribe & Save £9.49 £9.99", [9.49, 9.99]],
    ["Parking £100 £1,250 pcm", [100, 1250]],
    ["£20/mo Setup £15", [20, 15]],
    ["£4.99 or £9.49 a month with Unlimited", [4.99]],
    ["Was £3,449 Now £1,449 Savings £2,000", [1449]],
    ["$299.992 Free Items  Included ($89.00) Add to Cart", [299.99]],
    // The payment alone would replace the known price with £36.
    ["RRP £1,679 From £36/mo", [1679, 36]],
    ["From £36/mo RRP £1,679", [36, 1679]],
  ])("reads the price of %j", (line, prices) => {
    expect(entryPrices(`[Thing](https://s.test/a) ${line}`)[0]!.prices).toEqual(prices);
  });

  // Any page can be watched. This took minutes when each link redid the sums.
  it("reads a page that repeats one listing's link and price without stalling", () => {
    const page = "[Card](https://s.test/a) Save £9 £10 ".repeat(500) + "Savings £9 £10 ".repeat(20_000);
    const start = performance.now();
    entryPrices(page);
    expect(performance.now() - start).toBeLessThan(10_000);
  }, 30_000);

  it("does not take coffee for a fee", () => {
    expect(entryPrices("[Lavazza](https://s.test/a) Ground Coffee £9.99 Delivery £4")[0]!.prices).toEqual([9.99, 4]);
  });

  // The page text can lose its line breaks, so a badge runs into the price.
  it.each(["Black Friday Savings\n£1,449\n£1,679", "Black Friday Savings£1,449£1,679"])("keeps the price under a sale badge in %j", (card) => {
    expect(matchPageSegments(`[Card](https://s.test/a) ${card}`, { priceMax: 1500 })).toMatchObject([{ pricesInRange: [1449] }]);
  });

  it("does not match a card on the payment behind its finance link", () => {
    const text = "[ZOTAC RTX 5080](https://s.test/z-5080) £1,449.98\n[Finance](https://s.test/z-5080#finance) From £36.23 per month";
    expect(matchPageSegments(text, { mustInclude: ["5080"], priceMax: 500 })).toEqual([]);
    expect(entryPrices(text).map((e) => e.prices)).toEqual([[1449.98]]);
  });

  it("says which currency an entry is priced in", () => {
    expect(entryPrices("[A](https://s.test/a) £10\n[B](https://s.test/b) $10\n[C](https://s.test/c) 10 EUR").map((e) => e.currency)).toEqual(["GBP", "$", "EUR"]);
    expect(entryPrices("[A](https://s.test/a) ₹10\n[B](https://s.test/b) 10 kr\n[C](https://s.test/c) 10 zł\n[D](https://s.test/d) 10,-\n[E](https://s.test/e) 10 Kč").map((e) => e.currency)).toEqual(["INR", "kr", "PLN", "", "CZK"]);
  });

  it("takes \"kr\" for any of the currencies written that way, and no other", () => {
    expect(["SEK", "DKK", "NOK", "GBP", "EUR"].map((known) => currencyFits("kr", known))).toEqual([true, true, true, false, false]);
  });

  // The sign can come after the number, so what stands beside a euro price
  // is looked for on the far side of the sign as well.
  it.each([
    ["1.449,00 € RRP 1.679,00 €", [1449]],
    ["RRP € 1.679 € 1.449", [1449]],
    ["1.449,00 € or 36,23 € per month", [1449]],
    ["1.449,00 EUR or 36,23 EUR per month", [1449]],
    ["€1,449.00 or €36.23/mo", [1449]],
    ["Save 230 € 1.449,00 €", [1449]],
    ["1.449 € Deposit 145 €", [1449]],
    ["1.449 € Deposit 145,- €", [1449]],
    ["1.449 € Deposit 145\n  €", [1449]],
    ["€1,449 Deposit €145", [1449]],
    ["1.449 EUR Deposit 145 EUR", [1449]],
    ["1\u00a0449,00 € Deposit 1\u00a0145,00 €", [1449]],
    ["RRP €1,679.00 EUR €1,449.00 EUR", [1449]],
    ["RRP €1,679.00 € €1,449.00 €", [1449]],
    ["€1,449.00 EUR or €36.23 EUR per month", [1449]],
    ["€1,449.00 € or €36.23 € per month", [1449]],
  ])("reads only what a listing costs in the euro line %j", (line, prices) => {
    expect(entryPrices(`[Card](https://s.test/a) ${line}`)).toEqual([{ url: "https://s.test/a", prices, currency: "EUR" }]);
  });

  // A £450 card passed an "under £400" limit on its price without VAT.
  it.each([
    "£1,449 £1,207.50 ex VAT",
    "£1,449\nex. VAT £1,207.50",
    "£1,449 inc VAT (£1,207.50 excluding VAT)",
    "Dell Price £1,449 £1,207.50 excluding VAT @20%",
    "1.449,00 € 1.217,65 € zzgl. MwSt.",
    "€ 1.449,00 € 1.197,52 excl. btw",
  ])("reads the price with VAT in %j", (line) => {
    expect(entryPrices(`[Card](https://s.test/a) ${line}`)).toMatchObject([{ prices: [1449] }]);
  });

  it("keeps a price without VAT when it is the only one", () => {
    expect(entryPrices("[Card](https://s.test/a) £1,207.50 ex VAT")).toMatchObject([{ prices: [1207.5] }]);
  });

  // What stands beside the price on shops abroad, each once taken for the price.
  it.each([
    ["24\u00a0990,- Od 575,- měsíčně", [24990]],
    ["7\u00a0390,- Ušetříte 1\u00a0000,-", [7390]],
    ["-1\u00a0000\u00a0kr 5\u00a0790\u00a0kr", [5790]],
    ["5\u00a0790\u00a0kr 499\u00a0kr/mån", [5790]],
    ["5.790 kr 499 kr/md.", [5790]],
    ["Was kr. 1.500,00\nkr. 1.400,00", [1400]],
    ["£10 (£12)", [10, 12]],
    ["1.599,00 € 44,42 € pro Monat", [1599]],
    ["3.814,00 kr. (3.051,20 kr.)", [3814]],
    ["3.814,00 kr. ekskl. moms 3.051,20 kr.", [3814]],
    ["GBP 816.75 Save GBP 35.63 GBP 35.63 off coupon", [816.75]],
  ])("reads only what a listing costs in %j", (line, prices) => {
    expect(entryPrices(`[Card](https://s.test/a) ${line}`)).toMatchObject([{ prices }]);
  });

  // Each once taken for the price, as the lowest amount in the listing.
  it.each([
    ["£2080.00 £88.66 a month with Klarna* Save a further £977.60 with Cycle2work", [2080]],
    ["£1,999.01 Earn £99 from My Rewards, click to check more.£99\nJOIN REWARDS!", [1999.01]],
    ["1\u00a0179€95 Jusqu'à 80 € supplémentaires sur le montant de la reprise", [1179.95]],
    ["£499 Up to £80 trade-in", [499]],
    ["Säästä 95,00 € 799,90 €", [799.9]],
    // Costco and Media Expert.
    ["£279.99 A further £60 reduction automatically applied at checkout", [279.99]],
    ["£999.99 get the [Samsung HW-Q600H](https://s.test/a) for £99.99 when bought with a TV", [999.99]],
    ["3\u202f699,00 zł rata od 94,94 zł", [3699]],
    ["£99.99 £25 x 4 payments or £90 when you buy 2", [99.99]],
    ["4\u202f399,99 zł 146,66 zł x 30 rat 0% W ratach spłacisz tylko 4\u202f106,67 zł", [4399.99]],
    // Power.dk, which told a shopper the saving was the price.
    ["SPAR 1.300,-\n2299\nDKK\nFørpris: 3.599,-", [2299]],
    ["Spara 1\u00a0000 kr 5\u00a0790 kr", [5790]],
    ["Sie sparen: 20,00 € 99,00 €", [99]],
    ["Économisez 20 € 99 €", [99]],
    ["Ahorra 20 € 99 €", [99]],
    ["Bespaar € 20 € 99", [99]],
    ["Risparmi 20 € 99 €", [99]],
    ["$329.99 Or $55.00 suggested monthly payment§ with 6 month‡ special financing", [329.99]],
    ["$899 or 4x fortnightly payments of $330 with ZipPay", [899]],
    ["Refurbished Available at $35 $65 Save $26! $39", [65, 39]],
    ["$939.99 More options from $899.99", [939.99]],
    ["£7.49 + 3 offers from £5", [7.49]],
    ["$749.99 More options from $749.99 - $1,452.63", [749.99]],
    ["249:- 2 för 399:-", [249]],
    ["Buy 2 for £8 £5", [5]],
    ["Regular Price Was NZ$31.34 Sale Price NZ$28.83", [28.83]],
    // With no other price, it is the price.
    ["Refurbished Available at $35", [35]],
    ["More options from $899.99", [899.99]],
  ])("does not take another offer for the price in %j", (line, prices) => {
    expect(entryPrices(`[Card](https://s.test/a) ${line}`)).toMatchObject([{ prices }]);
  });

  it.each([
    "£7 Previous price £9",
    "Recommended Retail Price: £9 Price: £7",
    "£7 MRP £9",
    "£7 -28% UVP: £9",
    "£7reg £9 Sale",
    "£7 Tidigare pris £9",
    "Price reduced from £9 to £7",
    "Preis reduziert von £9 bis £7",
    "£7 -9% 30-days best price: £9",
    "£7 -9% 30-Tage-Bestpreis: £9",
    // Said once and printed twice.
    "£7 The price was £9 £9",
    "£9 £7 The price was £9",
    "Was £9 Reduced £7 Save £2",
  ])("leaves out the old price in %j", (line) => {
    expect(entryPrices(`[Card](https://s.test/a) ${line}`)).toMatchObject([{ prices: [7] }]);
  });

  it("keeps both ends of a price range", () => {
    expect(entryPrices("[Card](https://s.test/a) £899 - £1,479")).toMatchObject([{ prices: [899, 1479] }]);
    expect(entryPrices("[Card](https://s.test/a) £899-£1,479")).toMatchObject([{ prices: [899, 1479] }]);
  });

  const priceList = (...lines: string[]) => entryPrices(lines.map((line, i) => `[Card ${i}](https://s.test/${i}) ${line}`).join("\n")).map((e) => e.prices);

  // AWD-IT and Proshop print the second price with no label at all.
  it("knows the price without VAT by its page, where every listing has the same gap", () => {
    expect(priceList("£449.99 £374.99", "£1,288.93 £1,074.11", "£99", "£115.95 £96.62")).toEqual([[449.99], [1288.93], [99], [115.95]]);
    expect(priceList("484,24 € (406,92 €)", "9.399,90 € (7.899,08 €)", "1.099,48 € (923,93 €)")).toEqual([[484.24], [9399.9], [1099.48]]);
  });

  it.each([19, 20, 21, 22, 23, 24])("knows a price without %i% VAT", (rate) => {
    const prices = [119.95, 459.5, 1099];
    expect(priceList(...prices.map((price) => `€${price} €${(price / (1 + rate / 100)).toFixed(2)}`))).toEqual(prices.map((price) => [price]));
  });

  it("does not take a sale for VAT", () => {
    const sale = [[59.99, 49.99], [120, 100], [24, 20], [45, 30], [80, 70]];
    expect(priceList(...sale.map(([was, now]) => `£${was} £${now}`))).toEqual(sale);
    // Shelf prices, whatever the gap, and neither is a fifth off everything: 25% VAT looks just like it.
    const four = [[12, 10], [30, 25], [60, 50], [59.99, 49.99]];
    expect(priceList(...four.map(([was, now]) => `£${was} £${now}`))).toEqual(four);
    expect(priceList("€100 €80", "€50 €40", "€200 €160")).toEqual([[100, 80], [50, 40], [200, 160]]);
  });

  // For a rental the monthly figure is the price.
  it("keeps a monthly price when it is the only kind there is", () => {
    const rental = "[2 bed flat, Leith](https://let.test/1)\n£1,250 pcm\n£288 pw";
    expect(matchPageSegments(rental, { priceMax: 1300, priceMin: 1000 })).toHaveLength(1);
  });

  // Morele's 6 999 zł card passed "under 1500 zł" as 999. The first number can also be the end of a name.
  it.each([
    ["Cena 6 999 zł", []],
    ["iPhone 15 799 kr", []],
    ["Cena 6 999,-", []],
    ["od 2 299 DKK", []],
    ["iPhone 15 Pro 799 kr", [799]],
    ["4,8 799 kr", [799]],
    ["PlayStation 5 1.549 kr", [1549]],
  ])("reads no price where a space may be in its thousands: %j", (text, prices) => {
    expect(findPrices(text)).toEqual(prices);
    expect(entryPrices(`[Card](https://s.test/a) ${text}`)).toEqual(prices.length > 0 ? [expect.objectContaining({ prices })] : []);
  });

  it("does not take what follows a dollar price's code for a price", () => {
    expect(findPrices("$24.99 USD\n4.85 stars")).toEqual([24.99]);
    expect(findPrices("$24.99 USD 4.85 stars")).toEqual([24.99]);
    expect(findPrices("USD\n4.85 stars")).toEqual([]);
  });

  it.each(["DKK", "SEK", "NOK", "PLN", "CZK"])("reads a price in %s by its code", (code) => {
    expect(entryPrices(`[Card](https://s.test/a) 1.299,00 ${code}`)).toEqual([{ url: "https://s.test/a", prices: [1299], currency: code }]);
    expect(entryPrices(`[Card](https://s.test/a) ${code} 1.299,00`)).toEqual([{ url: "https://s.test/a", prices: [1299], currency: code }]);
    expect(findPrices(`5 ${code}X`)).toEqual([]);
  });

  it.each(["£1,449 £36/mo", "£1,449 £36 a month", "£1,449 £36 pm", "£1,449 RRP £1,679", "Save £230 £1,449", "£1,449 Holiday Savings £90.00", "£1,449 Save £800", "Was £3,649 Save £2,200 Now £1,449", "Was £1,679 Black Friday Savings £1,449", "£1,449 Deposit £145", "From £36/mo Black Friday Savings £1,449", "£1,449 Deposit (10%) £145", "Was £3,449 Now £1,449 Save £2,000", "Was £1,679 Now £1,449"])("reads 1449 from %j", (line) => {
    expect(entryPrices(`[Card](https://s.test/a) ${line}`)).toEqual([{ url: "https://s.test/a", prices: [1449], currency: "GBP" }]);
  });
});
