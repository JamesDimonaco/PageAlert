// ---- Scraper API Types ----

/**
 * Prefix of the scraper's error for a page the shop answered 404 or 410 for.
 * The scheduler parks a monitor on it, so both sides read this one copy.
 */
export const PAGE_NOT_FOUND = "Page not found";

export interface ScrapeResponse {
  url: string;
  text: string;
  title: string;
  scrapedAt: string;
  /** Set when the page appears to serve an anti-bot challenge instead of content */
  blocked?: boolean;
  blockReason?: string;
  /** Fetched through the blocked-site fallback rather than directly */
  proxied?: boolean;
  picture?: PagePicture;
}

/** What the page looked like when it was read. */
export interface PagePicture {
  /** Base64. */
  jpeg: string;
  /** Hash of the page's text at the time, to tell when a new picture is due. */
  of: string;
  /** A calendar we drew from a site's booking data, not a screenshot. */
  drawn?: boolean;
}

export interface AiInsights {
  /** Plain English: what the AI thinks the user wants */
  understanding: string;
  /** 0-100 confidence that the AI understood the request and can extract the right data */
  confidence: number;
  /** What a successful match would look like on this page */
  matchSignal: string;
  /** What "no match" / "out of stock" looks like on this page */
  noMatchSignal: string;
  /** Warnings about data limitations (e.g. "RAM not shown on listing page") */
  notices: string[];
}

export interface ExtractionSchema {
  fields: Record<string, string>;
  items: ExtractedItem[];
  matchConditions: MatchConditions;
  insights?: AiInsights;
}

export interface ExtractedItem {
  [key: string]: string | number | boolean | null;
}

export interface MatchConditions {
  titleContains?: string[];
  titleExcludes?: string[];
  priceMax?: number;
  priceMin?: number;
  mustInclude?: string[];
  mustExclude?: string[];
  /** The prompt asks for the item to be in stock or available now. */
  inStockOnly?: boolean;
  /** They want a night, table, seat or slot to book, not goods to buy. Changes the words only: see stockWords. */
  booking?: boolean;
}
