import type { ExtractedItem, MatchConditions } from "./types";

/**
 * The text of an item's values, for keyword matching.
 *
 * Deliberately not `JSON.stringify(item)`, which also carries the field names:
 * against that, `mustInclude: ["price"]` matched every item that had a price
 * field and `mustExclude: ["url"]` excluded the entire page. The flags are
 * left out for the same reason: "true" is not text on the page.
 */
function itemHaystack(item: ExtractedItem): string {
  const { inStock: _stock, turnedDown: _turnedDown, gone: _gone, ...text } = item;
  return Object.values(text)
    .filter((v) => v !== null && v !== undefined)
    .join(" ");
}

const withEvenSpacing = (text: string) => text.replace(/\s+/g, " ").replace(/ ?([()[\]]) ?/g, "$1");

/** Whether text has a keyword in it, in any case. One shop can print both "32GB (2x16GB)" and "32GB(2x16GB)". */
export function hasKeyword(text: string, keyword: string): boolean {
  const [inText, word] = [text.toLowerCase(), keyword.toLowerCase()];
  return inText.includes(word) || withEvenSpacing(inText).includes(withEvenSpacing(word));
}

/** One condition checked against one item, so the UI can say why it missed. */
export type MatchCheck =
  | { kind: "titleContains" | "titleExcludes" | "mustInclude" | "mustExclude"; word: string; pass: boolean }
  | { kind: "price"; min: number | undefined; max: number | undefined; price: number | undefined; pass: boolean }
  /** inStock null means the page does not show stock. It passes, and the UI says so. */
  | { kind: "stock"; inStock: boolean | null; pass: boolean };

function readPrice(item: ExtractedItem): number | undefined {
  const raw = typeof item.price === "number" ? item.price : parseFloat(String(item.price ?? ""));
  return Number.isFinite(raw) ? raw : undefined;
}

/** Every condition, in order, with whether this item passes it. */
export function explainMatch(item: ExtractedItem, conditions: MatchConditions): MatchCheck[] {
  const checks: MatchCheck[] = [];
  const title = String(item.title || "");

  for (const word of conditions.titleContains ?? []) {
    checks.push({ kind: "titleContains", word, pass: hasKeyword(title, word) });
  }
  for (const word of conditions.titleExcludes ?? []) {
    checks.push({ kind: "titleExcludes", word, pass: !hasKeyword(title, word) });
  }

  // An item with no readable price cannot be known to sit inside the range.
  // Treating "no price" as a pass is how a price filter let everything
  // through on pages where only some entries carry a price.
  const { priceMin: min, priceMax: max } = conditions;
  if (min !== undefined || max !== undefined) {
    const price = readPrice(item);
    const pass =
      price !== undefined && (max === undefined || price <= max) && (min === undefined || price >= min);
    checks.push({ kind: "price", min, max, price, pass });
  }

  if (conditions.inStockOnly) {
    const inStock = typeof item.inStock === "boolean" ? item.inStock : null;
    checks.push({ kind: "stock", inStock, pass: inStock !== false });
  }

  if (conditions.mustInclude?.length || conditions.mustExclude?.length) {
    const haystack = itemHaystack(item);
    for (const word of conditions.mustInclude ?? []) {
      checks.push({ kind: "mustInclude", word, pass: hasKeyword(haystack, word) });
    }
    for (const word of conditions.mustExclude ?? []) {
      checks.push({ kind: "mustExclude", word, pass: !hasKeyword(haystack, word) });
    }
  }

  return checks;
}

export function applyMatchConditions(
  items: ExtractedItem[],
  conditions: MatchConditions
): ExtractedItem[] {
  // A routine check's AI said no to it, or it left the page, whatever its words and price say. See currentItems.
  return items.filter((item) => item.turnedDown !== true && item.gone !== true && explainMatch(item, conditions).every((check) => check.pass));
}

/** What the app calls stock: a hut is "available", a graphics card is "in stock". */
export function stockWords(conditions: MatchConditions) {
  return conditions.booking
    ? { wanted: "Available", yes: "available now", no: "Not available", unknown: "Availability not shown", only: "Available only", soldOut: "Full or sold-out", subject: "availability", unchecked: "Availability isn't checked.", alertMe: "Alert me when it's available" }
    : { wanted: "In stock", yes: "in stock now", no: "Out of stock", unknown: "Stock not shown", only: "In stock only", soldOut: "Sold-out", subject: "stock", unchecked: "Stock isn't checked.", alertMe: "Alert me when it's back in stock" };
}

/** Page text in an alert is capped, so one long title can't swamp it. */
const NOTE_TITLE_MAX = 80;

/**
 * One line for a match alert when stock was asked for but some matches did
 * not show it. They matched because the page did not say, and the alert must
 * not let them read as in stock. Null when there is nothing to say.
 *
 * Counts only an explicit null: from the full read, or the scorer's read on
 * a quick check.
 */
export function stockNotShownNote(matches: ExtractedItem[], conditions: MatchConditions | undefined): string | null {
  if (!conditions?.inStockOnly) return null;
  const unknown = matches.filter((item) => item.inStock === null);
  if (unknown.length === 0) return null;
  const notShown = `${stockWords(conditions).unknown} on page for`;
  if (unknown.length === 1) {
    const title = String(unknown[0].title ?? "this item");
    const short = title.length > NOTE_TITLE_MAX ? `${title.slice(0, NOTE_TITLE_MAX - 1)}…` : title;
    return `${notShown} “${short}”.`;
  }
  return `${notShown} ${unknown.length} of these matches.`;
}
