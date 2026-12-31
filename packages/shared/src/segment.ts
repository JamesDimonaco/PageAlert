import { hasKeyword } from "./match";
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
 * Pound, dollar and rupee prices. This is the pattern every page was read with
 * before euros got their own, so a UK or US page reads exactly as it did:
 * "£24.9912 reviews" is 24.99, because page text often has no gap between a
 * price and what follows it.
 *
 * The cap on the length of a number before a code is new. Every digit in a
 * long run started a new try that ran to the end of it, which took seconds.
 *
 * Not a literal: the web app targets ES2017, where one with named groups does not compile.
 */
const POUND_DOLLAR_RE =
  new RegExp(String.raw`(?:\b(?:NZ|AU|US|CA|HK|A|C))?(?<sign>[$£₹])\s?(?<signed>\d[\d,]*(?:\.\d{1,2})?)|(?<coded>\d[\d,]{0,40}(?:\.\d{1,2})?)\s?(?<code>USD|GBP|AUD|CAD)\b|(?<!\d\s?)\b(?<codeBefore>USD|GBP|AUD|CAD)[^\S\n]?(?<codedAfter>\d[\d,]*\.\d\d)`, "gi");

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
 * longer number: "1,23,456 €" reads nothing. Nor is it a pound or dollar price
 * in front of a euro one: "£49.99 €55". Here a no-break space groups
 * thousands too: "1\u00a0299,00 €". After the sign it does not, and a plain
 * space never does: "€ 5\u00a0250 ml" is 5 and "PlayStation 5 549,99 €" is 549,99.
 */
const euroNumberBefore = (name: string) =>
  String.raw`(?<!\d|\d[.,]|[$£₹]\s?)(?<${name}>${euroNumber(String.raw`.,\u00a0\u202f`, `${name}Mark`)})`;

/** One line break, with the page's own indentation. */
const LINE_BREAK = String.raw`[^\S\n]*\n[^\S\n]*`;

/**
 * One currency sign with the number before it ("49,99 €", "99,- €": most of
 * mainland Europe), the number after it ("€ 49,99": Ireland, the
 * Netherlands), or both.
 *
 * A number on the line above counts only when the sign has none on its own
 * line, or "Maat 16\n€ 12,50" would read 16. The number after is looked at, not
 * consumed, so it can still be the number before the next sign: "79,99 € 59,99 €".
 */
const signedAmount = (sign: string) =>
  String.raw`(?:${euroNumberBefore("before")}(?:[.,][-–—])?(?:(?<breakBefore>${LINE_BREAK})(?!${sign}[^\S\n]?(?:\d|${sign}))|[^\S\n]?))?(?<sign>${sign})` +
  String.raw`(?:(?=(?<gap>${LINE_BREAK}|\s?)(?<after>${euroNumber(".,", "afterMark")}))|)`;

/** "1 179€95", as French shops can write it. The 59 in "79€59€" is a price of its own. */
const SIGN_AS_MARK = String.raw`(?<!\d|[$£₹€]\s?)(?<whole>\d{1,3}(?:[.\u00a0\u202f]\d{3}){1,4}|\d+)€(?<cents>\d\d)(?![\d.,]|\s?€)`;

/**
 * The currencies written the European way. "kr" is the krona and both krones,
 * so it stays "kr", and it is a word's start in "5 kryddor".
 */
const EUROPEAN_PRICES: { re: RegExp; currency: string }[] = [
  { re: new RegExp(String.raw`${SIGN_AS_MARK}|${signedAmount("€")}|${euroNumberBefore("coded")}\s?EUR\b`, "gi"), currency: "EUR" },
  { re: new RegExp(signedAmount(String.raw`kr(?!\p{Ll})\.?`), "gu"), currency: "kr" },
  { re: new RegExp(signedAmount("zł"), "g"), currency: "PLN" },
  { re: new RegExp(signedAmount("Kč"), "g"), currency: "CZK" },
  ...["DKK", "SEK", "NOK", "PLN", "CZK"].map((code) => ({ re: new RegExp(signedAmount(String.raw`${code}\b`), "g"), currency: code })),
];

/** "13 390,-" and "249:-": a price in whole units, with no word on the currency. */
const DASH_PRICE_RE = new RegExp(String.raw`${euroNumberBefore("whole")}[,:]-`, "g");

