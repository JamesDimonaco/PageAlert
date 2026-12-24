/**
 * Score what a quick check reads from saved shop pages. Offline and free.
 *
 *   pnpm --filter @prowl/scraper eval:reads [--fails | --held-out]
 *
 * corpus/pages holds the text the scraper's extraction gave for each page, and
 * corpus/truth.tsv what a person reading it would say. --fails lists what the
 * working set gets wrong. The held-out shops are there to catch overfitting,
 * so --held-out prints their totals and never which page failed.
 *
 * A listing is scored on the price and currency the check reads. The rest is
 * read by the model, so a product page's price, and all stock, are scored on
 * the text it is handed: does it hold the right answer, or only another one?
 */
import fs from "node:fs";
import { gunzipSync } from "node:zlib";
import { canonicalUrl, currencyFits, findPrices, fromMinorUnits } from "@prowl/shared";
import { readPage } from "../src/routes/quick-check.js";

type Verdict = "correct" | "wrong" | "missing" | "skipped";
/** "-" when the page does not say, "?" when a person could not tell, which is not scored. */
type Stock = "in" | "out" | "-" | "?";

interface Target {
  page: string;
  /** The listing's address, or empty when the page is the product. */
  url: string;
  /** A keyword for a listing, the title for a product. */
  find: string;
  /** The price as the page prints it. */
  printed: string;
  minor: number;
  currency: string;
  stock: Stock;
}

const corpus = new URL("../corpus/", import.meta.url);
const heldOutShops = new Set(fs.readFileSync(new URL("held-out-shops.txt", corpus), "utf8").split("\n").filter(Boolean));
const targets = fs
  .readFileSync(new URL("truth.tsv", corpus), "utf8")
  .split("\n")
  .slice(1)
  .filter(Boolean)
  .map((line): Target => {
    const [page, url, find, printed, minor, currency, stock] = line.split("\t") as [string, string, string, string, string, string, Stock];
    return { page, url, find, printed, minor: Number(minor), currency, stock };
  });

const texts = new Map<string, string>();
function textOf(page: string): string {
  let text = texts.get(page);
  if (text === undefined) texts.set(page, (text = gunzipSync(fs.readFileSync(new URL(`pages/${page}.txt.gz`, corpus))).toString()));
  return text;
}

const OUT =
  /out of stock|sold out|unavailable|notify me|not available|in stock soon|coming soon|pre[- ]?order|back[- ]?order|ausverkauft|nicht (?:auf lager|verfügbar)|niet (?:op voorraad|leverbaar)|uitverkocht|rupture|agotado|sin stock|slut i lager|ej i lager|udsolgt|ukendt leveringsdato|utsolgt|vyprodáno|niedostępny|esaurito|loppu|in [\d-]+ wochen lieferbar/i;
const IN =
  /(?<!not |back )in stock(?! soon)|limited stock|available for delivery|in den warenkorb|sofort verfügbar|auf lager|sofort lieferbar|op voorraad|en stock|recíbelo|(?<!ej |slut )i lager|på lager|skladem|dostępny|\d st(?=\d)/i;
const BUY = /add to (?:cart|basket|bag|trolley)|buy now|añadir|lägg i kundvagn|læg i kurv|\bkøb\b|do koszyka|do košíku|ajouter au panier|in winkelwagen|hinzufügen/i;

/** What the text says about stock. A buy button counts only when nothing plainer does. */
function stockIn(text: string): Stock | "both" {
  const [out, inStock] = [OUT.test(text), IN.test(text)];
  if (out && inStock) return "both";
  if (out) return "out";
  return inStock || BUY.test(text) ? "in" : "-";
}

function stockVerdict(text: string | undefined, stock: Stock): Verdict {
  if (stock === "?") return "skipped";
  const read = text === undefined ? "-" : stockIn(text);
  if (read === stock) return "correct";
  return read === "-" || read === "both" ? "missing" : "wrong";
}

