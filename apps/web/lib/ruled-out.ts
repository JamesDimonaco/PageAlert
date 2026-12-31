import { explainMatch, stockWords, type ExtractedItem, type MatchCheck, type MatchConditions } from "@prowl/shared";
import { formatPrice } from "./format";

/** A row has one line for this. */
const MAX_REASONS = 2;

function wholePrice(amount: number, currency: unknown): string | null {
  return formatPrice(amount, currency)?.replace(/\.00$/, "") ?? null;
}

function reasonFor(check: MatchCheck, currency: unknown, conditions: MatchConditions): string {
  switch (check.kind) {
    case "price":
      if (check.price === undefined) return "No price shown";
      return check.max !== undefined && check.price > check.max
        ? `Over ${wholePrice(check.max, currency)}`
        : `Under ${wholePrice(check.min!, currency)}`;
    case "stock":
      return stockWords(conditions).no;
    case "titleContains":
    case "mustInclude":
      return `No “${check.word}”`;
    case "titleExcludes":
    case "mustExclude":
      return `Has “${check.word}”`;
  }
}

/** Why an item is not a match, in a few words: "Over £1,500 · Out of stock". Null when it is one. */
export function ruledOutReason(item: ExtractedItem, conditions: MatchConditions): string | null {
  const failed = explainMatch(item, conditions).filter((check) => !check.pass);
  if (failed.length === 0) {
    if (item.gone === true) return "Not there at the last check";
    return item.turnedDown === true ? "Ruled out by the AI" : null;
  }
  const reasons = new Set(failed.map((check) => reasonFor(check, item.currency, conditions)));
  return [...reasons].slice(0, MAX_REASONS).join(" · ");
}
