import { canonicalUrl, getItemKey, itemIdentity, type ExtractedItem } from "@prowl/shared";

/**
 * Whether the user dismissed an item. Checks both forms of every stored key,
 * as the scheduler does: keys are canonical now, and older ones are raw links.
 */
export function hiddenItems(blacklist: string[]): (item: ExtractedItem) => boolean {
  const keys = new Set(blacklist.flatMap((key) => [key, canonicalUrl(key)]));
  return (item) => keys.has(getItemKey(item)) || keys.has(itemIdentity(item));
}
