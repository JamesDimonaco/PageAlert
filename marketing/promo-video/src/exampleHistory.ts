import { PRICE } from "./theme";

export const DAY = 24 * 60 * 60 * 1000;
/** Three weeks before the date on the phone. */
export const START = Date.UTC(2026, 11, 24);
export const DAYS = 21;

/** The example card's price, as the shop changes it. */
export const MOVES = [
  { day: 0, price: PRICE.old },
  { day: 3, price: 1699 },
  { day: 6.5, price: 1659 },
  { day: 9.5, price: 1629 },
  { day: 12.5, price: 1659 },
  { day: 15.5, price: 1699 },
  { day: 18.5, price: PRICE.old },
  { day: DAYS, price: PRICE.new },
];

/** The same moves as the app's chart takes them. */
export const EXAMPLE_CHANGES = MOVES.map(({ day, price }) => ({ price, drawn: price, at: START + day * DAY }));
