import { HISTORY_WINDOW_DAYS, type TierName } from "@prowl/shared";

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
  popular?: boolean;
  description: string;
  features: PlanFeature[];
}

export const PLANS: Plan[] = [
  {
    name: "Free",
    price: 0,
    period: "forever",
    description: "Get started with basic monitoring",
    features: [
      { text: "3 monitors" },
      { text: "1 hour check interval" },
      { text: "Email, push and Telegram alerts on every monitor" },
      { text: `${HISTORY_WINDOW_DAYS.free} days of check history` },
      { text: "AI-powered extraction" },
      { text: "Change detection" },
    ],
  },
  {
    name: "Sprint",
    price: 4,
    period: "once",
    slug: "sprint",
    description: "30 days, then it just stops",
    features: [
      { text: "10 monitors" },
      { text: "15 minute check interval" },
      { text: "Email, push & Telegram" },
      { text: "25 text alerts a month" },
      { text: `${HISTORY_WINDOW_DAYS.sprint} days of check history` },
      { text: "AI-powered extraction" },
      { text: "No subscription — expires on its own" },
    ],
  },
  {
    name: "Pro",
    price: 9,
    period: "month",
    slug: "pro",
    popular: true,
    description: "For power users who need faster checks",
    features: [
      { text: "25 monitors" },
      { text: "15 minute check interval" },
      { text: "Email, push & Telegram" },
      { text: "60 text alerts a month" },
      { text: `${HISTORY_WINDOW_DAYS.pro} days of check history` },
      { text: "Priority scraping" },
      { text: "AI-powered extraction" },
      { text: "Change detection" },
      { text: "Screenshot diffs", comingSoon: true },
    ],
  },
  {
    name: "Max",
    price: 29,
    period: "month",
    slug: "max",
    description: "Unlimited monitoring with everything",
    features: [
      { text: "Unlimited monitors" },
      { text: "5 minute check interval" },
      { text: "All notification channels" },
      { text: "200 text alerts a month" },
      { text: `${HISTORY_WINDOW_DAYS.max} days of check history` },
      { text: "Priority scraping" },
      { text: "AI-powered extraction" },
      { text: "Change detection" },
      { text: "Webhook notifications", comingSoon: true },
      { text: "API access", comingSoon: true },
      { text: "Screenshot diffs", comingSoon: true },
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
    description: plan.features.filter((f) => !f.comingSoon).map((f) => f.text).join(", "),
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
