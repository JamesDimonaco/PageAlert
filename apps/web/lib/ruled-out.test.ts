import { expect, test } from "vitest";
import { ruledOutReason } from "./ruled-out";

const GPU = { priceMax: 1500, mustInclude: ["5080"], mustExclude: ["refurbished"], inStockOnly: true };
const card = { title: "RTX 5080 Twin Fan", price: 1449, currency: "GBP", inStock: true };

// "None of the 42 items match yet" gave no way to tell a limit set £10 too
// low from a filter that would never match anything.
test("names each condition an item failed, in the shop's currency", () => {
  expect(ruledOutReason(card, GPU)).toBeNull();
  expect(ruledOutReason({ ...card, price: 1679 }, GPU)).toBe("Over £1,500");
  expect(ruledOutReason({ ...card, price: 1500 }, GPU)).toBeNull();
  expect(ruledOutReason({ ...card, title: "RTX 5070 Ti" }, GPU)).toBe("No “5080”");
  expect(ruledOutReason({ ...card, title: "RTX 5080 refurbished" }, GPU)).toBe("Has “refurbished”");
  expect(ruledOutReason({ ...card, inStock: false }, GPU)).toBe("Out of stock");
  expect(ruledOutReason({ title: "RTX 5080" }, GPU)).toBe("No price shown");
  expect(ruledOutReason({ ...card, price: 90 }, { priceMin: 99.5 })).toBe("Under £99.50");
});

// "Out of stock" on a full hut read as if PageAlert had misunderstood the page.
test("says a booking is not available, never out of stock", () => {
  expect(ruledOutReason({ title: "Mueller Hut, March 2027", inStock: false }, { inStockOnly: true, booking: true })).toBe("Not available");
});

test("names two at most, so a row stays one line", () => {
  expect(ruledOutReason({ title: "RTX 5070", price: 1679, currency: "GBP", inStock: false }, GPU)).toBe("Over £1,500 · Out of stock");
});

// One word in two lists is one reason to a reader.
test("says a missing word once", () => {
  expect(ruledOutReason({ title: "RTX 5070" }, { titleContains: ["5080"], mustInclude: ["5080"] })).toBe("No “5080”");
});

test("says the AI ruled an item out only when nothing plainer did", () => {
  const card = { title: "RTX 5080", price: 1449, currency: "GBP", inStock: true, turnedDown: true };
  expect(ruledOutReason(card, GPU)).toBe("Ruled out by the AI");
  expect(ruledOutReason({ ...card, price: 1679 }, GPU)).toBe("Over £1,500");
});

test("says a match has gone, not that it still counts", () => {
  expect(ruledOutReason({ title: "RTX 5080", price: 1449, currency: "GBP", inStock: true, gone: true }, GPU)).toBe("Not there at the last check");
});
