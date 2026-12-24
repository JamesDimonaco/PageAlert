import { expect, test } from "vitest";
import { hiddenItems } from "./hidden-items";

// Dismiss stores the canonical link. Overview compared it with the raw one
// and went on listing the item as a match.
test("an item stays hidden however its link was stored", () => {
  const item = { title: "RTX 5080", url: "https://www.shop.test/p/triple?utm_source=x" };
  expect(hiddenItems(["shop.test/p/triple"])(item)).toBe(true);
  expect(hiddenItems(["https://www.shop.test/p/triple?utm_source=y"])(item)).toBe(true);
  expect(hiddenItems(["shop.test/p/twin"])(item)).toBe(false);
});
