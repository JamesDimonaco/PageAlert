import type { MatchConditions } from "./types";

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
 * Pound and dollar prices. This is the pattern every page was read with
 * before euros got their own, so a UK or US page reads exactly as it did:
 * "£24.9912 reviews" is 24.99, because page text often has no gap between a
 * price and what follows it.
 *
 * The cap on the length of a number before a code is new. Every digit in a
 * long run started a new try that ran to the end of it, which took seconds.
 */
const POUND_DOLLAR_RE =
  /[$£]\s?(\d[\d,]*(?:\.\d{1,2})?)|(\d[\d,]{0,40}(?:\.\d{1,2})?)\s?(?:USD|GBP|AUD|CAD)\b/gi;

/**
 * A number as a euro price is written: "1.299,00", "1,299.00", "49,99", "5".
 * Thousands are grouped by one of `groupMarks`, the same one each time, and
 * a point or a comma may be the decimal mark. A fourth digit, or the grouping
 * mark again before a digit, means it did not group thousands:
 * "€24.9912 reviews" and "€24.994.5 out of 5" are both 24.99. The cap on
 * groups keeps a page of three-digit numbers linear to read.
 *
 * `mark` names the capture of the grouping mark. Each copy of the pattern in
 * one expression needs its own.
 */
const euroNumber = (groupMarks: string, mark: string) =>
  String.raw`(?:\d{1,3}(?<${mark}>[${groupMarks}])\d{3}(?:\k<${mark}>\d{3}){0,3}(?!\d|\k<${mark}>\d)|\d+)(?:[.,]\d{1,2})?`;

/**
 * A euro number that ends at its sign or code, so it cannot start inside a
 * longer number: "1,23,456 €" reads nothing. Here a no-break space groups
 * thousands too: "1\u00a0299,00 €". After the sign it does not, and a plain
 * space never does: "€ 5\u00a0250 ml" is 5 and "PlayStation 5 549,99 €" is 549,99.
 */
const euroNumberBefore = (name: string) =>
  String.raw`(?<![\d.,])(?<${name}>${euroNumber(String.raw`.,\u00a0\u202f`, `${name}Mark`)})`;

/**
 * One euro sign with the number before it ("49,99 €", "99,- €": most of
 * mainland Europe), the number after it ("€ 49,99": Ireland, the
 * Netherlands), or both. Or a number and the code EUR.
 *
 * A number before the sign shares its line, or "Maat 16\n€ 12,50" would read
 * 16. The number after is looked at, not consumed, so it can still be the
 * number before the next sign: "79,99 € 59,99 €".
 */
const EURO_RE = new RegExp(
  String.raw`(?:${euroNumberBefore("before")}(?:[.,][-–—])?[^\S\n]?)?€` +
    String.raw`(?:(?=(?<gap>\s?)(?<after>${euroNumber(".,", "afterMark")}))|)` +
    String.raw`|${euroNumberBefore("coded")}\s?EUR\b`,
  "gi"
);

/** Two decimals, as a price has. A rating ("4,5") or a count ("24") has not. */
const TWO_DECIMALS_RE = /[.,]\d\d$/;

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

interface PriceHit {
  value: number;
  at: number;
}

/**
 * The last mark is the decimal mark, unless exactly three digits follow it.
 * Then it groups thousands when the same mark came earlier ("1.234.567"), or
 * when it is not the page's decimal mark and one to three digits with no
 * leading zero come before it ("1,299", "1.299"). So "0,289 €/kWh" is not
 * 289, and beside "49,99 €" prices "1,459 €/l" is not 1459. With nothing on
 * the page to show the decimal mark, a euro price of 1 or more with three
 * decimals cannot be told from thousands, and reads as thousands.
 */
function parseEuro(raw: string, decimalMark: string | undefined): number {
  const digits = raw.replace(/[\u00a0\u202f]/g, "");
  const lastMark = Math.max(digits.lastIndexOf("."), digits.lastIndexOf(","));
  if (lastMark === -1) return Number(digits);

  const mark = digits[lastMark]!;
  const head = digits.slice(0, lastMark);
  const tail = digits.slice(lastMark + 1);
  const groupsThousands =
    tail.length === 3 && (head.includes(mark) || (mark !== decimalMark && /^[1-9]\d{0,2}$/.test(head)));
  return Number(`${head.replace(/[.,]/g, "")}${groupsThousands ? "" : "."}${tail}`);
}

/**
 * The mark a page writes its euro decimals with, read from the numbers that
 * have two decimals. Undefined with none of them, or as many each way.
 */
function decimalMarkOf(numbers: string[]): string | undefined {
  const points = numbers.filter((n) => /\.\d\d$/.test(n)).length;
  const commas = numbers.filter((n) => /,\d\d$/.test(n)).length;
  if (points === commas) return undefined;
  return points > commas ? "." : ",";
}