/** Two decimals, as a price has. A rating ("4,5") or a count ("24") has not. */
const TWO_DECIMALS_RE = /[.,]\d\d$/;

/** Stops an index page of thousands of links doing per-segment work forever. */
const MAX_SEGMENTS = 3000;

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
function cardEnd(marks: LinkMark[], links: ListingLink[], cards: (Card | undefined)[], start: number): number {
  let hash = "";
  let end = start;
  while (end < marks.length && links[end]!.key === links[start]!.key && !cards[end]) {
    const next = marks[end]!.url.split("#")[1] ?? "";
    if (hash && next && next !== hash) break;
    hash ||= next;
    end++;
  }
  return Math.max(end, start + 1);
}

/**
 * A card of a grid or list, as getTextWithLinks marks it: it starts with a
 * bullet after a blank line, and ends at the next blank line. Nothing else in
 * the page's text has a blank line.
 */
const CARD_RE = /(?<=^|\n\n)• [^\n]*(?:\n(?!\n)[^\n]*)*/g;

interface Card {
  at: number;
  end: number;
  /** The last of its links. */
  last: number;
  /** The link to what the card sells. */
  main: number;
}

/** The marked card each link is in, if it is in one. */
function cardsByLink(text: string, marks: LinkMark[], links: ListingLink[]): (Card | undefined)[] {
  const byLink: (Card | undefined)[] = marks.map(() => undefined);
  const cards: { at: number; end: number; inside: number[] }[] = [];
  let next = 0;
  for (const m of text.matchAll(CARD_RE)) {
    const at = m.index;
    const end = at + m[0].length;
    while (next < marks.length && marks[next]!.at < at) next++;
    const inside: number[] = [];
    while (next < marks.length && marks[next]!.at < end) inside.push(next++);
    if (inside.length > 0) cards.push({ at, end, inside });
  }

  const cardsWith = new Map<string, number>();
  for (const { inside } of cards) {
    for (const title of new Set(inside.map((i) => marks[i]!.title))) cardsWith.set(title, (cardsWith.get(title) ?? 0) + 1);
  }
  // "Compare", "Quick view" and the maker's name turn up on card after card. The same product seldom does.
  const isCommon = (i: number) => cardsWith.get(marks[i]!.title)! > 2;
  for (const { at, end, inside } of cards) {
    const timesLinked = (i: number) => inside.filter((other) => links[other]!.key === links[i]!.key).length;
    const [main] = [...inside].sort(
      (a, b) => Number(!links[a]!.own) - Number(!links[b]!.own) || Number(isCommon(a)) - Number(isCommon(b)) || timesLinked(b) - timesLinked(a) || a - b
    );
    const card = { at, end, last: inside[inside.length - 1]!, main: main! };
    for (const i of inside) byLink[i] = card;
  }
  return byLink;
}

/** An amount with its symbol or code, which `at` and `end` take in. */
interface Amount {
  value: number;
  at: number;
  end: number;
  /** "$" or "kr" when the text says no more than that, "" when it says nothing, else a currency code. */
  currency: string;
}

