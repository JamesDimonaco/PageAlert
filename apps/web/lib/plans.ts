import { DAILY_SEARCH_LIMITS, HISTORY_WINDOW_DAYS, type TierName } from "@prowl/shared";

export interface PlanFeature {
  text: string;
  comingSoon?: boolean;
}

export interface Plan {
  name: string;
  price: number;
  /** "once" is the 30-day pass — a single payment, nothing to cancel */
  period: "forever" | "month" | "once";
  /** Polar checkout slug; absent on the free plan */
  slug?: "sprint" | "pro" | "max";
  /** Shown above the name. The card with one is the card that stands out. */
  badge?: string;
  description: string;
  features: PlanFeature[];
}

/** What every plan has. The cards list only what differs. */
export const EVERY_PLAN = [
  "Email, push and Telegram alerts",
  "Say what you want in plain English",
  "Price and stock alerts for each item",
  "Find a product across shops",
  "A picture of the page as we last saw it",
  "A timeline of what was found and what went",
  "Claude, ChatGPT and other AI apps",
  "Booking calendars, such as DOC huts in New Zealand",
];

const history = (tier: TierName) => ({ text: `${HISTORY_WINDOW_DAYS[tier]} days of history` });
const searches = (tier: TierName) => ({ text: `${DAILY_SEARCH_LIMITS[tier]} product searches a day` });
/** Free monitors pause when their owner has been away for a while: see dormancy.ts in shared. */
const NEVER_PAUSED = { text: "Never paused because you're away" };
const KEY_MOMENT_PICTURES = { text: "Pictures of each change", comingSoon: true };

export const PLANS: Plan[] = [
  {
    name: "Free",
    price: 0,
    period: "forever",
    description: "For a few things you can wait for",
    features: [{ text: "3 monitors" }, { text: "6 hour check interval" }, history("free"), searches("free")],
  },
  {
    name: "Sprint",
    price: 4,
    period: "once",
    slug: "sprint",
    badge: "One trip or one build",
    description: "30 days, then it just stops",
    features: [
      { text: "10 monitors" },
      { text: "15 minute check interval" },
      { text: "25 text alerts a month" },
      history("sprint"),
      searches("sprint"),
      { text: "No subscription, ends by itself" },
    ],
  },
  {
    name: "Pro",
    price: 9,
    period: "month",
    slug: "pro",
    description: "For things you always keep an eye on",
    features: [
      { text: "25 monitors" },
      { text: "15 minute check interval" },
      { text: "60 text alerts a month" },
      history("pro"),
      searches("pro"),
      NEVER_PAUSED,
      KEY_MOMENT_PICTURES,
    ],
  },
  {
    name: "Max",
    price: 29,
    period: "month",
    slug: "max",
    description: "The fastest checks, and no limit on monitors",
    features: [
      { text: "Unlimited monitors" },
      { text: "5 minute check interval" },
      { text: "200 text alerts a month" },
      history("max"),
      searches("max"),
      NEVER_PAUSED,
      KEY_MOMENT_PICTURES,
      { text: "Webhook notifications", comingSoon: true },
      { text: "Slack integration", comingSoon: true },
    ],
  },
];

/** Build Schema.org Offer objects from plans */
export function buildOffersJsonLd() {
  return PLANS.map((plan) => ({
    "@type": "Offer" as const,
    name: plan.name,
    price: String(plan.price),
    priceCurrency: "USD",
    description: [...plan.features.filter((f) => !f.comingSoon).map((f) => f.text), ...EVERY_PLAN].join(", "),
    priceSpecification: {
      "@type": "UnitPriceSpecification" as const,
      price: String(plan.price),
      priceCurrency: "USD",
      unitCode: "MON",
      ...(plan.period === "month" && { billingDuration: "P1M" }),
      ...(plan.period === "once" && { billingDuration: "P30D" }),
    },
  }));
}

/**
 * The name shown for a user's plan. A live grant says "trial" unless it is a
 * bought pass. A grant from before grantSource has none and is an admin trial.
 */
export function planLabel(
  tier: TierName,
  grant?: { grantUntil: number | null; grantSource: "admin" | "pass" | null }
): string {
  const name = PLANS.find((p) => (p.slug ?? "free") === tier)?.name ?? tier;
  return grant?.grantUntil && grant.grantSource !== "pass" && tier !== "free" ? `${name} trial` : name;
}
