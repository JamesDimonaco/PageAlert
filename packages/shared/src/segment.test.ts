import { describe, expect, it } from "vitest";
import { applyMatchConditions } from "./match";
import { alertsOnScore, entryPrices, findPrices, matchPageSegments, segmentPage } from "./segment";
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
});

describe("matchPageSegments", () => {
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
    expect(performance.now() - start).toBeLessThan(2000);
  });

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
  });

  // For a rental the monthly figure is the price.
  it("keeps a monthly price when it is the only kind there is", () => {
    const rental = "[2 bed flat, Leith](https://let.test/1)\n£1,250 pcm\n£288 pw";
    expect(matchPageSegments(rental, { priceMax: 1300, priceMin: 1000 })).toHaveLength(1);
  });

  it.each(["£1,449 £36/mo", "£1,449 £36 a month", "£1,449 £36 pm", "£1,449 RRP £1,679", "Save £230 £1,449", "£1,449 Holiday Savings £90.00", "£1,449 Save £800", "Was £3,649 Save £2,200 Now £1,449", "Was £1,679 Black Friday Savings £1,449", "£1,449 Deposit £145", "From £36/mo Black Friday Savings £1,449", "£1,449 Deposit (10%) £145", "Was £3,449 Now £1,449 Save £2,000", "Was £1,679 Now £1,449"])("reads 1449 from %j", (line) => {
    expect(entryPrices(`[Card](https://s.test/a) ${line}`)).toEqual([{ url: "https://s.test/a", prices: [1449], currency: "GBP" }]);
  });
});
