import { loadFont as loadInter } from "@remotion/google-fonts/Inter";
import { loadFont as loadMono } from "@remotion/google-fonts/JetBrainsMono";

const inter = loadInter("normal", { weights: ["400", "500", "600", "700"], subsets: ["latin"] });
const mono = loadMono("normal", { weights: ["400"], subsets: ["latin"] });

export const FONT = inter.fontFamily;
export const MONO = mono.fontFamily;

/** The app's dark tokens, copied from apps/web/app/globals.css. */
export const C = {
  background: "oklch(0.14 0.008 260)",
  foreground: "oklch(0.95 0.005 260)",
  card: "oklch(0.18 0.01 258)",
  muted: "oklch(0.22 0.012 258)",
  mutedForeground: "oklch(0.72 0.01 260)",
  primary: "oklch(0.65 0.2 265)",
  primaryForeground: "oklch(0.16 0.03 265)",
  destructive: "oklch(0.72 0.17 25)",
  success: "oklch(0.765 0.177 163.223)",
  info: "oklch(0.707 0.165 254.624)",
  border: "oklch(0.90 0.01 260 / 14%)",
  input: "oklch(0.90 0.01 260 / 32%)",
  inputFill: "oklch(0.90 0.01 260 / 9%)",
} as const;

/** A colour at the given opacity, as Tailwind's `/10` suffix does it. */
export const alpha = (color: string, percent: number) => `color-mix(in oklab, ${color} ${percent}%, transparent)`;

/**
 * One listing's example prices, in whole pounds, near real UK prices in December 2026.
 * Keep them believable: PC builders will notice.
 */
export const PRICE = { old: 1679, new: 1449, target: 1500 } as const;

/** As a person writes it: £1,500. */
export const pounds = (amount: number) => `£${amount.toLocaleString("en-GB")}`;
/** As the app writes it: £1,500.00. */
export const money = (amount: number) => `${pounds(amount)}.00`;

/** The made-up product and shop every scene shares. `.example` can never be a real site. */
export const DEMO = {
  shop: "pcshop.example",
  url: "https://pcshop.example/rtx-5080",
  name: "RTX 5080",
  product: "RTX 5080 16GB Graphics Card",
  prompt: `RTX 5080 under ${pounds(PRICE.target)}, in stock`,
} as const;
