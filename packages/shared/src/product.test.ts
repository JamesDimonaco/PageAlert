import { describe, expect, test } from "vitest";
import { convertibleToProduct, isArticlePage, isComparisonSite, isProductMonitor, isTravellerOnlyShop, neverRead, PRODUCT_EXCERPT_MAX, productExcerpt, productItem } from "./product";

describe("productExcerpt", () => {
  // Churn outside the buy box must not change the excerpt, or every check
  // pays for a re-read.
  test("starts at the title and stops before far-off page text", () => {
    const page = `[Home](https://shop.test/)\nSony WH-1000XM5\n£299.00\nOut of stock\n${"x".repeat(1000)}\nRecently viewed: 3`;
    const { excerpt, matched } = productExcerpt(page, "Sony  WH-1000XM5");
    expect(matched).toBe(true);
    expect(excerpt).toContain("Out of stock");
    expect(excerpt).not.toContain("Recently viewed");
  });

  // Shops print typographic dashes and quotes where the AI's copy of the
  // title has plain ones. A miss here drops the monitor to whole-page reads.
  test("finds a title whose dashes, quotes and case differ from the page", () => {
    const page = "Menu\nAPPLE IPAD PRO 11\u2033 \u2013 SPACE GREY\u2122\nIn stock";
    const { excerpt, matched } = productExcerpt(page, 'Apple iPad Pro 11" - Space Grey');
    expect(matched).toBe(true);
    expect(excerpt.startsWith("Menu APPLE IPAD PRO")).toBe(true);
  });

  // A tracking token in a link changes on every load; left in, it would
  // re-bill the product on every check.
  test("drops link targets", () => {
    expect(productExcerpt("Sony WH-1000XM5 [Add to basket](https://shop.test/cart?t=abc123)", "Sony WH-1000XM5").excerpt)
      .toBe("Sony WH-1000XM5 [Add to basket]");
  });

  // Prod, 15/11/2026: the search's title was "PowerColor Reaper Radeon RX
  // 9060 XT 16GB"; PB Tech writes "Powercolor Reaper AMD Radeon RX 9060 XT
  // 16GB GDDR6". The exact search missed, the fallback found the empty cart's
  // $0.00, and every product read came back with no price or stock.
  test("finds a title whose words appear together in another order or with extra words", () => {
    const page = `Brands PowerColor Cart $0.00 ${"nav ".repeat(100)}Powercolor Reaper AMD Radeon RX 9060 XT 16GB GDDR6 $799.00 Out of stock`;
    const { excerpt, matched } = productExcerpt(page, "PowerColor Reaper Radeon RX 9060 XT 16GB");
    expect(matched).toBe(true);
    expect(excerpt).toContain("$799.00 Out of stock");
  });

  // A short word must not match inside another, such as "11" in "$1,119".
  test("matches title words whole, not inside other words or prices", () => {
    const page = `Apple iPad Air 13 M2 $1,119 ${"z ".repeat(200)} Apple iPad Air M2 11-inch $899 In stock`;
    const { excerpt, matched } = productExcerpt(page, "Apple iPad Air 11 M2");
    expect(matched).toBe(true);
    expect(excerpt).toContain("$899 In stock");
    expect(excerpt.startsWith("Apple iPad Air 13")).toBe(false);
  });

  // A false match is worse than a miss: the monitor then hashes only the
  // wrong slice and stops re-reading on page changes. Found in review, 15/11/2026.
  test("does not match a short title on navigation", () => {
    const page = `Sony Bose | Headphones Speakers ${"nav ".repeat(300)} Sony WH-1000XM5 Wireless Headphones $299`;
    expect(productExcerpt(page, "Sony headphones").matched).toBe(false);
  });

  test("does not take a title's words from two neighbouring products", () => {
    const page = "Apple iPad Air 11 M3 $999 | Apple iPad Air 13 M2 $1,119";
    expect(productExcerpt(page, "Apple iPad Air 11 M2").matched).toBe(false);
  });

  test("keeps one-letter words, so Series X does not match Series S", () => {
    const page = "Microsoft Xbox Series S 1TB Console $499 In stock";
    expect(productExcerpt(page, "Microsoft Xbox Series X 1TB Console").matched).toBe(false);
  });

  test("ignores punctuation stuck to a title word", () => {
    const page = `${"nav ".repeat(100)}Sony WH-1000XM5 Headphones (Black) $299 In stock`;
    expect(productExcerpt(page, "Sony WH-1000XM5, Black").matched).toBe(true);
  });

  test("does not match title words scattered across the page", () => {
    const page = `PowerColor ${"x ".repeat(400)} Reaper ${"y ".repeat(400)} Radeon RX 9060 XT 16GB $10`;
    expect(productExcerpt(page, "PowerColor Reaper Radeon RX 9060 XT 16GB").matched).toBe(false);
  });

  // Prod, 19/11/2026: Extreme PC prints the title in the breadcrumb, then in
  // the heading, then a hidden review form. The window from the breadcrumb
  // ended at "Now:", so every read found stock but never the price.
  test("starts at the title that has the price after it, not an earlier mention", () => {
    const form = "Rating Required Select Rating 1 star (worst) 5 stars (best) Name Email Required ".repeat(8);
    const title = "Kingston NV3 1TB M.2 NVMe Internal SSD-PCIe Gen 4";
    const page = `Menu [Home] [${title}] [Kingston] ${title} (No reviews yet) ${form}${title} Auckland Stock: 5+ in stock Now: $319.00`;
    for (const search of [title, "Kingston NV3 1TB M.2 NVMe SSD PCIe Gen 4"]) {
      const { excerpt, matched } = productExcerpt(page, search);
      expect(matched).toBe(true);
      expect(excerpt).toContain("Now: $319.00");
    }
  });

  // "$31" read from a cut "$319.00" is a wrong price, worse than none.
  test("does not count a price cut off at the window's edge", () => {
    const title = "Sony WH-1000XM5";
    const pad = "x".repeat(700 - title.length - 1 - "$31".length);
    const page = `${title} ${pad}$319.00 Out of stock`.replace(`${pad}$319`, `${pad.slice(0, -title.length - 1)}${title} $319`);
    expect(page.indexOf("$319") + "$31".length).toBe(700);
    expect(productExcerpt(page, title).excerpt).toContain("$319.00");
  });

  // A page with no price near any mention keeps today's excerpt, so its hash
  // does not move and buy a re-read.
  test("falls back to the first mention when none has a price after it", () => {
    const page = `Sony WH-1000XM5 ${"x ".repeat(500)} Sony WH-1000XM5 Out of stock`;
    expect(productExcerpt(page, "Sony WH-1000XM5").excerpt.startsWith("Sony WH-1000XM5 x")).toBe(true);
  });

  // Newegg names the product in a review form above the buy box, with a price
  // comparison beside it. The first price was not the one to pay.
  test("prefers the title whose price has a buy button", () => {
    const title = "Gigabyte RTX 5080 Gaming OC";
    const page = `Compare from $1,850.00 ${title} rated by 318 buyers, others paid $2,384.99 ${"x ".repeat(500)}${title} $1,999.99 + free shipping Add to cart`;
    expect(productExcerpt(page, title).excerpt).toContain("$1,999.99 + free shipping Add to cart");
  });

  // Thomann prints a page of specs between the two, so the read had no price at all.
  const specs = "Frets 24 Scale 648 mm ".repeat(80);
  test.each([
    ["£1,444 In stock Add to Basket", "£1,444 In stock"],
    ["1.198 € inkl. MwSt. In den Warenkorb", "1.198 € inkl. MwSt. In den Warenkorb"],
    ["£1,444 Sold out", "£1,444 Sold out"],
    ["115 € Sofort verfügbar", "115 € Sofort verfügbar"],
    ["11 490 kr Lägg i varukorg", "11 490 kr Lägg i varukorg"],
  ])("reaches a buy box far below the title: %j", (box, shown) => {
    const page = `Home Strandberg Boden Metal ${specs}${box} ${"Shipping and returns ".repeat(60)}Recently viewed: 3`;
    const { excerpt, matched } = productExcerpt(page, "Strandberg Boden Metal");
    expect(matched).toBe(true);
    expect(excerpt).toContain("Strandberg Boden Metal");
    expect(excerpt).toContain(shown);
    expect(excerpt.length).toBeLessThanOrEqual(PRODUCT_EXCERPT_MAX);
    expect(excerpt).not.toContain("Recently viewed");
  });

  // A wrong price is worse than none: with the product gone, the only price left can be another's.
  // A strap read as the price of the guitar it was shown below, "in stock".
  test.each(["You may also like", "Related products", "No longer available.", "Customers also bought"])("does not take the price below %j for a far buy box", (heading) => {
    const page = `Boden Metal ${"x ".repeat(500)}${heading} Strap £9.99 Add to basket`;
    expect(productExcerpt(page, "Boden Metal").excerpt).not.toContain("£9.99");
  });

  test.each(["£1,250 pcm", "RRP £1,250", "Available from £1,250"])("finds the only price a page has, though it is %j", (price) => {
    const page = `Riverside Flat Leeds ${"x ".repeat(500)} Riverside Flat Leeds ${price}`;
    expect(productExcerpt(page, "Riverside Flat Leeds").excerpt).toContain("£1,250");
    expect(productExcerpt(`${"x ".repeat(500)}${price}`, "Riverside Flat Leeds").excerpt).toContain("£1,250");
  });

  test("does not take a recommended product's price for a far buy box", () => {
    const cards = ["A", "B", "C"].map((name) => `• [Strap ${name}](https://s.test/${name})\n£9.99\nAdd to basket`).join("\n\n");
    const page = `Strandberg Boden Metal\n${specs}\n\n${cards}\n\nHelp`;
    expect(productExcerpt(page, "Strandberg Boden Metal").excerpt).not.toContain("£9.99");
  });

  // Each stands after the first mention of the title, and none is what it costs.
  test.each([
    `\n\n${["A", "B", "C"].map((name) => `• [Strap ${name}](https://s.test/${name})\n£9.99`).join("\n\n")}\n\n`,
    " goes with [Strap £9.99](https://s.test/a) ",
    " from £36 per month ",
    " was £1,600 ",
    " save £200 ",
    " deposit £50 ",
    " earn £20 ",
    " 3 offers from £900 ",
  ])("does not start from the title before %j", (aside) => {
    const page = `Home £5 delivery Boden Metal${aside}${specs}\nBoden Metal £1,444`;
    expect(productExcerpt(page, "Boden Metal").excerpt).toContain("£1,444");
  });

  test("takes a price in a link when the page has no other", () => {
    const page = `Boden Metal ${specs}Boden Metal [Buy for £1,444](https://s.test/buy)`;
    expect(productExcerpt(page, "Boden Metal").excerpt).toContain("£1,444");
  });

  // Scan's buy box is one of three boxes side by side, so it is marked as a card.
  test("takes the price of the card that has the title in it", () => {
    const page = `Menu\n\n• Boden Metal\n£1,444\nIn stock\n\n• [Strap](https://s.test/a)\n£9.99\nIn stock\n\n${specs}Boden Metal £12 postage`;
    expect(productExcerpt(page, "Boden Metal").excerpt).toContain("£1,444");
  });

  test("goes only to a price below the title with a buy button near it", () => {
    const far = (above: string, below: string) => productExcerpt(`${above} Boden Metal ${specs}${below}`, "Boden Metal").excerpt;
    expect(far("Strap £9.99 Add to basket", "Help")).not.toContain("…");
    expect(far("Home", "Spend £50 for free delivery")).not.toContain("£50");
    expect(far("Home", `£1,444 ${"x".repeat(250)} Add to basket`)).toContain("£1,444");
    expect(far("Home", `£1,444 ${"x".repeat(350)} Add to basket`)).not.toContain("£1,444");
  });

  test("reads a page of nothing but links, cards or titles in linear time", () => {
    const started = performance.now();
    for (const page of [
      `Boden Metal ${"[a £1] ".repeat(40_000)}`,
      `Boden Metal\n\n${"• [a] £1\n\n".repeat(40_000)}`,
      `${"Boden Metal ".repeat(40_000)}${"£1 ".repeat(40_000)}`,
    ]) productExcerpt(page, "Boden Metal");
    expect(performance.now() - started).toBeLessThan(10_000);
  }, 30_000);

  // An unmatched title must still give the reader something with a price in
  // it, and say so, so the caller can fall back to whole-page changes.
  test("without the title, says so and starts near the first price", () => {
    const page = `${"nav ".repeat(200)}Headphones £299.00 Out of stock`;
    const { excerpt, matched } = productExcerpt(page, "Sony WH-1000XM5");
    expect(matched).toBe(false);
    expect(excerpt).toContain("£299.00 Out of stock");
  });
});

// Prod, 13/11/2026: the Computer Lounge Noctua page holds the product plus 8
// "You may also like" items. Counting items alone said "listing", so stock
// and price alerts could never run on it.
describe("productItem", () => {
  const page = "https://computerlounge.co.nz/products/noctua-nh-l9a-am5-cpu-cooler";
  const noctua = { title: "Noctua NH-L9a-AM5 Low Profile CPU Cooler", price: 89, url: page };
  const related = [
    { title: "Noctua NH-L9a-AM5 Chromax Black", price: 99, url: "https://computerlounge.co.nz/products/noctua-nh-l9a-am5-chromax-black-cpu-cooler" },
    { title: "Noctua NH-L12S", price: 109, url: "https://computerlounge.co.nz/products/noctua-nh-l12s-low-profile-cpu-cooler-w-nf-a12x15-pwm" },
  ];

  test("picks the item that links to the page itself, wherever it sits", () => {
    expect(productItem({ items: [...related, noctua] }, page)).toEqual(noctua);
  });

  // Shops add tracking params; identity must survive them.
  test("matches the page through tracking params", () => {
    expect(productItem({ items: [noctua, ...related] }, `${page}?utm_source=pricespy`)).toEqual(noctua);
  });

  test("falls back to a lone item when none links to the page", () => {
    const lone = { title: "Sony WH-1000XM5", url: null };
    expect(productItem({ items: [lone] }, "https://shop.test/xm5")).toEqual(lone);
  });

  // A listing must stay a listing: its related items are the point.
  test("is null on a listing, where no item links to the page", () => {
    expect(productItem({ items: related }, "https://computerlounge.co.nz/collections/coolers")).toBeNull();
  });

  // Two items claiming the page is not one product.
  test("is null when two items link to the page", () => {
    expect(productItem({ items: [noctua, { ...noctua, title: "dup" }] }, page)).toBeNull();
  });

  // Watching one month of a hut reads as one item. Taken for a product, it got
  // "Find other stores" and a stock alert that other months' free nights set off.
  test("is null on a DOC hut's calendar, whose items are nights", () => {
    const schema = { items: [{ title: "Mueller Hut, January 2027: 31 nights full", inStock: false }] };
    expect(productItem(schema, "https://bookings.doc.govt.nz/Web/Default.aspx#!park/747/2487")).toBeNull();
  });

  // Prod, 14/11/2026: two PriceSpy pages with one layout read as 1 item and
  // as 4. Its items are shops' offers, so the count says nothing about the page.
  test("is null on a price comparison page, however many items it reads as", () => {
    const pricespy = "https://pricespy.co.nz/product.php?p=7327471";
    expect(productItem({ items: [{ title: "AMD Ryzen 5 7600", price: 46198, url: null }] }, pricespy)).toBeNull();
    expect(productItem({ items: [{ title: "x", url: pricespy }] }, pricespy)).toBeNull();
  });

  test("makes a related-items product page a product monitor", () => {
    expect(isProductMonitor({ url: page, schema: { items: [noctua, ...related] } })).toBe(true);
    expect(isProductMonitor({ url: "https://computerlounge.co.nz/collections/coolers", schema: { items: related } })).toBe(false);
  });
});

describe("isComparisonSite", () => {
  test("knows the comparison sites in the search regions, on any subdomain or country domain", () => {
    for (const url of [
      "https://pricespy.co.nz/product.php?p=5023628",
      "https://www.priceme.co.nz/Gigabyte-RX-9060-XT/p-123.aspx",
      "https://www.pricerunner.com/pl/1-2/x",
      "https://www.idealo.de/preisvergleich/OffersOfProduct/1.html",
      "https://www.staticice.com.au/cgi-bin/search.cgi?q=x",
      "https://nz.pcpartpicker.com/product/abc/gigabyte-b650i-ax",
      "https://www.geizhals.de/a123.html",
      "https://www.kelkoo.co.uk/c-1-x",
      "https://www.ledenicheur.fr/product.php?p=1",
      "https://www.trovaprezzi.it/prezzo_x.aspx",
      "https://tweakers.net/pricewatch/1/x.html",
      "https://www.google.com/shopping/product/1",
      "https://shopping.google.co.uk/x",
      // Prod, 19/11/2026: find_product offered a cheapies.nz deal post as a shop.
      "https://www.cheapies.nz/node/12345",
      "https://www.ozbargain.com.au/node/1",
      "https://www.hotukdeals.com/deals/x-1",
      "https://slickdeals.net/f/1",
      "https://www.mydealz.de/deals/x-1",
    ]) {
      expect(isComparisonSite(url), url).toBe(true);
    }
  });

  test("leaves shops alone, including ones whose name contains a comparison site's", () => {
    for (const url of ["https://www.pbtech.co.nz/product/1", "https://notpricespy.com/x", "https://shopping.example.com/p/1", "https://www.google.com/search?q=x", "not a url"]) {
      expect(isComparisonSite(url), url).toBe(false);
    }
  });
});

describe("isTravellerOnlyShop", () => {
  // Prod, 19/11/2026: find_product offered Auckland Airport's duty-free shop.
  test("knows airport and duty-free shops", () => {
    for (const url of [
      "https://themall.aucklandairport.co.nz/products/x",
      "https://www.heinemann-dutyfree.com/x",
      "https://www.aelia-dutyfree.co.nz/x",
      "https://www.dubaidutyfree.com/x",
    ]) {
      expect(isTravellerOnlyShop(url), url).toBe(true);
    }
  });

  test("leaves ordinary shops alone", () => {
    for (const url of ["https://www.pbtech.co.nz/product/1", "https://www.thewarehouse.co.nz/p/x", "https://www.airportparking.com/x", "not a url"]) {
      expect(isTravellerOnlyShop(url), url).toBe(false);
    }
  });
});

describe("isArticlePage", () => {
  // Prod, 14/11/2026: a product got box.co.uk/blog/... as a shop page.
  test("knows blog, news, review and guide pages by their path", () => {
    for (const url of [
      "https://www.box.co.uk/blog/steam-machine-release-date",
      "https://www.currys.co.uk/techtalk/news/1",
      "https://shop.test/reviews/sony-xm5",
      "https://shop.test/articles/x",
    ]) {
      expect(isArticlePage(url), url).toBe(true);
    }
  });

  test("leaves product pages alone, including ones whose slug holds such a word", () => {
    for (const url of [
      "https://www.pbtech.co.nz/product/VGA1/x",
      "https://shop.test/products/news-print-paper",
      "https://shop.test/p/review-kit",
      // Shops that sell magazines and printed guides file them so.
      "https://shop.test/magazine/issue-12",
      "https://shop.test/guides/lonely-planet-nz",
      "nope",
    ]) {
      expect(isArticlePage(url), url).toBe(false);
    }
  });
});

describe("a page that has never been read", () => {
  const blocked = { url: "https://shop.test/gpu", lastError: "Site is blocking automated access: HTTP 403" };

  test("can become a product, since only the user knows what is on it", () => {
    expect(neverRead(blocked)).toBe(true);
    expect(convertibleToProduct(blocked)).toBe(true);
  });

  test("is not offered before the first scan has failed, or for an article, a comparison site, a hut or a listing", () => {
    expect(convertibleToProduct({ url: blocked.url })).toBe(false);
    expect(convertibleToProduct({ ...blocked, url: "https://shop.test/blog/best-gpus" })).toBe(false);
    expect(convertibleToProduct({ ...blocked, url: "https://www.idealo.co.uk/compare/1/gpu.html" })).toBe(false);
    // As a product's listing a hut would never alert on a night that opens.
    expect(convertibleToProduct({ ...blocked, url: "https://bookings.doc.govt.nz/Web/Default.aspx#!park/747/2487" })).toBe(false);
    expect(convertibleToProduct({ ...blocked, groupId: "g1" })).toBe(false);
  });

  test("does not mean one that was read once, however the last check went", () => {
    const schema = { items: [{ title: "A", url: "https://shop.test/a" }, { title: "B", url: "https://shop.test/b" }] };
    expect(neverRead({ ...blocked, schema })).toBe(false);
    expect(convertibleToProduct({ ...blocked, schema })).toBe(false);
  });
});
