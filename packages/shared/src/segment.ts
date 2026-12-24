import type { MatchConditions } from "./types";
import { canonicalUrl } from "./url-identity";

/** A slice of page text that looks like one listing entry. */
export interface PageSegment {
  /** The entry's own link. Also its identity, so a match can be diffed against last check. */
  url: string | null;
  /** The link's own text — the entry's title on almost every listing layout. */
  title: string;
  text: string;
}

export interface SegmentMatch extends PageSegment {
  /** Prices attributed to this entry that fall in the user's range. */
  pricesInRange: number[];
}

const LINK_RE = /\[([^\]\n]*)\]\((https?:\/\/[^)\s]+)\)/g;

/**
 * Currency amounts in page text.
 *
 * The pattern this replaces matched `$` only, so on a GBP or EUR page it found
 * nothing — and "no prices found" was read as "the price condition holds",
 * which let every price filter through on most of the non-US web.
 */
const PRICE_RE =
  /[$£€]\s?(\d[\d,]*(?:\.\d{1,2})?)|(\d[\d,]*(?:\.\d{1,2})?)\s?(?:USD|GBP|EUR|AUD|CAD)\b/gi;

/** Stops an index page of thousands of links doing per-segment work forever. */
const MAX_SEGMENTS = 500;

interface LinkMark {
  at: number;
  /** First character after the `[title](url)` markup. */
  end: number;
  title: string;
  url: string;
}

function linkMarks(text: string): LinkMark[] {
  const marks: LinkMark[] = [];
  for (const m of text.matchAll(LINK_RE)) {
    const at = m.index ?? 0;
    marks.push({ at, end: at + m[0].length, title: (m[1] ?? "").trim(), url: m[2]! });
    if (marks.length >= MAX_SEGMENTS) break;
  }
  return marks;
}

interface ListingLink {
  key: string;
  /** False for its reviews page, which is neither its address nor its name. */
  own: boolean;
}

/**
 * Which listing each link belongs to, by canonicalUrl. A listing's reviews page
 * counts as the listing, because a card's price often follows its review count.
 */
function listingLinks(marks: LinkMark[]): ListingLink[] {
  const keys = marks.map((mark) => canonicalUrl(mark.url));
  const onPage = new Set(keys);
  return keys.map((key) => {
    const listing = key.replace(/(?:\/reviews)+$/, "");
    return listing !== key && onPage.has(listing) ? { key: listing, own: false } : { key, own: true };
  });
}

/**
 * Where the card starting at `start` ends: the first link to anything else.
 * canonicalUrl drops the hash, so two different hashes are two listings.
 */
function cardEnd(marks: LinkMark[], links: ListingLink[], start: number): number {
  let hash = "";
  let end = start;
  while (end < marks.length && links[end]!.key === links[start]!.key) {
    const next = marks[end]!.url.split("#")[1] ?? "";
    if (hash && next && next !== hash) break;
    hash ||= next;
    end++;
  }
  return Math.max(end, start + 1);
}

interface PriceHit {
  value: number;
  at: number;
  /** "$" when the text says no more than that, else a currency code. */
  currency: string;
  /** A monthly payment, or a rent. */
  recurring: boolean;
  /** What it used to cost. */
  old: boolean;
  /** A deposit, a fee, or what a free extra is worth. */
  fee: boolean;
  /** "Save £230". */
  saving: boolean;
  /** Follows "Savings", which can also be a badge above the price. */
  underSavings: boolean;
}

const SYMBOL_CODES: Record<string, string> = { "£": "GBP", "€": "EUR" };

