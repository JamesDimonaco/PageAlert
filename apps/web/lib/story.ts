/**
 * The homepage demo: its made-up shop, and what the page shows at each point of
 * the scroll. No React here, so the tests can hold it to the real matcher.
 */

export const STORY_CHECK_HOURS = 6;
const CHECK_MINUTES = STORY_CHECK_HOURS * 60;
/** The scroll covers one day, 09:00 to 09:00: the first scan and four more checks. */
export const STORY_MINUTES = 24 * 60;
export const STORY_CHECKS = STORY_MINUTES / CHECK_MINUTES + 1;

const TARGET_CARD = "RTX 5080";
const TARGET_PRICE = 900;

// COPY: the demo prompt, monitor name and shop
export const STORY_PROMPT = "RTX 5080 under £900, in stock";
export const STORY_MONITOR_NAME = "RTX 5080";
export const STORY_SHOP = "Pixel Parts";
export const STORY_HOST = "pixelparts.example";

export interface StoryItem {
  title: string;
  price: number;
  inStock: boolean;
  /** Later prices, each from the minute the shop changes it. */
  priceChanges?: { minute: number; price: number }[];
  fans: 1 | 2 | 3;
  colour: string;
}

// COPY: demo listings
export const STORY_ITEMS: StoryItem[] = [
  {
    title: "RTX 5080 Triple Fan",
    price: 949,
    inStock: true,
    priceChanges: [
      { minute: 600, price: 979 },
      { minute: 1300, price: 879 },
    ],
    fans: 3,
    colour: "#27272a",
  },
  { title: "RTX 5070 Ti Twin Fan", price: 729, inStock: true, fans: 2, colour: "#3f3f46" },
  { title: "RTX 5090 Triple Fan", price: 1899, inStock: true, fans: 3, colour: "#57534e" },
  { title: "RTX 5080 Twin Fan", price: 889, inStock: true, fans: 2, colour: "#1e3a5f" },
  { title: "RTX 5080 Compact", price: 865, inStock: false, fans: 1, colour: "#3f3f46" },
  { title: "RTX 5080 White", price: 1049, inStock: true, fans: 3, colour: "#d4d4d8" },
];

// COPY: scroll captions, one per stage
export const STORY_STEPS = [
  {
    title: "Say what you want",
    body: "Paste a link and describe it in your own words. PageAlert works out the rest.",
  },
  {
    title: "It reads the whole page",
    body: "Every listing gets checked against what you asked for. Wrong card, too dear or sold out? Ruled out.",
  },
  {
    title: "It keeps checking for you",
    body: "Prices jump around. Set yours and stop refreshing: it checks every 6 hours on the free plan, and as often as every 5 minutes on Max.",
  },
  {
    title: "You hear when it matches",
    body: "By email, push or Telegram, and by text message on paid plans. The email links straight to the shop.",
  },
];

/** What the shop charges at this minute of the demo. */
export function itemPrice(item: StoryItem, minute: number): number {
  return item.priceChanges?.findLast((change) => change.minute <= minute)?.price ?? item.price;
}

/** Why a listing is not a match, or null when it is one. */
export function ruledOut(item: StoryItem, price: number): string | null {
  // COPY: reasons on ruled-out listings
  if (!item.title.includes(TARGET_CARD)) return "Not a 5080";
  if (price > TARGET_PRICE) return "Over £900";
  if (!item.inStock) return "Out of stock";
  return null;
}

export interface StoryFrame {
  /** Characters of the prompt typed so far. */
  typed: number;
  /** Listings judged so far. */
  read: number;
  /** The listing being read right now. */
  reading: number | null;
  /** Minutes since the first scan. */
  minute: number;
  /** Checks finished, counting the first scan. */
  checks: number;
  alerted: boolean;
}

function ramp(value: number, from: number, to: number): number {
  return Math.min(1, Math.max(0, (value - from) / (to - from)));
}

/**
 * The demo at one point of the scroll. Progress counts steps: 1.5 is halfway
 * through the second. Below 0 the first step is still coming up the screen.
 */
export function storyFrame(progress: number): StoryFrame {
  const scan = ramp(progress, 0.9, 1.6);
  const read = Math.floor(scan * STORY_ITEMS.length);
  const scanned = read === STORY_ITEMS.length;
  const minute = Math.round((ramp(progress, 2.1, 2.8) * STORY_MINUTES) / 10) * 10;
  return {
    typed: Math.round(ramp(progress, -0.3, 0.5) * STORY_PROMPT.length),
    read,
    reading: scan > 0 && !scanned ? read : null,
    minute,
    checks: scanned ? Math.floor(minute / CHECK_MINUTES) + 1 : 0,
    alerted: progress >= 3.1,
  };
}