interface PriceHit extends Amount {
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
  /** Says it leaves VAT out. */
  exVat: boolean;
  /** "(£12)". */
  bracketed: boolean;
  /** What a purchase gives back. */
  earned: boolean;
  /** What the same thing costs used, or from another seller. */
  otherOffer: boolean;
  /** Could be the end of a longer number. No price is better than the wrong one. */
  unsure: boolean;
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
function decimalMarkOf(numbers: (string | undefined)[]): string | undefined {
  const points = numbers.filter((n) => n && /\.\d\d$/.test(n)).length;
  const commas = numbers.filter((n) => n && /,\d\d$/.test(n)).length;
  if (points === commas) return undefined;
  return points > commas ? "." : ",";
}

/**
 * Amounts in page text written with one of EUROPEAN_PRICES.
 *
 * Each sign is read on its own, so nothing else on the page can change
 * which number a sign with one number beside it reads. With a number on both
 * sides of the sign, the number on the sign's own line beats one on the next
 * line ("899 €\n3 Bewertungen"), and then the one with two decimals beats the
 * one without ("1.299,00 €24 Bewertungen", "Maat 16 € 12,50"). What is left
 * ("79,99 € 59,99 €") reads the way round most other signs on the page did.
 * A tie reads sign-first, as every page did before.
 */
function findEuropean(text: string, { re, currency }: (typeof EUROPEAN_PRICES)[number]): Amount[] {
  const found = [...text.matchAll(re)];
  /** The digit a number after its sign was cut at: the "9" in "€1,29924 reviews". */
  const cutAt = (m: RegExpMatchArray): string | undefined => {
    const { gap = "", after = "" } = m.groups!;
    return TWO_DECIMALS_RE.test(after) ? text[m.index! + m[0].length + gap.length + after.length]?.match(/\d/)?.[0] : undefined;
  };
  const numbersOf = (m: RegExpMatchArray) => [m.groups!.before, m.groups!.after, m.groups!.coded];
  // A cut "1,29" looks like decimals and may not be, so whole numbers are asked first.
  const decimalMark = decimalMarkOf(found.filter((m) => !cutAt(m)).flatMap(numbersOf)) ?? decimalMarkOf(found.flatMap(numbersOf));

  // Keyed by where the number starts, so a number two signs both claim is one price.
  const byNumber = new Map<number, Amount>();
  const claim = ([numberAt, amount]: [number, Amount]) => {
    const other = byNumber.get(numberAt) ?? amount;
    byNumber.set(numberAt, { ...amount, at: Math.min(other.at, amount.at), end: Math.max(other.end, amount.end) });
  };
  const eitherWay: { before: [number, Amount]; after: [number, Amount] }[] = [];
  let signLastLead = 0;
  const euros = (number: string, at: number, end: number): Amount => ({ value: parseEuro(number, decimalMark), at, end, currency });

  for (const m of found) {
    const at = m.index ?? 0;
    const end = at + m[0].length;
    const { before: numberBefore, breakBefore, sign = "", gap = "", coded, whole, cents } = m.groups!;
    let numberAfter = m.groups!.after;
    if (coded || whole) {
      claim([at, euros(coded ?? `${whole},${cents}`, at, end)]);
      continue;
    }
    // Cut to "1,29" where the page writes "19.99": the comma groups thousands.
    if (decimalMark && numberAfter && /^[1-9]\d{0,2}[.,]\d\d$/.test(numberAfter) && !numberAfter.includes(decimalMark)) {
      numberAfter += cutAt(m) ?? "";
    }
    const afterAt = end + gap.length;
    const before: [number, Amount] | null = numberBefore ? [at, euros(numberBefore, at, end)] : null;
    const after: [number, Amount] | null = numberAfter
      ? [afterAt, euros(numberAfter, end - sign.length, afterAt + numberAfter.length)]
      : null;

    let hit = before ?? after;
    const taken = byNumber.get(at);
    if (before && taken && !text.slice(taken.at, at).includes("\n")) {
      claim(before);
      if (!after || gap.includes("\n")) continue;
      hit = after;
    } else if (before && after && (breakBefore || !gap.includes("\n"))) {
      const pricedBefore = TWO_DECIMALS_RE.test(numberBefore!);
      if (pricedBefore === TWO_DECIMALS_RE.test(numberAfter!)) {
        eitherWay.push({ before, after });
        continue;
      }
      hit = pricedBefore ? before : after;
    }
    if (!hit) continue;
    claim(hit);
    signLastLead += hit === before ? 1 : -1;
  }

  for (const { before, after } of eitherWay) claim(signLastLead > 0 ? before : after);
  return [...byNumber.values()];
}

/** "From £42.21 per month", "£36/mo", "£1,250 pcm", "£99 a year", "146,66 zł x 30 rat". */
const RECURRING_AFTER = /^\s*(?:(?:per|a|\/|p\/)\s*(?:calendar\s+)?(?:month|mth|mo|week|wk|year|yr|annum)|\/\s*[mwy]|pcm|pm|pw|pa)\b|^\s*(?:(?:\/|per|pro|par|im|al|por)\s*(?:monat|månad|mån|måned|md|maand|mois|mes|mese)\b|(?:suggested )?monthly payment|měsíčně|miesięcznie|x\s*\d{1,2}\s+(?:rat|payments|instal?lments|months)\b)/i;
/** "4 payments of £25", "rata od 94,94 zł". */
const RECURRING_BEFORE = /\b(?:payments of|rat[ay] od)\s*$/i;
/** "Was: £1,859.99", "RRP £1,679", "Previous price £9". Lost line breaks give "24 DecWas:", so no word boundary. */
const OLD_BEFORE = /(?:was|rrp|mrp|uvp|(?:previous|retail) price|tidigare pris|førpris|reduced from|reduziert von|30-(?:days best price|tage-bestpreis)|(?<=\d)reg)\s*(?:of|from)?\s*:?\s*$/i;
/** "Deposit: £1,442", "Deposit (5 weeks' rent) £1,442", "2 Free Items Included ($89.00)", but not "Coffee £9.99". */
const FEE_BEFORE = /(?:deposit|upfront|\bfee|included \(|initial (?:payment|rental))\s*(?:\([^)]*\))?\s*(?:of|from)?\s*:?\s*$/i;
/** The start of a price, for what stands between two. */
const PRICE_AHEAD = String.raw`(?:[$£€₹]|\d[\d.,\u00a0\u202f]*[-–—]?\s*(?:€|EUR\b|kr|zł|Kč))`;
/** "£288 holding fee", but not the £1,449 in "£1,449 Deposit £100". */
const FEE_AFTER = new RegExp(String.raw`^\s*(?:(?:holding|booking|admin|security|refundable|tenancy|damage)\s+)?(?:deposit|upfront|fee)\b(?!\s*(?:\([^)]*\))?\s*(?:of|from)?\s*:?\s*${PRICE_AHEAD})`, "i");
/** "Save £230", "Save a further £977", "Up to £80 trade-in" and "-1 000 kr", but not the price in "Subscribe & Save £9.49" or the far end of "£899-£1,479". */
const SAVE_BEFORE = /(?:(?<!subscribe\s*(?:&|and)\s*)save(?:\s+an?)?(?:\s+(?:further|extra|additional))?|ušetříte|säästä|spar(?:a|en)?|économisez|ahorra|bespaar|risparmi|up to|jusqu['’]à)\s*:?\s*$|(?:^|[\s([])[-−]$/i;
/** "£20 off", "a further £60 reduction". */
const SAVE_AFTER = /^\s*(?:off|reduction)\b/i;
/** "Earn £99 in rewards". */
const EARN_BEFORE = /\bearn\s*$/i;
/** "Refurbished available at £35", "3 offers from £5 - £9", "2 for £8", and what instalments come to in Polish. */
const OFFER_BEFORE = /(?:\b(?:available|options|offers)\s+(?:at|for|from)\s*:?\s*(?:[$£€]?[\d.,]+\s*[-–]\s*)?|\b\d{1,2}\s+f[oöü]r\s*|spłacisz tylko\s*)$/i;
/** "£99.99 when bought with a TV". */
const OFFER_AFTER = /^\s*when (?:bought|purchased|you buy)\b/i;
const SAVINGS_BEFORE = /savings?\s*:?\s*$/i;
const EX_VAT = String.raw`\(?(?:ex(?:cl(?:uding)?)?\.?\s*(?:vat|gst|btw)|e[kx]s?kl\.?\s*(?:moms|mva)|zzgl\.?\s*mwst|bez\s*dph)`;
const EX_VAT_BEFORE = new RegExp(String.raw`${EX_VAT}\s*:?\s*$`, "i");
/** "£10 ex VAT", but not the £12 in "£12 ex VAT £10". */
const EX_VAT_AFTER = new RegExp(String.raw`^\s*${EX_VAT}(?!\s*:?\s*${PRICE_AHEAD})`, "i");
/** Enough text either side of a price for the patterns above. */
const ASIDE_WINDOW = 48;

const SIGN_CURRENCY: Record<string, string> = { "£": "GBP", "₹": "INR" };

function findPoundsAndDollars(text: string): Amount[] {
  return [...text.matchAll(POUND_DOLLAR_RE)].map((m) => {
    const at = m.index ?? 0;
    const { sign, signed, coded, code, codeBefore, codedAfter } = m.groups!;
    return {
      value: parseFloat((signed ?? coded ?? codedAfter)!.replace(/,/g, "")),
      at,
      end: at + m[0].length,
      currency: sign ? (SIGN_CURRENCY[sign] ?? sign) : (code ?? codeBefore)!.toUpperCase(),
    };
  });
}

function findDashPrices(text: string): Amount[] {
  return [...text.matchAll(DASH_PRICE_RE)].map((m) => {
    const at = m.index ?? 0;
    return { value: parseEuro(m.groups!.whole!, ","), at, end: at + m[0].length, currency: "" };
  });
}

/** "iPhone 15 799 kr" is 799 and "Cena 6 999 zł" is not. The scraper has joined those that stand on a line of their own. */
const SPACED_BEFORE_RE = /(?<!\d|\d[.,])\d{1,3} $/;
const SPACED_CURRENCIES = new Set(["", "kr", "PLN", "CZK", "DKK", "SEK", "NOK"]);

/** Currency amounts in page text, in page order. */
export function findPriceHits(text: string): PriceHit[] {
  const signed = [...EUROPEAN_PRICES.flatMap((prices) => findEuropean(text, prices)), ...findPoundsAndDollars(text)];
  // "€ 95,-" is one price, already read by its sign.
  const dashed = findDashPrices(text).filter((dash) => !signed.some((amount) => amount.at <= dash.at && dash.at < amount.end));
  return [...signed, ...dashed]
    // A run of hundreds of digits is not a price.
    .filter((amount) => Number.isFinite(amount.value))
    .sort((a, b) => a.at - b.at)
    .map((amount) => {
      const before = text.slice(Math.max(0, amount.at - ASIDE_WINDOW), amount.at);
      const after = text.slice(amount.end, amount.end + ASIDE_WINDOW);
      return {
        ...amount,
        recurring: RECURRING_AFTER.test(after) || RECURRING_BEFORE.test(before),
        old: OLD_BEFORE.test(before),
        fee: FEE_AFTER.test(after) || FEE_BEFORE.test(before),
        saving: SAVE_BEFORE.test(before) || SAVE_AFTER.test(after),
        underSavings: SAVINGS_BEFORE.test(before),
        earned: EARN_BEFORE.test(before),
        otherOffer: OFFER_BEFORE.test(before) || OFFER_AFTER.test(after),
        bracketed: /\(\s*$/.test(before) && /^\s*\)/.test(after),
        unsure: SPACED_CURRENCIES.has(amount.currency) && SPACED_BEFORE_RE.test(before) && /^\d{3}(?!\d)/.test(text.slice(amount.at, amount.at + 4)),
        exVat: EX_VAT_AFTER.test(after) || EX_VAT_BEFORE.test(before),
      };
    });
}

export function findPrices(text: string): number[] {
  return findPriceHits(text).filter((hit) => !hit.unsure).map((hit) => hit.value);
}

/** Where a page prints what something costs, and not a monthly payment, a saving or an old price. */
export function findCosts(text: string): { value: number; at: number; end: number }[] {
  return findPriceHits(text).filter((hit) => !hit.recurring && !hit.old && !hit.fee && !hit.saving && !hit.earned && !hit.otherOffer);
}

/** The currency a price is printed in, as PriceHit has it. */
export function printedCurrency(text: string, price: number | null): string | undefined {
  return findPriceHits(text).find((hit) => hit.value === price)?.currency;
}

/** Whether a printed currency can be the one a price is known in. */
export function currencyFits(printed: string | undefined, known: string | undefined): boolean {
  const code = known?.toUpperCase();
  if (!printed || code?.length !== 3) return true;
  if (printed === "kr") return code === "SEK" || code === "DKK" || code === "NOK" || code === "ISK";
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
    text: text.slice(mark.at, i + 1 < marks.length ? marks[i + 1]!.at : text.length).split("\n\n")[0]!,
  }));
}

