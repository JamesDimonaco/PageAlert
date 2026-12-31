import { priceChange, type PriceChange } from "./changes";
import { applyMatchConditions } from "./match";
import { fromMinorUnits } from "./money";
import { productItem, wantsProductAlerts, type AlertChoices } from "./product";
import { currencyFits, inRange, withoutLinkTargets, type EntryPrices } from "./segment";
import type { ExtractedItem, MatchConditions } from "./types";
import { canonicalUrl } from "./url-identity";

/**
 * What routine checks have learned about one listing since the AI last read
 * the whole page. A full read is up to 14 days old, and without these the
 * monitor page shows its prices beside an alert about a newer one.
 *
 * Kept beside the schema rather than written into it: the schema is the AI's
 * model of the page, and telling a product page from a listing reads it.
 */
export interface FreshRead {
  /** canonicalUrl of the listing's link, or its title when it has none. */
  key: string;
  price?: number;
  /** Set by a product's own read. Any other price is in the listing's known currency. */
  currency?: string;
  inStock?: boolean | null;
  /** The AI judged the listing since the full read, and said no. */
  turnedDown?: boolean;
  /** It was a match, and the page stopped showing it as one. */
  gone?: boolean;
  /** The entry's own text when it alerted, so it matches here on the words it matched on there. */
  text?: string;
  /** Set for a listing the full read never saw. */
  found?: { title: string; url: string; currency?: string };
}

/** An entry a routine check sent to the AI. */
export interface JudgedEntry {
  title: string;
  url: string | null;
  price: number | null;
  snippet: string;
  /** The AI passed it, so the owner was alerted. */
  matched: boolean;
  /** The AI scored it too low to alert on. */
  turnedDown?: boolean;
  /** Absent when stock was not read, null when the page did not say. */
  inStock?: boolean | null;
  /** The currency its price is printed in: a code, or "$". */
  currency?: string;
}

interface MonitorItems {
  schema?: unknown;
  url: string;
  /** Absent until the first full read after routine checks began to keep them. */
  freshReads?: FreshRead[];
  alertOn?: AlertChoices;
  /** The product as its own read last saw it. Price is in minor units. */
  lastSeen?: { price?: number; currency?: string; inStock?: boolean };
}

/** Listings added since the last full read. Each holds up to 600 characters of page text on the monitor row. */
const MAX_FOUND = 100;

function schemaItems(schema: unknown): ExtractedItem[] {
  const items = (schema as { items?: unknown } | null | undefined)?.items;
  return Array.isArray(items) ? items : [];
}

function keyOf(item: { url?: unknown; title?: unknown }): string {
  const url = item.url ? String(item.url).trim() : "";
  return url ? canonicalUrl(url) : String(item.title ?? "").trim().toLowerCase();
}

/** The currency the page's items are priced in. Quick checks read numbers, not symbols. */
export function listingCurrency(schema: unknown): string | undefined {
  const priced = schemaItems(schema).find((item) => typeof item.currency === "string" && item.currency);
  return priced?.currency as string | undefined;
}

/** With none kept yet, the product's own read is still newer than the full read, while its alerts keep it running. */
function readsOf(monitor: MonitorItems): FreshRead[] {
  if (monitor.freshReads) return monitor.freshReads;
  return monitor.lastSeen && wantsProductAlerts(monitor.alertOn) ? withProductRead({ ...monitor, freshReads: [] }, monitor.lastSeen) : [];
}

/** The page's items as last seen: the full read, brought up to date by the checks since. */
export function currentItems(monitor: MonitorItems): ExtractedItem[] {
  const items = schemaItems(monitor.schema);
  const reads = new Map(readsOf(monitor).map((read) => [read.key, read]));

  const apply = (item: ExtractedItem, read: FreshRead | undefined): ExtractedItem => ({
    ...item,
    ...(read?.price !== undefined ? { price: read.price } : {}),
    ...(read?.currency !== undefined ? { currency: read.currency } : {}),
    ...(read?.inStock !== undefined ? { inStock: read.inStock } : {}),
    ...(read?.text !== undefined ? { pageText: read.text } : {}),
    ...(read?.turnedDown ? { turnedDown: true } : {}),
    ...(read?.gone ? { gone: true } : {}),
  });

  const known = items.map((item) => apply(item, reads.get(keyOf(item))));
  const found = [...reads.values()].flatMap((read) => (read.found ? [apply({ ...read.found } as ExtractedItem, read)] : []));
  return [...known, ...found];
}

/**
 * Add a product monitor's own read of its product. Price is in minor units;
 * anything absent was not read. `matched` says the AI passed the product.
 */
export function withProductRead(
  monitor: MonitorItems,
  read: { price?: number; currency?: string; inStock?: boolean; matched?: boolean }
): FreshRead[] {
  const reads = readsOf(monitor);
  const product = productItem(monitor.schema, monitor.url);
  if (!product) return reads;
  const key = keyOf(product);
  const price = read.price !== undefined && read.currency ? fromMinorUnits(read.price, read.currency) : null;
  const next: FreshRead = {
    ...reads.find((r) => r.key === key),
    key,
    // A read the AI could not score, or scored low, leaves its no in place.
    ...(read.matched ? { turnedDown: undefined } : {}),
    ...(price !== null ? { price, currency: read.currency } : {}),
    ...(read.inStock !== undefined ? { inStock: read.inStock } : {}),
  };
  return [...reads.filter((r) => r.key !== key), next];
}

