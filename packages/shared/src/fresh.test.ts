import { describe, expect, it } from "vitest";
import { applyMatchConditions } from "./match";
import { currentItems, readFresh, withProductRead, type FreshRead } from "./fresh";
import type { ExtractionSchema } from "./types";

const LIST = "https://shop.test/rtx-5080";
const url = (id: string) => `https://shop.test/p/${id}`;

const schema: ExtractionSchema = {
  fields: {},
  items: [
    { title: "RTX 5080 Triple Fan", url: url("triple"), price: 1679, currency: "GBP" },
    { title: "RTX 5080 Twin Fan", url: url("twin"), price: 1599, currency: "GBP" },
  ],
  matchConditions: { priceMax: 1500 },
};
const monitor = { schema, url: LIST };

const judged = (id: string, over: Partial<Parameters<typeof readFresh>[1]["judged"][number]> = {}) => ({
  title: "RTX 5080 Triple Fan",
  url: url(id),
  price: 1449,
  snippet: `[RTX 5080 Triple Fan](${url(id)}) £1,449`,
  matched: true,
  ...over,
});
const titles = (reads: FreshRead[]) =>
  applyMatchConditions(currentItems({ ...monitor, freshReads: reads }), schema.matchConditions).map((i) => i.title);

describe("what a routine check learns reaches the monitor page", () => {
  // The alert said £1,449 and the page behind it said "none match yet".
  it("shows an alerted dip at its new price, as a match", () => {
    const { reads, priceChanges } = readFresh(monitor, { entries: [], judged: [judged("triple")] });
    expect(currentItems({ ...monitor, freshReads: reads })[0]).toMatchObject({ price: 1449, currency: "GBP" });
    expect(titles(reads)).toEqual(["RTX 5080 Triple Fan"]);
    expect(priceChanges).toEqual([
      { title: "RTX 5080 Triple Fan", oldPrice: 1679, newPrice: 1449, change: -230, changePercent: -13.7, currency: "GBP" },
    ]);
  });

  it("shows a rise that is still over the limit, which no alert covers", () => {
    const { reads, priceChanges } = readFresh(monitor, { entries: [{ url: url("triple"), prices: [1729] }], judged: [] });
    expect(currentItems({ ...monitor, freshReads: reads })[0]!.price).toBe(1729);
    expect(priceChanges.map((c) => c.newPrice)).toEqual([1729]);
  });

  it("stops showing a match once its price climbs back", () => {
    const dip = readFresh(monitor, { entries: [], judged: [judged("triple")] }).reads;
    const back = readFresh({ ...monitor, freshReads: dip }, { entries: [{ url: url("triple"), prices: [1679] }], judged: [] });
    expect(titles(back.reads)).toEqual([]);
    expect(back.priceChanges).toMatchObject([{ oldPrice: 1449, newPrice: 1679 }]);
  });

  it("reports a price change once, not on every check after it", () => {
    const { reads } = readFresh(monitor, { entries: [{ url: url("twin"), prices: [1559] }], judged: [] });
    expect(readFresh({ ...monitor, freshReads: reads }, { entries: [{ url: url("twin"), prices: [1559] }], judged: [] }).priceChanges).toEqual([]);
  });

  // "£1,599 or £49 a month": guessing would put a finance payment on screen.
  it("keeps the known price when the entry still shows it, or shows several others", () => {
    for (const prices of [[1599, 49], [1550, 49], []]) {
      const { reads } = readFresh(monitor, { entries: [{ url: url("twin"), prices }], judged: [] });
      expect(currentItems({ ...monitor, freshReads: reads })[1]!.price).toBe(1599);
    }
  });

  it("joins a listing whose link is re-stamped on every request", () => {
    const { reads } = readFresh(monitor, { entries: [{ url: `${url("twin")}?utm_source=x`, prices: [1559] }], judged: [] });
    expect(currentItems({ ...monitor, freshReads: reads })[1]!.price).toBe(1559);
  });

  it("adds an alerted listing the last full read never saw", () => {
    const { reads, added } = readFresh(monitor, { entries: [], judged: [judged("new", { title: "RTX 5080 White" })] });
    const items = currentItems({ ...monitor, freshReads: reads });
    expect(items).toHaveLength(3);
    expect(items[2]).toMatchObject({ title: "RTX 5080 White", url: url("new"), price: 1449, currency: "GBP" });
    expect(added.map((i) => i.title)).toEqual(["RTX 5080 White"]);
    // Seen again it is not new, and its price still moves.
    const next = readFresh({ ...monitor, freshReads: reads }, { entries: [{ url: url("new"), prices: [1399] }], judged: [] });
    expect(next.added).toEqual([]);
    expect(currentItems({ ...monitor, freshReads: next.reads })[2]!.price).toBe(1399);
  });

  // The keyword was on the page but not in the AI's own words for the item.
  it("matches on the words the check matched on", () => {
    const strict = { ...schema, matchConditions: { priceMax: 1500, mustInclude: ["16gb"] } };
    const { reads } = readFresh({ ...monitor, schema: strict }, { entries: [], judged: [judged("triple", { snippet: "RTX 5080 16GB £1,449" })] });
    const items = currentItems({ url: LIST, schema: strict, freshReads: reads });
    expect(applyMatchConditions(items, strict.matchConditions)).toHaveLength(1);
  });

  it("does not add an entry that was judged and turned down", () => {
    const { reads } = readFresh(monitor, { entries: [], judged: [judged("cable", { matched: false })] });
    expect(currentItems({ ...monitor, freshReads: reads })).toHaveLength(2);
  });

  // The page showed a green match nobody was alerted about.
  it("does not show a listing the AI turned down as a match", () => {
    const down = judged("triple", { matched: false, turnedDown: true });
    const { reads } = readFresh(monitor, { entries: [{ url: url("triple"), prices: [1449] }], judged: [down] });
    expect(currentItems({ ...monitor, freshReads: reads })[0]!.price).toBe(1449);
    expect(titles(reads)).toEqual([]);
    const later = readFresh({ ...monitor, freshReads: reads }, { entries: [], judged: [judged("triple", { price: 1399 })] });
    expect(titles(later.reads)).toEqual(["RTX 5080 Triple Fan"]);
  });

  // The scorer timing out is not a yes.
  it("keeps the AI's no when a later check could not ask it", () => {
    const { reads } = readFresh(monitor, { entries: [{ url: url("triple"), prices: [1449] }], judged: [judged("triple", { matched: false, turnedDown: true })] });
    const later = readFresh({ ...monitor, freshReads: reads }, { entries: [], judged: [judged("triple", { matched: false })] });
    expect(titles(later.reads)).toEqual([]);
  });

  it("prices a new listing in its own currency when the page's is not known", () => {
    const empty = { url: LIST, schema: { ...schema, items: [] } };
    const { reads } = readFresh(empty, { entries: [], judged: [judged("new", { currency: "GBP" }), judged("us", { currency: "$" })] });
    expect(currentItems({ ...empty, freshReads: reads }).map((i) => i.currency)).toEqual(["GBP", undefined]);
  });

  // A proxied check can be served the US page.
  it.each(["$", "EUR"])("does not take a price in %s for one in pounds", (currency) => {
    const { reads } = readFresh(monitor, { entries: [{ url: url("triple"), prices: [1999], currency }], judged: [judged("twin", { currency })] });
    expect(currentItems({ ...monitor, freshReads: reads }).map((i) => i.price)).toEqual([1679, 1599]);
  });

  it("takes a dollar price for a listing in Canadian dollars", () => {
    const cad = { url: LIST, schema: { ...schema, items: [{ ...schema.items[0]!, currency: "CAD" }] } };
    const { reads } = readFresh(cad, { entries: [{ url: url("triple"), prices: [1999], currency: "$" }], judged: [] });
    expect(currentItems({ ...cad, freshReads: reads })[0]!.price).toBe(1999);
  });

  it("joins an alert to a listing the full read saved without a link", () => {
    const { url: _url, ...unlinked } = schema.items[0]!;
    const page = { url: LIST, schema: { ...schema, items: [unlinked, schema.items[1]!] } as ExtractionSchema };
    const { reads, priceChanges } = readFresh(page, { entries: [], judged: [judged("triple")] });
    expect(currentItems({ ...page, freshReads: reads }).map((i) => i.price)).toEqual([1449, 1599]);
    expect(priceChanges).toMatchObject([{ oldPrice: 1679, newPrice: 1449 }]);
  });

  it("shows stock the check read, and clears an old sold-out on a match", () => {
    const sold = readFresh(monitor, { entries: [], judged: [judged("triple", { matched: false, inStock: false })] }).reads;
    expect(currentItems({ ...monitor, freshReads: sold })[0]!.inStock).toBe(false);
    const back = readFresh({ ...monitor, freshReads: sold }, { entries: [], judged: [judged("triple", { inStock: null })] }).reads;
    expect(currentItems({ ...monitor, freshReads: back })[0]!.inStock).toBeNull();
  });
});

