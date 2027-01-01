/**
 * A friend's real alert, cleared for use by James. On 31 December 2026 (NZ time)
 * PageAlert checked the Kepler Track every hour. At 5:00 pm no trip had space
 * for two, at 6:07 pm one did, and at 7:08 pm none did. Why it went is not
 * known. Do not add to this, and do not name the friend.
 */
export const HUT = {
  name: "Kepler Track",
  prompt: "Look for 2 consecutive nights in Luxmore hut and Iris Burn hut for 2 people in Jan/ Feb/ March 2027",
  first: Date.UTC(2027, 0, 1),
  nights: 90,
  print: "A friend's real alert, 31 December 2026, NZ time. Hourly checks need a paid plan. Not part of DOC.",
} as const;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The day each trip would start. */
export const NIGHTS = Array.from({ length: HUT.nights }, (_, i) => new Date(HUT.first + i * DAY_MS));

export const OPENED = NIGHTS.findIndex((night) => night.getUTCMonth() === 0 && night.getUTCDate() === 22);

const format = (options: Intl.DateTimeFormatOptions) => (night: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options }).format(night).replace(",", "");
export const monthName = format({ month: "long" });
export const shortMonth = format({ month: "short" });

/** When each part starts, in seconds. The sound reads these. Keep the gaps a multiple of 0.4, its beat. */
const CANCEL = 2.9;
const ASK = 5.3;
const WATCH = 10.1;
const OPEN = 13.3;
const TELL = 15.7;
const GONE = 18.9;
const END = 22.1;
export const CUES = {
  CANCEL,
  ASK,
  WATCH,
  OPEN,
  TELL,
  GONE,
  END,
  length: 26.5,
  typing: { from: ASK + 0.7, length: 2.6 },
  email: TELL + 0.3,
  /** You look and find nothing. Then PageAlert does the looking. */
  checks: [0.6, WATCH + 0.3, WATCH + 1.75],
};
