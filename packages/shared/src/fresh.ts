import type { PriceChange } from "./changes";
import { fromMinorUnits } from "./money";
import { productItem } from "./product";
import { withoutLinkTargets, type EntryPrices } from "./segment";
import type { ExtractedItem } from "./types";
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
  inStock?: boolean | null;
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
  /** Absent when stock was not read, null when the page did not say. */
  inStock?: boolean | null;
  currency?: string | null;
}

interface MonitorItems {
  schema?: unknown;
  url: string;
  freshReads?: FreshRead[];
  /** A product monitor's own reading, in minor units. */
  lastSeen?: { inStock?: boolean; price?: number; currency?: string };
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

/** The page's items as last seen: the full read, brought up to date by the checks since. */
export function currentItems(monitor: MonitorItems): ExtractedItem[] {
  const items = schemaItems(monitor.schema);
  const reads = new Map((monitor.freshReads ?? []).map((read) => [read.key, read]));
  const product = productItem(monitor.schema, monitor.url);
  const { lastSeen } = monitor;
  const productPrice =
    lastSeen?.price !== undefined && lastSeen.currency ? fromMinorUnits(lastSeen.price, lastSeen.currency) : null;

  const apply = (item: ExtractedItem, read: FreshRead | undefined): ExtractedItem => ({
    ...item,
    ...(read?.price !== undefined ? { price: read.price } : {}),
    ...(read?.inStock !== undefined ? { inStock: read.inStock } : {}),
    ...(read?.text !== undefined ? { pageText: read.text } : {}),
  });

  const known = items.map((item) => {
    const fresh = apply(item, reads.get(keyOf(item)));
    if (item !== product) return fresh;
    return {
      ...fresh,
      ...(productPrice !== null ? { price: productPrice, currency: lastSeen!.currency! } : {}),
      ...(lastSeen?.inStock !== undefined ? { inStock: lastSeen.inStock } : {}),
    };
  });
  const found = [...reads.values()].flatMap((read) => (read.found ? [apply({ ...read.found } as ExtractedItem, read)] : []));
  return [...known, ...found];
}

/**
 * Add one routine check to what is known, and say what it changed.
 *
 * An alerted entry takes the price in its alert. Any other listing changes
 * price only when its entry no longer shows the known price and shows exactly
 * one other: with several, one may be a monthly payment or a struck-out price.
 */
export function readFresh(
  monitor: MonitorItems,
  check: { entries: EntryPrices[]; judged: JudgedEntry[] }
): { reads: FreshRead[]; priceChanges: PriceChange[]; added: ExtractedItem[] } {
  const reads = new Map((monitor.freshReads ?? []).map((read) => [read.key, read]));
  const before = new Map(currentItems(monitor).map((item) => [keyOf(item), item]));
  const update = (key: string, fields: Partial<FreshRead>) => reads.set(key, { ...reads.get(key), ...fields, key });

  for (const { url, prices } of check.entries) {
    const key = canonicalUrl(url);
    const item = before.get(key);
    if (item && prices.length === 1 && prices[0] !== item.price) update(key, { price: prices[0]! });
  }

  // A page whose one item is the page itself: whatever matched there is that
  // product, even when its price sits under some other link.
  const items = schemaItems(monitor.schema);
  const product = productItem(monitor.schema, monitor.url);
  const soleProduct =
    product && items.length === 1 && (!product.url || canonicalUrl(String(product.url)) === canonicalUrl(monitor.url)) ? product : null;

  const currency = listingCurrency(monitor.schema);
  for (const entry of check.judged) {
    const own = keyOf(entry);
    const key = !before.has(own) && soleProduct && entry.matched ? keyOf(soleProduct) : own;
    if (!before.has(key) && !(entry.matched && entry.url)) continue;
    update(key, {
      ...(entry.inStock !== undefined && (entry.matched || entry.inStock !== null) ? { inStock: entry.inStock } : {}),
      ...(entry.matched ? { text: withoutLinkTargets(entry.snippet), ...(entry.price !== null ? { price: entry.price } : {}) } : {}),
      ...(!before.has(key) ? { found: foundListing(entry, entry.currency ?? currency) } : {}),
    });
  }

  const found = [...reads.values()].filter((read) => read.found);
  for (const read of found.slice(0, Math.max(0, found.length - MAX_FOUND))) reads.delete(read.key);

  const next = [...reads.values()];
  const priceChanges: PriceChange[] = [];
  const added: ExtractedItem[] = [];
  for (const item of currentItems({ ...monitor, freshReads: next })) {
    const was = before.get(keyOf(item));
    if (!was) added.push(item);
    else if (typeof was.price === "number" && typeof item.price === "number" && was.price !== item.price) {
      const change = item.price - was.price;
      priceChanges.push({
        title: String(item.title ?? ""),
        oldPrice: was.price,
        newPrice: item.price,
        change,
        changePercent: was.price !== 0 ? Math.round((change / was.price) * 1000) / 10 : 0,
        ...(typeof item.currency === "string" ? { currency: item.currency } : {}),
      });
    }
  }
  return { reads: next, priceChanges, added };
}

function foundListing(entry: JudgedEntry, currency: string | undefined): FreshRead["found"] {
  return { title: entry.title, url: entry.url!, ...(currency ? { currency } : {}) };
}