/**
 * Euro amounts in page text.
 *
 * Each euro sign is read on its own, so nothing else on the page can change
 * which number a sign with one number beside it reads. With a number on both
 * sides of the sign, the number on the sign's own line beats one on the next
 * line ("899 €\n3 Bewertungen"), and then the one with two decimals beats the
 * one without ("1.299,00 €24 Bewertungen", "Maat 16 € 12,50"). What is left
 * ("79,99 € 59,99 €") reads the way round most other signs on the page did.
 * A tie reads sign-first, as every page did before.
 */
function findEuroHits(text: string): PriceHit[] {
  const found = [...text.matchAll(EURO_RE)];
  const decimalMark = decimalMarkOf(
    found.flatMap((m) => [m.groups!.before, m.groups!.after, m.groups!.coded]).filter((n) => n !== undefined)
  );

  // Keyed by where the number starts, so a number two signs both claim is one price.
  const valueAt = new Map<number, number>();
  const eitherWay: { before: PriceHit; after: PriceHit }[] = [];
  let signLastLead = 0;

  for (const m of found) {
    const at = m.index ?? 0;
    const { before: numberBefore, gap = "", after: numberAfter, coded } = m.groups!;
    if (coded) {
      valueAt.set(at, parseEuro(coded, decimalMark));
      continue;
    }
    const before = numberBefore ? { at, value: parseEuro(numberBefore, decimalMark) } : null;
    const after = numberAfter
      ? { at: at + m[0].length + gap.length, value: parseEuro(numberAfter, decimalMark) }
      : null;

    let hit = before ?? after;
    if (before && after && gap !== "\n") {
      const pricedBefore = TWO_DECIMALS_RE.test(numberBefore!);
      if (pricedBefore === TWO_DECIMALS_RE.test(numberAfter!)) {
        eitherWay.push({ before, after });
        continue;
      }
      hit = pricedBefore ? before : after;
    }
    if (!hit) continue;
    valueAt.set(hit.at, hit.value);
    signLastLead += hit === before ? 1 : -1;
  }

  for (const { before, after } of eitherWay) {
    const hit = signLastLead > 0 ? before : after;
    valueAt.set(hit.at, hit.value);
  }
  return [...valueAt].map(([at, value]) => ({ at, value }));
}

/** Currency amounts in page text, in page order. */
function findPriceHits(text: string): PriceHit[] {
  const hits = findEuroHits(text);
  for (const m of text.matchAll(POUND_DOLLAR_RE)) {
    hits.push({ value: parseFloat((m[1] ?? m[2])!.replace(/,/g, "")), at: m.index ?? 0 });
  }
  // A run of hundreds of digits is not a price.
  return hits.filter((hit) => Number.isFinite(hit.value)).sort((a, b) => a.at - b.at);
}

export function findPrices(text: string): number[] {
  return findPriceHits(text).map((hit) => hit.value);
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
function withoutLinkTargets(text: string): string {
  return text.replace(/\]\((https?:\/\/[^)\s]+)\)/g, "]").toLowerCase();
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
function pricesByEntry(text: string, marks: LinkMark[]): number[][] {
  const perEntry: number[][] = marks.map(() => []);
  const hits = findPriceHits(text);
  if (hits.length === 0 || marks.length === 0) return perEntry;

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
    if (owner >= 0) perEntry[owner]!.push(hit.value);
  }
  return perEntry;
}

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

  const perEntry = pricesByEntry(text, marks);

  // Some sites render prices somewhere no entry reaches at all. Falling back
  // to the page keeps those monitors alive rather than silencing them, and
  // keywords stay per entry either way, so the pairing this module exists to
  // stop cannot return through the keyword side.
  const anyEntryPriced = perEntry.some((prices) => prices.length > 0);
  const pagePricesInRange = anyEntryPriced
    ? []
    : findPrices(text).filter((price) => inRange(price, conditions));

  const matches: SegmentMatch[] = [];
  segments.forEach((segment, i) => {
    const withLinks = segment.text.toLowerCase();
    if (!mustInclude.every((kw) => withLinks.includes(kw.toLowerCase()))) return;

    const visible = withoutLinkTargets(segment.text);
    if (mustExclude.some((kw) => visible.includes(kw.toLowerCase()))) return;

    const pricesInRange = anyEntryPriced
      ? (perEntry[i] ?? []).filter((price) => inRange(price, conditions))
      : pagePricesInRange;

    // An entry with no price cannot be known to sit inside a price range.
    if (hasPriceFilter && pricesInRange.length === 0) return;

    matches.push({ ...segment, pricesInRange });
  });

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