/** "From £42.21 per month", "£36/mo", "£1,250 pcm", "£99 a year". */
const RECURRING_AFTER = /^\s*(?:(?:per|a|\/|p\/)\s*(?:calendar\s+)?(?:month|mth|mo|week|wk|year|yr|annum)|\/\s*[mwy]|pcm|pm|pw|pa)\b/i;
/** "Was: £1,859.99", "RRP £1,679". Lost line breaks give "24 DecWas:", so no word boundary. */
const OLD_BEFORE = /(?:was|rrp)\s*(?:of|from)?\s*:?\s*$/i;
/** "Deposit: £1,442", "Deposit (5 weeks' rent) £1,442", "2 Free Items Included ($89.00)", but not "Coffee £9.99". */
const FEE_BEFORE = /(?:deposit|upfront|\bfee|included \(|initial (?:payment|rental))\s*(?:\([^)]*\))?\s*(?:of|from)?\s*:?\s*$/i;
/** "£288 holding fee", but not the £1,449 in "£1,449 Deposit £100". */
const FEE_AFTER = /^\s*(?:(?:holding|booking|admin|security|refundable|tenancy|damage)\s+)?(?:deposit|upfront|fee)\b(?!\s*(?:\([^)]*\))?\s*(?:of|from)?\s*:?\s*[$£€])/i;
/** "Save £230", but not the price in "Subscribe & Save £9.49". */
const SAVE_BEFORE = /(?<!subscribe\s*(?:&|and)\s*)save\s*:?\s*$/i;
const SAVINGS_BEFORE = /savings?\s*:?\s*$/i;
/** Enough text either side of a price for the patterns above. */
const ASIDE_WINDOW = 48;

function findPriceHits(text: string): PriceHit[] {
  const hits: PriceHit[] = [];
  for (const m of text.matchAll(PRICE_RE)) {
    const raw = m[1] ?? m[2];
    if (!raw) continue;
    const value = parseFloat(raw.replace(/,/g, ""));
    if (!Number.isFinite(value)) continue;
    const at = m.index ?? 0;
    const end = at + m[0].length;
    const before = text.slice(Math.max(0, at - ASIDE_WINDOW), at);
    const after = text.slice(end, end + ASIDE_WINDOW);
    const unit = m[1] ? m[0][0]! : m[0].slice(-3).toUpperCase();
    hits.push({
      value,
      at,
      currency: SYMBOL_CODES[unit] ?? unit,
      recurring: RECURRING_AFTER.test(after),
      old: OLD_BEFORE.test(before),
      fee: FEE_AFTER.test(after) || FEE_BEFORE.test(before),
      saving: SAVE_BEFORE.test(before),
      underSavings: SAVINGS_BEFORE.test(before),
    });
  }
  return hits;
}

export function findPrices(text: string): number[] {
  return findPriceHits(text).map((hit) => hit.value);
}

/** The currency a price is printed in, as PriceHit has it. */
export function printedCurrency(text: string, price: number | null): string | undefined {
  return findPriceHits(text).find((hit) => hit.value === price)?.currency;
}

/** Whether a printed currency can be the one a price is known in. */
export function currencyFits(printed: string | undefined, known: string | undefined): boolean {
  const code = known?.toUpperCase();
  if (!printed || code?.length !== 3) return true;
  return printed === "$" ? code !== "GBP" && code !== "EUR" : printed === code;
}

/** Text as the page shows it: link titles without their addresses. */
export function stripLinkTargets(text: string): string {
  return text.replace(/\]\((https?:\/\/[^)\s]+)\)/g, "]");
}

/**
 * An entry's text with its link target removed.
 *
 * Used for excludes only. A URL carries words the user never sees — "black"
 * appears in `/black-friday/` on every item in a sale — and an exclude that
 * fires on one of those silently drops a listing the user wanted, which
 * nothing downstream can recover. Includes still read the URL, because a slug
 * is often the only place the full title survives: listing markup truncates
 * link text to "A Light in the ...". An include that fires on an unrelated
 * slug only promotes the entry to being judged, and the judge drops it.
 */
export function withoutLinkTargets(text: string): string {
  return stripLinkTargets(text).toLowerCase();
}

