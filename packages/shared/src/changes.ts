import type { ExtractedItem } from "./types";

export interface PriceChange {
  title: string;
  oldPrice: number;
  newPrice: number;
  change: number;
  changePercent: number;
  /** Absent on rows from before it was recorded, and where the page's currency is unknown. */
  currency?: string;
}

export function priceChange(title: string, oldPrice: number, newPrice: number, currency?: string): PriceChange {
  const change = newPrice - oldPrice;
  return {
    title,
    oldPrice,
    newPrice,
    change,
    changePercent: oldPrice !== 0 ? Math.round((change / oldPrice) * 1000) / 10 : 0,
    ...(currency ? { currency } : {}),
  };
}

export function getItemKey(item: ExtractedItem): string {
  if (item.url) return String(item.url);
  return `${String(item.title ?? "")}-${String(item.price ?? "")}`;
}