describe("a page about one product", () => {
  const page = { url: url("triple"), schema: { ...schema, items: [schema.items[0]!] } };

  const read = { price: 144900, currency: "GBP", inStock: false };

  it("shows the product read's price and stock", () => {
    const [item] = currentItems({ ...page, freshReads: withProductRead(page, read) });
    expect(item).toMatchObject({ price: 1449, currency: "GBP", inStock: false });
  });

  // The AI reads the product itself. The page's text also prints bundles and accessories.
  it("keeps the product read over a price found beside the product's link", () => {
    const freshReads = withProductRead(page, read);
    const check = { entries: [{ url: url("triple"), prices: [49] }], judged: [judged("triple", { price: 49 })] };
    const { reads } = readFresh({ ...page, freshReads }, { ...check, productRead: true });
    expect(currentItems({ ...page, freshReads: reads })[0]!.price).toBe(1449);
  });

  it("keeps what an unreadable product read leaves out", () => {
    const freshReads = withProductRead({ ...page, freshReads: withProductRead(page, read) }, {});
    expect(currentItems({ ...page, freshReads })[0]).toMatchObject({ price: 1449, inStock: false });
  });

  // The page's price can sit under a link that is not the product's own.
  it("puts an alerted price on the product, not on a new row", () => {
    const { reads } = readFresh(page, { entries: [], judged: [{ ...judged("menu"), title: "Skip to content" }] });
    const items = currentItems({ ...page, freshReads: reads });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ title: "RTX 5080 Triple Fan", price: 1449 });
  });

  it.each([
    ["the page's own link", `${url("triple")}?utm_source=x`, "RTX 5080"],
    ["a link that shares only a common word", url("menu"), "Sign up for the newsletter"],
  ])("puts it on the product from %s", (_case, link, title) => {
    const unlinked = { url: url("triple"), schema: { ...schema, items: [{ title: "The RTX 5080 Triple Fan for gaming", price: 1679, currency: "GBP" }] } };
    const { reads } = readFresh(unlinked, { entries: [], judged: [judged("triple", { url: link, title })] });
    expect(currentItems({ ...unlinked, freshReads: reads }).map((i) => i.price)).toEqual([1449]);
  });

  // Its restock alerts, but a product page's entry is never judged again.
  it("forgets the AI's no once the product read says yes", () => {
    const down = readFresh(page, { entries: [], judged: [judged("triple", { matched: false, turnedDown: true })], productRead: true }).reads;
    const after = (matched: boolean) => currentItems({ ...page, freshReads: withProductRead({ ...page, freshReads: down }, { inStock: true, matched }) })[0];
    expect(after(true)).not.toHaveProperty("turnedDown");
    expect(after(false)).toHaveProperty("turnedDown", true);
  });

  // Monitors from before checks kept what they read. The full read can be 14 days older.
  it("shows the last product read where no check has kept one yet", () => {
    const old = { ...page, alertOn: { priceDrop: true }, lastSeen: { price: 144900, currency: "GBP", inStock: true } };
    expect(currentItems(old)[0]).toMatchObject({ price: 1449, inStock: true });
    expect(readFresh(old, { entries: [], judged: [], productRead: true }).reads).toHaveLength(1);
    // Off, the product is not read, so the full read is the newer one.
    expect(currentItems({ ...old, alertOn: {} })[0]!.price).toBe(1679);
    // Kept reads exist, so a full read has replaced it.
    expect(currentItems({ ...old, freshReads: [] })[0]!.price).toBe(1679);
  });

  it("puts it on the product when the page has no links", () => {
    const { reads } = readFresh(page, { entries: [], judged: [judged("triple", { url: null, title: "RTX 5080" })] });
    expect(currentItems({ ...page, freshReads: reads }).map((i) => i.price)).toEqual([1449]);
  });

  // "You may also like" would otherwise reprice the product being watched.
  it("does not put a related product's price on it", () => {
    const { reads } = readFresh(page, { entries: [], judged: [{ ...judged("white"), title: "RTX 5080 White" }] });
    expect(currentItems({ ...page, freshReads: reads }).map((i) => [i.title, i.price])).toEqual([
      ["RTX 5080 Triple Fan", 1679],
      ["RTX 5080 White", 1449],
    ]);
  });

  // Another listing's price would otherwise land on the product being watched.
  it("does not put it on the product when the page lists others too", () => {
    const { reads } = readFresh({ ...page, schema }, { entries: [], judged: [{ ...judged("other"), title: "RTX 5080 White" }] });
    const items = currentItems({ ...page, schema, freshReads: reads });
    expect(items.map((i) => i.price)).toEqual([1679, 1599, 1449]);
  });
});