/**
 * Split page text into candidate entries, one per link.
 *
 * Text before the first link is page chrome and is dropped. A page with no
 * links yields a single block covering everything, which is right for a
 * one-item page and no worse than a whole-page scan anywhere else.
 */
export function segmentPage(text: string): PageSegment[] {
  const marks = linkMarks(text);
  if (marks.length === 0) return [{ url: null, title: "", text }];

  return marks.map((mark, i) => ({
    url: mark.url,
    title: mark.title,
    text: text.slice(mark.at, i + 1 < marks.length ? marks[i + 1]!.at : text.length),
  }));
}

/**
 * Which entry each price on the page belongs to.
 *
 * A price sitting between two links could belong to either — the card above
 * it or the card below. Splitting on links alone always guessed "above",
 * which handed every entry its neighbour's price on the layouts that put the
 * price first. The page picks one answer for all of its entries: whichever
 * side most of its prices sit nearer to is the side they describe.
 *
 * Deciding per page rather than per price is the point. Letting each price
 * pick its own nearest link would put a cheap accessory's price back inside
 * an expensive listing's block, which is the pairing this module exists to
 * stop.
 */
function pricesByEntry(text: string, marks: LinkMark[]): PriceHit[][] {
  const owned: PriceHit[][] = marks.map(() => []);
  const hits = findPriceHits(text);
  if (hits.length === 0 || marks.length === 0) return owned.map(() => []);

  const entryBefore = (at: number): number => {
    let lo = 0;
    let hi = marks.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (marks[mid]!.at <= at) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return found;
  };

  let nearerToNext = 0;
  const placed = hits.map((hit) => {
    const before = entryBefore(hit.at);
    const after = before + 1 < marks.length ? before + 1 : -1;
    // Measured from where the link markup ends, not where it starts. A long
    // URL would otherwise push every price away from the title above it and
    // flip the whole page to the wrong reading.
    const gapBefore = before >= 0 ? hit.at - marks[before]!.end : Infinity;
    const gapAfter = after >= 0 ? marks[after]!.at - hit.at : Infinity;
    if (gapAfter < gapBefore) nearerToNext++;
    return { hit, before, after };
  });

  // Titles above prices is what most listing markup does, so flipping needs a
  // clear majority rather than a coin toss on an evenly spaced page.
  const priceLeadsTitle = nearerToNext > hits.length * 0.6;
  for (const { hit, before, after } of placed) {
    const owner = priceLeadsTitle ? after : before;
    if (owner >= 0) owned[owner]!.push(hit);
  }
  // Taken over all of a listing's links: "Finance" can be a link of its own.
  const links = listingLinks(marks);
  const byListing = new Map<string, PriceHit[]>();
  owned.forEach((prices, i) => {
    const { key } = links[i]!;
    byListing.set(key, [...(byListing.get(key) ?? []), ...prices]);
  });
  const costs = new Map([...byListing].map(([key, all]) => [key, costsOf(all)]));
  return owned.map((prices, i) => {
    const cost = costs.get(links[i]!.key)!;
    return cost.size > 0 ? prices.filter((hit) => cost.has(hit)) : prices;
  });
}

/** The prices of one listing, in page order, that say what it costs. Empty when none clearly does. */
function costsOf(all: PriceHit[]): Set<PriceHit> {
  const cents = (value: number) => Math.round(value * 100);
  const highest = all.reduce((max, hit) => Math.max(max, hit.value), 0);
  const printed = new Set(all.filter((hit) => !hit.saving && !hit.underSavings).map((hit) => cents(hit.value)));
  // "Black Friday Savings £1,449 £1,679" is a badge above the price. A real
  // saving is small, or is what the highest price less another comes to.
  const isSaving = (hit: PriceHit) => {
    if (!hit.underSavings) return hit.saving;
    return hit.value < highest / 2 || printed.has(cents(highest) - cents(hit.value));
  };

  const charges = all.filter((hit) => !hit.fee && !isSaving(hit));
  const highestOneOff = charges.reduce((max, hit) => (hit.recurring ? max : Math.max(max, hit.value)), 0);
  const firstOneOff = charges.find((hit) => !hit.recurring);
  // A payment is less than the price it pays off, and a subscription is
  // offered after a price of much the same size. A rent is the price itself.
  const isExtra = (hit: PriceHit) =>
    hit.recurring &&
    (highestOneOff > hit.value || (firstOneOff !== undefined && firstOneOff.at < hit.at && firstOneOff.value > hit.value / 2));
  return new Set(charges.filter((hit) => !hit.old && !isExtra(hit)));
}