/**
 * Which entry each price on the page belongs to.
 *
 * A price in a marked card belongs to what the card sells. The rest of this is
 * for prices on a page, or a part of one, where no card was found.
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
function pricesByEntry(text: string, marks: LinkMark[], links: ListingLink[], cards: (Card | undefined)[]): PriceHit[][] {
  const owned: PriceHit[][] = marks.map(() => []);
  const hits = findPriceHits(text).filter((hit) => !hit.unsure);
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
  const placed = hits.flatMap((hit) => {
    const linkBefore = entryBefore(hit.at);
    const linkAfter = linkBefore + 1 < marks.length ? linkBefore + 1 : -1;
    const card = [cards[linkBefore], cards[linkAfter]].find((c) => c && c.at <= hit.at && hit.at < c.end);
    if (card) {
      owned[card.main]!.push(hit);
      return [];
    }
    const before = cards[linkBefore] ? -1 : linkBefore;
    const after = cards[linkAfter] ? -1 : linkAfter;
    // Measured from where the link markup ends, not where it starts. A long
    // URL would otherwise push every price away from the title above it and
    // flip the whole page to the wrong reading.
    const gapBefore = before >= 0 ? hit.at - marks[before]!.end : Infinity;
    const gapAfter = after >= 0 ? marks[after]!.at - hit.at : Infinity;
    if (gapAfter < gapBefore) nearerToNext++;
    return [{ hit, before, after }];
  });

  // Titles above prices is what most listing markup does, so flipping needs a
  // clear majority rather than a coin toss on an evenly spaced page.
  const priceLeadsTitle = nearerToNext > placed.length * 0.6;
  for (const { hit, before, after } of placed) {
    const owner = priceLeadsTitle ? after : before;
    if (owner >= 0) owned[owner]!.push(hit);
  }
  // Taken over all of a listing's links: "Finance" can be a link of its own.
  const byListing = new Map<string, PriceHit[]>();
  owned.forEach((prices, i) => {
    const { key } = links[i]!;
    byListing.set(key, [...(byListing.get(key) ?? []), ...prices]);
  });
  const costs = new Map([...byListing].map(([key, all]) => [key, costsOf(all)]));
  dropUnlabelledExVat([...costs.values()]);
  return owned.map((prices, i) => {
    const cost = costs.get(links[i]!.key)!;
    return cost.size > 0 ? prices.filter((hit) => cost.has(hit)) : prices;
  });
}

/** 25% is left out: a price without it is also a price with a fifth off. */
const VAT_RATES = [19, 20, 21, 22, 23, 24];

