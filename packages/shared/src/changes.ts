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

export function getItemKey(item: ExtractedItem): string {
  if (item.url) return String(item.url);
  return `${String(item.title ?? "")}-${String(item.price ?? "")}`;
}
