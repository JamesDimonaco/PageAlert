import { toMinorUnits } from "./money";
import { findCosts } from "./segment";

/**
 * A shop page PageAlert reads itself, to keep a public price history. Chosen
 * by us and never taken from a user's monitors, which are their own data.
 */
export interface WatchedPage {
  /** History is stored under this, so it never changes. Also the id of the page's /pc-parts template. */
  id: string;
  url: string;
  currency: string;
  /** Narrows the scraper's list, which holds 100 cards at most. */
  keyword: string;
  /** The titles that are this part. Loose, since a card left out is lost and one too many can be hidden later. */
  title: RegExp;
}

/**
 * To add a shop or a country, add its page here. Read its terms and robots.txt
 * first: B&H, Corsair and Best Buy's API rule this out, so they are not listed.
 */
export const WATCHED_PAGES: WatchedPage[] = [
  {
    id: "rtx-5080-scan",
    url: "https://www.scan.co.uk/shop/gaming/gpu-nvidia-gaming/geforce-rtx-5080-graphics-cards",
    currency: "GBP",
    keyword: "5080",
    title: /RTX ?5080/i,
  },
  {
    id: "rtx-5070-ti-scan",
    url: "https://www.scan.co.uk/shop/gaming/gpu-nvidia-gaming/geforce-rtx-5070-ti-graphics-cards",
    currency: "GBP",
    keyword: "5070",
    title: /RTX ?5070 ?Ti/i,
  },
  {
    id: "rx-9070-xt-scan",
    url: "https://www.scan.co.uk/shop/gaming/gpu-amd-gaming/amd-radeon-rx-9070-xt-graphics-cards",
    currency: "GBP",
    keyword: "9070",
    title: /RX ?9070 ?XT/i,
  },
  {
    id: "ddr5-32gb-scan",
    url: "https://www.scan.co.uk/shop/computer-hardware/memory-ram/ddr5-single-dual-channel-6000mhzplus",
    currency: "GBP",
    keyword: "16GB",
    title: /32GB ?\(2 ?x ?16GB\).*(?<!\d)6000(?!\d)/i,
  },
  {
    id: "nvme-2tb-scan",
    url: "https://www.scan.co.uk/shop/computer-hardware/solid-state-drives/ssd-m2-pcie-40-nvme",
    currency: "GBP",
    keyword: "2TB",
    title: /\b2TB\b/i,
  },
];

export interface PriceCard {
  title: string;
  url: string | null;
  /** Minor units. Absent when the shop shows none. */
  price?: number;
  /** Absent when the card's text does not say. */
  buyable?: boolean;
}

/** What a card prints when it can be bought now, and when it cannot. */
const BUYABLE = /add to basket/i;
const NOT_BUYABLE = /pre.?order|notify me|out of stock|sold out|discontinued/i;

/** The watched part's cards, from the entries a quick check returns. */
export function readCards(
  page: WatchedPage,
  candidates: { title: string; url: string | null; price: number | null; snippet: string }[]
): PriceCard[] {
  return candidates
    .filter((c) => page.title.test(c.title))
    .map((c) => {
      // A page with no price on any card gives each card the prices from around it.
      const printed = c.price !== null && findCosts(c.snippet).some((cost) => cost.value === c.price);
      const price = printed ? toMinorUnits(c.price!, page.currency) : null;
      const buyable = NOT_BUYABLE.test(c.snippet) ? false : BUYABLE.test(c.snippet) ? true : undefined;
      return {
        title: c.title,
        url: c.url,
        ...(price !== null ? { price } : {}),
        ...(buyable !== undefined ? { buyable } : {}),
      };
    });
}