/**
 * Trade shops print a second price without VAT, some with no label. One
 * listing with that gap could be a sale. A page where nearly every listing
 * with two prices has it, to the penny, is not.
 */
function dropUnlabelledExVat(listings: Set<PriceHit>[]): void {
  const cents = (value: number) => Math.round(value * 100);
  const several = listings
    .map((costs) => ({ costs, prices: new Set([...costs].map((hit) => cents(hit.value))) }))
    .filter(({ prices }) => prices.size > 1);
  for (const rate of VAT_RATES) {
    // Shops round the odd penny either way.
    const without = (price: number) => [Math.floor, Math.ceil].map((round) => round(price / (1 + rate / 100)));
    const pairs = several
      .map(({ costs, prices }) => ({ costs, exVat: new Set([...prices].flatMap(without).filter((price) => prices.has(price))) }))
      .filter(({ exVat }) => exVat.size > 0);
    if (pairs.length < 3 || pairs.length < several.length * 0.8) continue;
    // £12 to £10 is a sale: a price made for the shelf is still one without the VAT only by chance.
    if (pairs.filter(({ exVat }) => ![...exVat].every((price) => /(?:[59]|00)$/.test(String(price)))).length < pairs.length / 2) continue;
    pairs.forEach(({ costs, exVat }) => costs.forEach((hit) => exVat.has(cents(hit.value)) && costs.delete(hit)));
    return;
  }
}

