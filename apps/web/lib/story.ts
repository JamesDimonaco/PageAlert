import { applyMatchConditions, type ExtractedItem, type MatchConditions } from "@prowl/shared";
import { timeAgo } from "./time";

/**
 * The homepage demo: a made-up shop, and what the app shows for it at each
 * point of the scroll. Matches and reasons come from the app's own code.
 */

export const STORY_CHECK_HOURS = 6;
const CHECK_MINUTES = STORY_CHECK_HOURS * 60;
/** The scroll covers one day, 09:00 to 09:00: the first scan and four more checks. */
export const STORY_MINUTES = 24 * 60;
export const STORY_CHECKS = STORY_MINUTES / CHECK_MINUTES + 1;

const TARGET_PRICE = 1500;

export function pounds(amount: number): string {
  return `£${amount.toLocaleString("en-GB")}`;
}

export const STORY_PROMPT = `RTX 5080 under ${pounds(TARGET_PRICE)}, in stock`;
/** What the first scan turns STORY_PROMPT into. */
export const STORY_CONDITIONS: MatchConditions = { priceMax: TARGET_PRICE, inStockOnly: true, mustInclude: ["5080"] };
export const STORY_MONITOR_NAME = "RTX 5080";
export const STORY_SHOP = "Pixel Parts";
export const STORY_HOST = "pixelparts.example";
export const STORY_URL = `https://${STORY_HOST}/graphics-cards`;

export interface StoryItem {
  title: string;
  /** The price at each check. The last one holds from there on. */
  prices: number[];
  inStock: boolean;
  fans: 1 | 2 | 3;
  colour: string;
}

// Priced like UK shops in December 2026, when a 5080 sold for about £1,680.
export const STORY_ITEMS: StoryItem[] = [
  { title: "RTX 5080 Triple Fan", prices: [1679, 1679, 1729, 1729, 1449], inStock: true, fans: 3, colour: "#27272a" },
  { title: "RTX 5070 Ti Twin Fan", prices: [1249], inStock: true, fans: 2, colour: "#3f3f46" },
  { title: "RTX 5090 Triple Fan", prices: [6499], inStock: true, fans: 3, colour: "#57534e" },
  { title: "RTX 5080 Twin Fan", prices: [1599], inStock: true, fans: 2, colour: "#1e3a5f" },
  { title: "RTX 5080 Compact", prices: [1459], inStock: false, fans: 1, colour: "#3f3f46" },
  { title: "RTX 5080 White", prices: [1799], inStock: true, fans: 3, colour: "#d4d4d8" },
];

export const STORY_STEPS = [
  {
    title: "Say what you want",
    body: "Paste a link to the page. Then describe what you want in plain English.",
  },
  {
    title: "It reads the page for you",
    body: "PageAlert checks each listing against what you asked for. It rules out the wrong card, anything over your price and anything out of stock.",
  },
  {
    title: "It keeps checking",
    body: `Prices go up as well as down. PageAlert checks the page every ${STORY_CHECK_HOURS} hours on the free plan. On Max it can check every 5 minutes.`,
  },
  {
    title: "It tells you when there is a match",
    body: "You get an email, a push notification or a Telegram message. On a paid plan you can also get a text. The email links to the shop.",
  },
];

/** The shop's page as PageAlert reads it on this check. The first scan is check 1. */
export function pageAt(check: number): ExtractedItem[] {
  return STORY_ITEMS.map(({ title, prices, inStock }) => ({
    title,
    price: prices[Math.min(check, prices.length) - 1],
    currency: "GBP",
    inStock,
  }));
}

/** The order the app lists items in. */
export function matchesFirst(items: ExtractedItem[], conditions: MatchConditions): ExtractedItem[] {
  const matches = applyMatchConditions(items, conditions);
  return [...matches, ...items.filter((item) => !matches.includes(item))];
}