/** Where the text prints this price on its own, not as part of a longer number. */
function printsPrice(text: string, printed: string): boolean {
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  // A page that shows "$1,069.00" can print "$1069.00" beside it.
  return [flat(printed), printed.replace(/[\s,]/g, "")].some((form) => {
    const literal = form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![\\d.,])${literal}(?![\\d]|[.,]\\d)`).test(flat(text));
  });
}

const CURRENCY_MARKS: Record<string, RegExp> = {
  GBP: /£|GBP/, EUR: /€|EUR/, SEK: /kr|SEK|:-/i, DKK: /kr|DKK/i, NOK: /kr|NOK|,-/i, PLN: /zł|PLN/i, CZK: /Kč|CZK|,-/, INR: /₹|Rs|INR/, CHF: /CHF|Fr\./,
};

/** alone: a listing's price is read with no other beside it, or a routine check can't update the price on show. See fresh.ts. */
interface Result { target: Target; price: Verdict; alone: Verdict; currency: Verdict; stock: Verdict; read: string }

function scoreProduct(target: Target, text: string): Result {
  const { excerpt } = readPage(text, {}, target.find).product!;
  const price = printsPrice(excerpt, target.printed) ? "correct" : findPrices(excerpt).length > 0 ? "wrong" : "missing";
  return {
    target,
    price,
    alone: "skipped",
    currency: price !== "correct" ? "missing" : (CURRENCY_MARKS[target.currency] ?? /\$/).test(excerpt) ? "correct" : "missing",
    stock: stockVerdict(excerpt, target.stock),
    read: excerpt,
  };
}

function scoreListing(target: Target, text: string): Result {
  const key = canonicalUrl(target.url);
  const expected = fromMinorUnits(target.minor, target.currency);
  const find = (conditions: { priceMin?: number }) =>
    readPage(text, { mustInclude: [target.find], ...conditions }).candidates.find((c) => c.url && canonicalUrl(c.url) === key);
  // Any price limit drops an entry with no price, so ask with one that every price passes.
  const priced = find({ priceMin: 0.01 });
  const candidate = priced ?? find({});
  const shown = readPage(text, {}).entryPrices.find((entry) => canonicalUrl(entry.url) === key);
  const shownWrong = shown?.prices.length === 1 && shown.prices[0] !== expected;
  const price = shownWrong || (priced && priced.price !== expected) ? "wrong" : priced ? "correct" : "missing";
  return {
    target,
    price,
    alone: shown?.prices.length !== 1 ? "missing" : shownWrong ? "wrong" : "correct",
    currency: !shown?.currency ? "missing" : currencyFits(shown.currency, target.currency) ? "correct" : "wrong",
    stock: stockVerdict(candidate?.snippet, target.stock),
    read: `${priced?.price ?? null} of ${JSON.stringify(shown?.prices ?? [])} | ${candidate?.snippet ?? "not found"}`,
  };
}

const heldOut = process.argv.includes("--held-out");
const results = targets
  .filter((target) => heldOutShops.has(target.page.split("-")[0]!) === heldOut)
  .map((target) => (target.url ? scoreListing : scoreProduct)(target, textOf(target.page)));

console.log(`${heldOut ? "held-out" : "working"} set: ${new Set(results.map((r) => r.target.page)).size} pages, ${results.length} products`);
for (const kind of ["listings", "product pages", "all"] as const) {
  const rows = results.filter((r) => kind === "all" || (kind === "listings") === Boolean(r.target.url));
  const line = (["price", "alone", "currency", "stock"] as const).map((field) => {
    const count = (verdict: Verdict) => rows.filter((r) => r[field] === verdict).length;
    return `${field} ${count("correct")} correct, ${count("wrong")} wrong, ${count("missing")} missing`;
  });
  console.log(`${kind.padEnd(14)}${line.join(" | ")}`);
}

if (process.argv.includes("--fails") && !heldOut) {
  for (const { target, price, currency, stock, read } of results) {
    if (price === "correct" && currency === "correct" && (stock === "correct" || stock === "skipped")) continue;
    console.log(`\n${target.page} ${target.url || target.find}\n  want ${target.printed} ${target.currency} ${target.stock}: price ${price}, currency ${currency}, stock ${stock}\n  ${read.slice(0, 900)}`);
  }
}