/** The prices of one listing, in page order, that say what it costs. Empty when none clearly does. */
function costsOf(all: PriceHit[]): Set<PriceHit> {
  const cents = (value: number) => Math.round(value * 100);
  const highest = all.reduce((max, hit) => Math.max(max, hit.value), 0);
  const printed = new Set(all.filter((hit) => !hit.saving && !hit.underSavings).map((hit) => cents(hit.value)));
  // Shops repeat these amounts: "Earn £99 in rewards £99".
  const earned = new Set(all.filter((hit) => hit.earned).map((hit) => cents(hit.value)));
  const old = new Set(all.filter((hit) => hit.old).map((hit) => cents(hit.value)));
  // "Black Friday Savings £1,449 £1,679" is a badge above the price. A real
  // saving is small, or is what the highest price less another comes to.
  const isSaving = (hit: PriceHit) => {
    if (!hit.underSavings) return hit.saving;
    return hit.value < highest / 2 || printed.has(cents(highest) - cents(hit.value));
  };

  const charges = all.filter((hit) => !hit.fee && !isSaving(hit) && !earned.has(cents(hit.value)));
  const highestOneOff = charges.reduce((max, hit) => (hit.recurring ? max : Math.max(max, hit.value)), 0);
  const firstOneOff = charges.find((hit) => !hit.recurring);
  // A payment is less than the price it pays off, and a subscription is
  // offered after a price of much the same size. A rent is the price itself.
  const isExtra = (hit: PriceHit) =>
    hit.recurring &&
    (highestOneOff > hit.value || (firstOneOff !== undefined && firstOneOff.at < hit.at && firstOneOff.value > hit.value / 2));
  // "£12 (£10)" is the price without VAT, or by the litre. "£10 (£12)" is what it used to cost.
  const highestOutside = charges.reduce((max, hit) => (hit.bracketed ? max : Math.max(max, hit.value)), 0);
  const isAside = (hit: PriceHit) => (hit.bracketed && highestOutside > hit.value) || hit.otherOffer;
  return new Set(charges.filter((hit) => !old.has(cents(hit.value)) && !hit.exVat && !isAside(hit) && !isExtra(hit)));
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
  pricesByEntry(text, marks, links, cardsByLink(text, marks, links)).forEach((hits, i) => {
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

export function inRange(price: number, c: MatchConditions): boolean {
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

  const links = listingLinks(marks);
  const cards = cardsByLink(text, marks, links);
  const perEntry = pricesByEntry(text, marks, links, cards).map((hits) => hits.map((hit) => hit.value));

  // Some sites render prices somewhere no entry reaches at all. Falling back
  // to the page keeps those monitors alive rather than silencing them, and
  // keywords stay per entry either way, so the pairing this module exists to
  // stop cannot return through the keyword side.
  const anyEntryPriced = perEntry.some((prices) => prices.length > 0);
  const pagePricesInRange = anyEntryPriced
    ? []
    : findPrices(text).filter((price) => inRange(price, conditions));

  const titles = listingTitles(marks, links);
  const matches: SegmentMatch[] = [];
  for (let start = 0, end; start < segments.length; start = end) {
    const marked = cards[start];
    if (marked) {
      end = marked.last + 1;
      const { key } = links[marked.main]!;
      const cardText = text.slice(marked.at + "• ".length, marked.end);
      const ownUrls = marks.slice(start, end).flatMap(({ url }, i) => (links[start + i]!.key === key ? [url] : []));
      const included = `${stripLinkTargets(cardText)} ${ownUrls.join(" ")}`;
      // The names of its other links are not the product's, as below.
      const visible = cardText.replace(LINK_RE, (_, title: string, url: string) => (ownUrls.includes(url) ? title : " "));
      if (!mustInclude.every((kw) => hasKeyword(included, kw)) || mustExclude.some((kw) => hasKeyword(visible, kw))) continue;
      const pricesInRange = anyEntryPriced ? perEntry[marked.main]!.filter((price) => inRange(price, conditions)) : pagePricesInRange;
      if (hasPriceFilter && pricesInRange.length === 0) continue;
      matches.push({ url: marks[marked.main]!.url, title: titles.get(key) || marks[marked.main]!.title, text: cardText, pricesInRange });
      continue;
    }

    end = cardEnd(marks, links, cards, start);
    const card = segments.slice(start, end);

    // Excludes are held to the link that has the keywords, and to the text
    // after it. The titles of later links are left out: "Styles,
    // Configurations & Kits" beside every product is not the product's name.
    const excluded = (linkText: string) => {
      const visible = stripLinkTargets(linkText);
      return mustExclude.some((kw) => hasKeyword(visible, kw));
    };
    const lastExcluded = card.map((segment) => excluded(segment.text.replace(LINK_RE, " "))).lastIndexOf(true);
    // Past a name that is ruled out, a link such as its reviews has the keywords in its address alone.
    const ruledOutAt = card.findIndex((segment) => excluded(segment.title));
    const named = card.findIndex((segment, i) => {
      return i >= lastExcluded && (ruledOutAt < 0 || i < ruledOutAt) && mustInclude.every((kw) => hasKeyword(segment.text, kw)) && !excluded(segment.text);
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
    const buy = !cards[end] && BUY_LINK.test(marks[end]?.title ?? "") ? segments[end]!.text : "";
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

/**
 * Entries the scraper returns per check.
 *
 * Held well above the number anyone would be judged or alerted on, because
 * the scheduler diffs this list to decide what is new and what has gone.
 * Truncating it tighter makes entries drop out of the seen set as page order
 * shifts and then re-announce themselves as new arrivals.
 */
export const MAX_PAGE_CANDIDATES = 100;
