import type { PriceChange } from "./ui/PriceHistory";

/**
 * A true story, from James's own monitor. Prices are in cents.
 * The days are UTC and the gaps are real. The hours are drawn about 5.5 early:
 * the second drop came at 23:35, and the chart would show it as the 27th.
 */
const change = (day: number, hour: number, price: number): PriceChange => ({ price, drawn: price, at: Date.UTC(2026, 10, day, hour) });

export const REAL_DIP = {
  product: "Victron Orion XS 12/12-50A DC-DC Charger",
  shop: "nzlithium.co.nz",
  dates: "21 to 30 November 2026",
  start: change(21, 6, 59311),
  first: change(26, 6, 54795),
  second: change(26, 18, 50695),
  back: change(30, 6, 59311),
  end: Date.UTC(2026, 10, 30, 23),
} as const;

export const REAL_CHANGES = [REAL_DIP.start, REAL_DIP.first, REAL_DIP.second, REAL_DIP.back];

export const nzd = (cents: number) => `NZ$${(cents / 100).toFixed(2)}`;
export const DEEPEST = nzd(REAL_DIP.start.price - REAL_DIP.second.price);