export interface EntryPrices {
  url: string;
  prices: number[];
  /** As PriceHit has it. Absent when the prices are in more than one. */
  currency?: string;
}

/**
 * Every priced listing on the page with its distinct prices, whatever the
 * user's range. matchPageSegments only returns those in range, which cannot
 * say that a listing went from £1,679 to £1,729.
 */
export function entryPrices(text: string): EntryPrices[] {
  const marks = linkMarks(text);
  const links = listingLinks(marks);
  const byListing = new Map<string, { url: string; hits: PriceHit[] }>();
  pricesByEntry(text, marks).forEach((hits, i) => {
    if (hits.length === 0) return;
    const { key } = links[i]!;
    const listing = byListing.get(key) ?? { url: marks[links.findIndex((link) => link.own && link.key === key)]!.url, hits: [] };
    byListing.set(key, { ...listing, hits: [...listing.hits, ...hits] });
  });
  return [...byListing.values()].map(({ url, hits }) => {
    const currencies = new Set(hits.map((hit) => hit.currency));
    return { url, prices: [...new Set(hits.map((hit) => hit.value))], ...(currencies.size === 1 ? { currency: hits[0]!.currency } : {}) };
  });
}

/** Each listing's fullest link text. A card's price often follows its review link, whose text is "(28)". */
function listingTitles(marks: LinkMark[], links: ListingLink[]): Map<string, string> {
  const titles = new Map<string, string>();
  marks.forEach(({ title }, i) => {
    const { key, own } = links[i]!;
    if (own && title.length > (titles.get(key)?.length ?? 0)) titles.set(key, title);
  });
  return titles;
}

/** A buy button links to the basket, not the listing, and the stock can be printed after it. */
const BUY_LINK = /^(?:add to (?:cart|basket|bag|trolley)|buy now)$/i;

function inRange(price: number, c: MatchConditions): boolean {
  if (c.priceMin != null && price < c.priceMin) return false;
  if (c.priceMax != null && price > c.priceMax) return false;
  return true;
}

/**
 * Entries where every match condition holds *within that one entry*.
 *
 * The whole-page scan this replaces asked only whether the keywords and a
 * price in range appeared somewhere on the page, so a £200 case and a £3000
 * laptop listed together satisfied "laptop under £500" between them. Nothing
 * tied the two facts to the same product.
 *
 * Neighbouring links to one listing are one card: the name follows the first
 * and the price often follows a later one. Links to it further away are not
 * joined, or a "Quick view" to the page itself would hold every price on it.
 */