// Prod, 31/12/2026: a Kepler Track opening went after an hour. The page would
// have called it a match until the next full read, up to 14 days on.
describe("a match that leaves the page", () => {
  const cheap = { ...schema, matchConditions: { priceMax: 1700 } };
  const listing = { schema: cheap, url: LIST };
  const twinKey = "shop.test/p/twin";
  const matching = (reads: FreshRead[]) =>
    applyMatchConditions(currentItems({ ...listing, freshReads: reads }), cheap.matchConditions).map((i) => i.title);

  it("stops being a match, and is reported once", () => {
    const { reads, gone } = readFresh(listing, { entries: [], judged: [], left: [twinKey] });
    expect(gone.map((i) => i.title)).toEqual(["RTX 5080 Twin Fan"]);
    expect(matching(reads)).toEqual(["RTX 5080 Triple Fan"]);
    expect(readFresh({ ...listing, freshReads: reads }, { entries: [], judged: [], left: [twinKey] }).gone).toEqual([]);
  });

  it("goes for one a routine check found, too", () => {
    const found = readFresh(listing, { entries: [], judged: [judged("new", { title: "RTX 5080 White" })] }).reads;
    expect(matching(found)).toContain("RTX 5080 White");
    const { reads, gone } = readFresh({ ...listing, freshReads: found }, { entries: [], judged: [], left: ["shop.test/p/new"] });
    expect(gone.map((i) => i.title)).toEqual(["RTX 5080 White"]);
    expect(matching(reads)).not.toContain("RTX 5080 White");
  });

  it("is a match again, listed once, when it comes back", () => {
    const left = readFresh(listing, { entries: [], judged: [], left: [twinKey] }).reads;
    const back = readFresh({ ...listing, freshReads: left }, { entries: [], judged: [judged("twin", { title: "RTX 5080 Twin Fan" })] });
    expect(matching(back.reads)).toEqual(["RTX 5080 Triple Fan", "RTX 5080 Twin Fan"]);
  });

  it("is not reported gone when its price is what ruled it out", () => {
    const { gone, priceChanges } = readFresh(listing, { entries: [{ url: url("twin"), prices: [1799] }], judged: [], left: [twinKey] });
    expect(gone).toEqual([]);
    expect(priceChanges).toMatchObject([{ newPrice: 1799 }]);
  });

  // "was £1,999, now £1,799": two prices, so neither is known to be the price, but both are over.
  it("is not reported gone when every price it now shows rules it out", () => {
    const { gone, reads } = readFresh(listing, { entries: [{ url: url("twin"), prices: [1999, 1799] }], judged: [], left: [twinKey] });
    expect(gone).toEqual([]);
    expect(matching(reads)).toEqual(["RTX 5080 Triple Fan"]);
    expect(currentItems({ ...listing, freshReads: reads })[1]).toMatchObject({ price: 1799 });
  });

  // A booked night keeps its price and its link, so only the price ruling it out says it is still there.
  it("is gone when it is still priced in range", () => {
    const { gone } = readFresh(listing, { entries: [{ url: url("twin"), prices: [1649] }], judged: [], left: [twinKey] });
    expect(gone.map((i) => i.title)).toEqual(["RTX 5080 Twin Fan"]);
  });

  it("says nothing about an entry that was never a match", () => {
    const { gone, reads } = readFresh(monitor, { entries: [], judged: [], left: ["shop.test/p/twin", "shop.test/about"] });
    expect(gone).toEqual([]);
    expect(reads).toEqual([]);
  });

  // The page being watched did not leave itself: its words changed.
  it("never calls a product page's own product gone", () => {
    const page = { url: url("twin"), schema: { ...cheap, items: [cheap.items[1]!] } };
    expect(readFresh(page, { entries: [], judged: [], left: [twinKey] }).gone).toEqual([]);
  });
});

// Each one keeps page text on the monitor row, and Convex rejects a row over 1 MB.
it("keeps the newest 100 listings found since the last full read", () => {
  const found = Array.from({ length: 101 }, (_, i) => judged(`new-${i}`, { title: `Card ${i}` }));
  const { reads } = readFresh(monitor, { entries: [], judged: found });
  expect(reads).toHaveLength(100);
  expect(reads[0]!.found!.title).toBe("Card 1");
});

it("leaves a monitor with no fresh reads as the last full read left it", () => {
  expect(currentItems(monitor)).toEqual(schema.items);
  expect(currentItems({ url: LIST })).toEqual([]);
});
