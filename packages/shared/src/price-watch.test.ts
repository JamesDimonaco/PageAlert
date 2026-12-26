import { expect, test } from "vitest";
import { WATCHED_PAGES, readCards, type WatchedPage } from "./price-watch";

const page = (id: string): WatchedPage => {
  const found = WATCHED_PAGES.find((p) => p.id === id);
  if (!found) throw new Error(`No watched page ${id}`);
  return found;
};

// Card texts as Scan printed them on 26/12/2026, cut to the parts that matter.
const buyable = {
  title: "PALIT NVIDIA GeForce RTX 5080 GAMING PRO OC V1 16GB",
  url: "https://www.scan.co.uk/products/palit-5080",
  price: 1584.98,
  snippet: "Was: £1,699.99 £1,584.98 Free delivery on your entire basket From £39.59 per month for 48 months* PAYPAL Add To Basket Get it T",
};
const preOrder = {
  title: "Gigabyte AORUS NVIDIA GeForce RTX 5080 XTREME WATERFORCE 16GB",
  url: "https://www.scan.co.uk/products/gigabyte-5080",
  price: 1789.99,
  snippet: "£1,789.99 Free delivery on your entire basket PAYPAL Pre Order ETA 4-20 weeks",
};
const notifyMe = {
  title: "ASUS PRIME NVIDIA GeForce RTX 5080 16GB",
  url: "https://www.scan.co.uk/products/asus-5080",
  price: null,
  snippet: "Customer Review [(3)] NOTIFY ME when available Compare Quick view",
};

// The chart's line is the cheapest card a person can buy. A pre-order counted
// as buyable would draw a price nobody could pay that day. "Your entire
// basket" is a delivery offer printed on every card, not a buy button.
test("only a card with a buy button is buyable", () => {
  expect(readCards(page("rtx-5080-scan"), [buyable, preOrder, notifyMe])).toEqual([
    { title: buyable.title, url: buyable.url, price: 158498, buyable: true },
    { title: preOrder.title, url: preOrder.url, price: 178999, buyable: false },
    { title: notifyMe.title, url: notifyMe.url, buyable: false },
  ]);
});

// The scraper cuts a card's text at 600 characters. A cut before the button
// must read as unknown: called sold out, a cheap card would vanish unnoticed.
test("a priced card with no stock wording is unknown, not sold out", () => {
  const cut = { ...buyable, snippet: "Was: £1,699.99 £1,584.98 Free delivery on your entire basket From £39" };
  const [card] = readCards(page("rtx-5080-scan"), [cut]);
  expect(card).toEqual({ title: cut.title, url: cut.url, price: 158498 });
});

// With no price on any card, the scraper hands each card every price on the
// page. "Free delivery over £50" would then be the cheapest RTX 5080 ever.
test("a price the card does not print is not the card's price", () => {
  const [card] = readCards(page("rtx-5080-scan"), [{ ...notifyMe, price: 50 }]);
  expect(card).toEqual({ title: notifyMe.title, url: notifyMe.url, buyable: false });
});

// These listings sit on the same pages. One of them in the line would be the
// wrong product's price, and usually the cheapest.
test.each([
  ["rtx-5080-scan", "Christmas Sale Now On"],
  ["rtx-5070-ti-scan", "ZOTAC NVIDIA GeForce RTX 5070 Twin Edge 12GB"],
  ["ddr5-32gb-scan", "32GB (1x32GB) CORSAIR DDR5 Vengeance Grey, PC5-48000 (6000)"],
  ["ddr5-32gb-scan", "64GB (2x32GB) CORSAIR DDR5 Vengeance Grey, PC5-48000 (6000)"],
  ["ddr5-32gb-scan", "32GB (2x16GB) CORSAIR DDR5 Vengeance Black, PC5-49600 (6200)"],
  ["nvme-2tb-scan", "1TB Samsung 990 EVO Plus, M.2 PCIe 4.0 NVMe SSD"],
])("%s leaves out %s", (id, title) => {
  expect(readCards(page(id), [{ ...buyable, title }])).toEqual([]);
});

test.each([
  ["rtx-5070-ti-scan", "PALIT NVIDIA GeForce RTX 5070 Ti GamingPro-S OC 16GB"],
  ["rx-9070-xt-scan", "PowerColor Radeon RX 9070 XT REAPER 16GB"],
  ["ddr5-32gb-scan", "32GB(2x16GB) CORSAIR DDR5 Vengeance RGB, Grey, PC5-48000 (6000), Non-ECC"],
  ["rtx-5070-ti-scan", "MSI RTX 5070Ti VENTUS 3X"],
  ["rx-9070-xt-scan", "Sapphire RX 9070XT PULSE"],
  ["ddr5-32gb-scan", "32GB (2x16GB) Kingston FURY DDR5 6000MT/s CL30"],
  ["nvme-2tb-scan", "2TB Kingston NV3 M.2 (2280) PCIe 4.0 (x4) NVMe SSD"],
])("%s keeps %s", (id, title) => {
  expect(readCards(page(id), [{ ...buyable, title }])).toHaveLength(1);
});

// History is stored under the id, so two pages sharing one would draw as one line.
test("every watched page has its own id", () => {
  expect(new Set(WATCHED_PAGES.map((p) => p.id)).size).toBe(WATCHED_PAGES.length);
});