export function matchPageSegments(
  text: string,
  conditions: MatchConditions
): SegmentMatch[] {
  const marks = linkMarks(text);
  const segments = segmentPage(text);
  const mustInclude = conditions.mustInclude ?? [];
  const mustExclude = conditions.mustExclude ?? [];
  const hasPriceFilter = conditions.priceMin != null || conditions.priceMax != null;

  const perEntry = pricesByEntry(text, marks).map((hits) => hits.map((hit) => hit.value));

  // Some sites render prices somewhere no entry reaches at all. Falling back
  // to the page keeps those monitors alive rather than silencing them, and
  // keywords stay per entry either way, so the pairing this module exists to
  // stop cannot return through the keyword side.
  const anyEntryPriced = perEntry.some((prices) => prices.length > 0);
  const pagePricesInRange = anyEntryPriced
    ? []
    : findPrices(text).filter((price) => inRange(price, conditions));

  const links = listingLinks(marks);
  const titles = listingTitles(marks, links);
  const matches: SegmentMatch[] = [];
  for (let start = 0, end; start < segments.length; start = end) {
    end = cardEnd(marks, links, start);
    const card = segments.slice(start, end);

    // Excludes are held to the link that has the keywords, and to the text
    // after it. The titles of later links are left out: "Styles,
    // Configurations & Kits" beside every product is not the product's name.
    const excluded = (linkText: string) => {
      const visible = withoutLinkTargets(linkText);
      return mustExclude.some((kw) => visible.includes(kw.toLowerCase()));
    };
    const lastExcluded = card.map((segment) => excluded(segment.text.replace(LINK_RE, " "))).lastIndexOf(true);
    const named = card.findIndex((segment, i) => {
      const withLinks = segment.text.toLowerCase();
      return i >= lastExcluded && mustInclude.every((kw) => withLinks.includes(kw.toLowerCase())) && !excluded(segment.text);
    });
    if (named < 0) continue;

    // A price above the name is only the card's own when nothing but pictures sit between.
    let priced = start + named;
    while (priced > start && !segments[priced - 1]!.title) priced--;
    const pricesInRange = anyEntryPriced
      ? perEntry.slice(priced, end).flat().filter((price) => inRange(price, conditions))
      : pagePricesInRange;

    // An entry with no price cannot be known to sit inside a price range.
    if (hasPriceFilter && pricesInRange.length === 0) continue;

    // Up to its first price, which is the next card's where prices come first.
    const buy = BUY_LINK.test(marks[end]?.title ?? "") ? segments[end]!.text : "";
    const own = card.find((_, i) => links[start + i]?.own) ?? card[named]!;
    matches.push({
      url: own.url,
      title: titles.get(links[start]?.key ?? "") || own.title,
      text: card.slice(named).map((segment) => segment.text).join("") + buy.slice(0, findPriceHits(buy)[0]?.at),
      pricesInRange,
    });
  }

  return matches;
}

/**
 * Score at or above which a judged entry is worth waking someone up for.
 *
 * Below this the entry cleared the keyword filter but the model could not tie
 * it to what the user asked for — the wrong variant, out of stock, or a promo
 * block that happened to carry the words. Those stay visible on the monitor
 * page; they just do not send anything.
 */
export const MATCH_SCORE_THRESHOLD = 60;

/**
 * Is a judged entry worth sending?
 *
 * Null means the judgement never came back — a scraper outage, a timeout, a
 * reply that would not parse. Those still alert. The keyword filter already
 * vouched for the entry, and a missed restock cannot be recovered, whereas a
 * weak match the user can dismiss. Reading "no verdict" as a low score once
 * retired real listings into the seen set and silenced them for good.
 */
export function alertsOnScore(score: number | null | undefined): boolean {
  return score == null || score >= MATCH_SCORE_THRESHOLD;
}

export type MatchConfidence = "strong" | "likely" | "weak";

/**
 * A judged score as a band.
 *
 * The number is the model's own estimate and is not calibrated — a 78 and an
 * 84 do not reliably differ. Bands are what the user should be reading; the
 * raw score stays available for anyone who wants it, and for measuring these
 * bands against the thumbs data later.
 */
export function matchConfidence(score: number): MatchConfidence {
  if (score >= 85) return "strong";
  if (score >= MATCH_SCORE_THRESHOLD) return "likely";
  return "weak";
}

export const MATCH_CONFIDENCE_LABEL: Record<MatchConfidence, string> = {
  strong: "Strong match",
  likely: "Likely match",
  weak: "Weak match",
};