export interface StoryFrame {
  /** The link is in the form. */
  linked: boolean;
  /** Characters of the prompt typed so far. */
  typed: number;
  /** The form is sent and the monitor's own page is showing. */
  opened: boolean;
  /** Items listed so far. */
  read: number;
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
  const read = Math.floor(ramp(progress, 1, 1.65) * STORY_ITEMS.length);
  const minute = Math.round((ramp(progress, 2.1, 2.8) * STORY_MINUTES) / 10) * 10;
  return {
    linked: progress >= -0.4,
    typed: Math.round(ramp(progress, -0.3, 0.5) * STORY_PROMPT.length),
    opened: progress >= 0.9,
    read,
    minute,
    checks: read === STORY_ITEMS.length ? Math.floor(minute / CHECK_MINUTES) + 1 : 0,
    alerted: progress >= 3.1,
  };
}

export function storyClock(minute: number): string {
  const total = 9 * 60 + minute;
  const day = total < STORY_MINUTES ? "Mon" : "Tue";
  const hours = String(Math.floor(total / 60) % 24).padStart(2, "0");
  return `${day} ${hours}:${String(total % 60).padStart(2, "0")}`;
}

/** How long ago the last check was, in the app's words. */
export function checkedAgo(minute: number): string {
  const now = Date.UTC(2026, 0, 5, 9, minute);
  return timeAgo(now - (minute % CHECK_MINUTES) * 60_000, now).toLowerCase();
}

export interface Example {
  id: string;
  label: string;
  page: string;
  prompt: string;
  /** What a first scan turns the prompt into. */
  conditions: MatchConditions;
  items: ExtractedItem[];
}

function forSale(title: string, price: number, inStock = true): ExtractedItem {
  return { title, price, currency: "GBP", inStock };
}

// PC part prices are as of December 2026.
export const EXAMPLES: Example[] = [
  {
    id: "ram",
    label: "RAM",
    page: "A PC parts shop",
    prompt: "32GB DDR5-6000 kit under £450",
    conditions: { priceMax: 450, mustInclude: ["32GB", "DDR5-6000"] },
    items: [
      forSale("16GB DDR5-6000 kit", 219),
      forSale("32GB DDR5-6000 CL36 kit", 419),
      forSale("32GB DDR5-5200 kit", 389),
      forSale("32GB DDR5-6000 CL30 kit", 439),
      forSale("64GB DDR5-6000 kit", 849),
    ],
  },
  {
    id: "gpu",
    label: "GPU",
    page: "A graphics card page",
    prompt: "RTX 5090 back in stock",
    conditions: { inStockOnly: true, mustInclude: ["5090"] },
    items: [
      forSale("RTX 5090 Triple Fan", 6499, false),
      forSale("RTX 5090 White", 6749, false),
      forSale("RTX 5090 Liquid Cooled", 6999),
      forSale("RTX 5080 Triple Fan", 1679),
      forSale("RTX 5090 Compact", 6599, false),
    ],
  },
  {
    id: "pokemon",
    label: "Pokémon",
    page: "A trading card shop",
    prompt: "Pokémon booster box under £150, in stock",
    conditions: { priceMax: 150, inStockOnly: true, mustInclude: ["booster box"] },
    items: [
      forSale("Booster bundle, 6 packs", 27),
      forSale("Booster box, 36 packs", 139),
      forSale("Japanese booster box", 84, false),
      forSale("Booster box, first print", 310),
      forSale("Card sleeves, pack of 65", 9),
    ],
  },
  {
    id: "house",
    label: "House",
    page: "A property site",
    prompt: "3 bed house under £400k",
    conditions: { priceMax: 400_000, mustInclude: ["3 bed", "house"] },
    items: [
      forSale("3 bed terraced house, Mill Lane", 385_000),
      forSale("2 bed terraced house, Park Street", 310_000),
      forSale("3 bed detached house, The Green", 465_000),
      forSale("3 bed flat, Dock Road", 340_000),
      forSale("3 bed semi-detached house, Station Road", 395_000),
    ],
  },
  {
    id: "job",
    label: "Job",
    page: "A job board",
    prompt: "Remote React jobs",
    conditions: { mustInclude: ["React", "remote"] },
    items: [
      { title: "Front-end developer, Vue, remote" },
      { title: "Senior React developer, remote" },
      { title: "React developer, Leeds office" },
      { title: "React and Node engineer, remote" },
      { title: "React lead, 3 days in London" },
    ],
  },
];