/** Too common to tie a link to a product. */
const COMMON_WORDS = new Set(["the", "and", "for", "with", "from", "your", "you", "our", "all", "new", "this", "more"]);

/** "RTX 5080 White" beside "RTX 5080 Triple Fan": another product, not a stray link like "Skip to content". */
function isRelated(title: string, product: string): boolean {
  const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  const own = new Set(words(product));
  return title.trim().toLowerCase() !== product.trim().toLowerCase() && words(title).some((word) => own.has(word) && !COMMON_WORDS.has(word));
}

/**
 * Add one routine check to what is known, and say what it changed.
 *
 * An alerted entry takes the price in its alert. Any other listing changes
 * price only when its entry no longer shows the known price and shows exactly
 * one other: with several, one may be a monthly payment or a struck-out price.
 *
 * `productRead` says the AI reads the page's product itself, which beats a
 * price found beside its link.
 *
 * `left` is the keys of entries that passed the filter on the last check and
 * not on this one. A match among them is gone, unless its price ruled it out.
 */
export function readFresh(
  monitor: MonitorItems,
  check: { entries: EntryPrices[]; judged: JudgedEntry[]; productRead?: boolean; left?: string[] }
): { reads: FreshRead[]; priceChanges: PriceChange[]; added: ExtractedItem[]; gone: ExtractedItem[] } {
  const reads = new Map(readsOf(monitor).map((read) => [read.key, read]));
  const before = new Map(currentItems(monitor).map((item) => [keyOf(item), item]));
  const update = (key: string, fields: Partial<FreshRead>) => reads.set(key, { ...reads.get(key), ...fields, key });

  const currency = listingCurrency(monitor.schema);
  const items = schemaItems(monitor.schema);
  const product = productItem(monitor.schema, monitor.url);
  // A price in another currency is a page served for another country.
  const takesPrice = (key: string, printed: string | undefined): boolean => {
    const known = before.get(key)?.currency;
    return !(check.productRead && product && key === keyOf(product)) && currencyFits(printed, typeof known === "string" ? known : currency);
  };

  const conditions = (monitor.schema as { matchConditions?: MatchConditions } | null | undefined)?.matchConditions ?? {};
  const left = new Set(check.left ?? []);
  if (product) left.delete(keyOf(product));

  for (const { url, prices, currency: printed } of check.entries) {
    const key = canonicalUrl(url);
    const item = before.get(key);
    // Still on the page, at prices that all rule it out. Which is its own does not matter: the lowest is out too.
    if (left.has(key) && prices.length > 0 && !prices.some((price) => inRange(price, conditions))) {
      left.delete(key);
      if (item && takesPrice(key, printed)) update(key, { price: Math.min(...prices) });
      continue;
    }
    if (item && prices.length === 1 && prices[0] !== item.price && takesPrice(key, printed)) update(key, { price: prices[0]! });
  }

  // A page whose one item is the page itself: what matched there is that
  // product, even when its price sits under some other link.
  const soleProduct =
    product && items.length === 1 && (!product.url || canonicalUrl(String(product.url)) === canonicalUrl(monitor.url)) ? product : null;

  for (const entry of check.judged) {
    let key = keyOf(entry);
    // The full read can save an item without its link.
    const byTitle = keyOf({ title: entry.title });
    if (!before.has(key) && before.has(byTitle)) key = byTitle;
    else if (!before.has(key) && soleProduct && entry.matched && (!entry.url || key === canonicalUrl(monitor.url) || !isRelated(entry.title, String(soleProduct.title ?? "")))) {
      key = keyOf(soleProduct);
    }
    if (!before.has(key) && !(entry.matched && entry.url)) continue;
    const foundCurrency = currency ?? (entry.currency?.length === 3 ? entry.currency : undefined);
    update(key, {
      ...(entry.inStock !== undefined && (entry.matched || entry.inStock !== null) ? { inStock: entry.inStock } : {}),
      ...(entry.matched ? { text: withoutLinkTargets(entry.snippet) } : {}),
      ...(entry.matched && entry.price !== null && takesPrice(key, entry.currency) ? { price: entry.price } : {}),
      // Neither one is a check that could not ask the AI, which keeps the last answer.
      ...(entry.matched ? { turnedDown: undefined } : entry.turnedDown ? { turnedDown: true } : {}),
      ...(entry.matched || entry.turnedDown ? { gone: undefined } : {}),
      ...(!before.has(key) ? { found: { title: entry.title, url: entry.url!, ...(foundCurrency ? { currency: foundCurrency } : {}) } } : {}),
    });
  }

  const gone = applyMatchConditions(currentItems({ ...monitor, freshReads: [...reads.values()] }), conditions).filter((item) => left.has(keyOf(item)));
  for (const item of gone) update(keyOf(item), { gone: true });

  const found = [...reads.values()].filter((read) => read.found);
  for (const read of found.slice(0, Math.max(0, found.length - MAX_FOUND))) reads.delete(read.key);

  const next = [...reads.values()];
  const priceChanges: PriceChange[] = [];
  const added: ExtractedItem[] = [];
  for (const item of currentItems({ ...monitor, freshReads: next })) {
    const was = before.get(keyOf(item));
    if (!was) added.push(item);
    else if (typeof was.price === "number" && typeof item.price === "number" && was.price !== item.price) {
      priceChanges.push(priceChange(String(item.title ?? ""), was.price, item.price, typeof item.currency === "string" ? item.currency : undefined));
    }
  }
  return { reads: next, priceChanges, added, gone };
}