/** The price as of the last check. The shop can change it in between. */
export function checkedPrice(item: StoryItem, checks: number): number {
  return itemPrice(item, (checks - 1) * CHECK_MINUTES);
}

export function storyClock(minute: number): string {
  const total = 9 * 60 + minute;
  const day = total < STORY_MINUTES ? "Mon" : "Tue";
  const hours = String(Math.floor(total / 60) % 24).padStart(2, "0");
  return `${day} ${hours}:${String(total % 60).padStart(2, "0")}`;
}

/** One line saying what PageAlert is doing. */
export function storyStatus({ typed, read, reading, checks }: StoryFrame): string {
  // COPY: status line under the demo prompt
  if (typed < STORY_PROMPT.length) return `Checks every ${STORY_CHECK_HOURS} hours`;
  if (reading !== null) return `Reading listing ${read + 1} of ${STORY_ITEMS.length}`;
  switch (checks) {
    case 0:
      return "Ready to read the page";
    case 1:
      return "1 match, 5 ruled out";
    case 3:
      return "Up to £979, so no alert";
    case STORY_CHECKS:
      return "New match at £879";
    default:
      return "Nothing new";
  }
}

export interface Example {
  id: string;
  label: string;
  page: string;
  prompt: string;
  results: { title: string; value: string; ruledOut: string | null }[];
}

// COPY: the examples a visitor can pick
export const EXAMPLES: Example[] = [
  {
    id: "ram",
    label: "RAM",
    page: "A PC parts shop",
    prompt: "32GB DDR5-6000 kit under £300",
    results: [
      { title: "16GB DDR5-6000 kit", value: "£159", ruledOut: "Only 16GB" },
      { title: "32GB DDR5-6000 CL36 kit", value: "£274", ruledOut: null },
      { title: "32GB DDR5-5200 kit", value: "£249", ruledOut: "Too slow" },
      { title: "32GB DDR5-6000 CL30 kit", value: "£289", ruledOut: null },
      { title: "64GB DDR5-6000 kit", value: "£589", ruledOut: "Over £300" },
    ],
  },
  {
    id: "gpu",
    label: "GPU",
    page: "A graphics card page",
    prompt: "RTX 5090 back in stock",
    results: [
      { title: "RTX 5090 Triple Fan", value: "£1,899", ruledOut: "Out of stock" },
      { title: "RTX 5090 White", value: "£1,999", ruledOut: "Out of stock" },
      { title: "RTX 5090 Liquid Cooled", value: "£2,149", ruledOut: null },
      { title: "RTX 5080 Triple Fan", value: "£949", ruledOut: "Not a 5090" },
      { title: "RTX 5090 Compact", value: "£1,929", ruledOut: "Out of stock" },
    ],
  },
  {
    id: "pokemon",
    label: "Pokémon",
    page: "A trading card shop",
    prompt: "Pokémon booster box under £150, in stock",
    results: [
      { title: "Booster bundle, 6 packs", value: "£27", ruledOut: "Not a box" },
      { title: "Booster box, 36 packs", value: "£139", ruledOut: null },
      { title: "Japanese booster box", value: "£84", ruledOut: "Out of stock" },
      { title: "Booster box, first print", value: "£310", ruledOut: "Over £150" },
      { title: "Card sleeves, pack of 65", value: "£9", ruledOut: "Not a box" },
    ],
  },
  {
    id: "house",
    label: "House",
    page: "A property site",
    prompt: "3 bed house under £400k",
    results: [
      { title: "3 bed terrace, Mill Lane", value: "£385,000", ruledOut: null },
      { title: "2 bed terrace, Park Street", value: "£310,000", ruledOut: "2 beds" },
      { title: "3 bed detached, The Green", value: "£465,000", ruledOut: "Over £400k" },
      { title: "3 bed flat, Dock Road", value: "£340,000", ruledOut: "Not a house" },
      { title: "3 bed semi, Station Road", value: "£395,000", ruledOut: null },
    ],
  },
  {
    id: "job",
    label: "Job",
    page: "A job board",
    prompt: "Remote React jobs",
    results: [
      { title: "Front-end developer, Vue", value: "£60k", ruledOut: "Not React" },
      { title: "Senior React developer, remote", value: "£75k", ruledOut: null },
      { title: "React developer, Leeds office", value: "£58k", ruledOut: "Not remote" },
      { title: "React and Node engineer, remote", value: "£70k", ruledOut: null },
      { title: "React lead, 3 days in London", value: "£85k", ruledOut: "Not remote" },
    ],
  },
];
