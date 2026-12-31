import AnthropicOriginal from "@anthropic-ai/sdk";
import { PostHog } from "posthog-node";
import { Anthropic as PostHogAnthropic } from "@posthog/ai";
import type { ExtractionSchema, ExtractedItem } from "@prowl/shared";
import { applyMatchConditions, isDocBooking, toMinorUnits } from "@prowl/shared";
import { EXTRACTOR_MODEL, SCORER_MODEL, modelSettings, type ClaudeModel } from "./model-settings.js";

// PostHog LLM observability — tracks token usage, cost, latency per generation
const posthogKey = process.env.POSTHOG_KEY;
const posthogHost = process.env.POSTHOG_HOST ?? "https://us.i.posthog.com";
const posthog = posthogKey ? new PostHog(posthogKey, { host: posthogHost }) : null;

if (posthog) {
  process.on("SIGTERM", async () => { await posthog.shutdown(); process.exit(0); });
  process.on("SIGINT", async () => { await posthog.shutdown(); process.exit(0); });
}

/** Send an error to PostHog error tracking. A no-op without POSTHOG_KEY. */
export const captureError = (error: unknown, distinctId?: string, properties?: Record<string, string>) => {
  posthog?.captureException(error, distinctId, { service: "scraper", ...properties });
};

const isTracked = () => Boolean(posthog && process.env.ANTHROPIC_API_KEY);

/**
 * PostHog fields every AI call must carry. Privacy mode sends the cost and
 * leaves out the text: prompts and pages belong to the person watching them.
 * It is set per call because @posthog/ai 7 ignores the client's own setting.
 * The user id counts a generation against whoever caused it; without one the
 * wrapper already skips creating a person. Only the wrapped client strips
 * these fields, so the plain client must not receive them.
 */
export const trackingParams = (userId?: string) =>
  isTracked() ? { posthogPrivacyMode: true, ...(userId ? { posthogDistinctId: userId } : {}) } : {};

export const getClient = (): AnthropicOriginal => {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (posthog && apiKey) {
    // Wrapped client — auto-captures $ai_generation events
    return new PostHogAnthropic({
      apiKey,
      posthog,
    }) as unknown as AnthropicOriginal;
  }
  return new AnthropicOriginal();
};

const EXTRACTION_PROMPT = `You are a web data extraction assistant. Given:
- The text content of a web page (with links as [text](url))
- A monitor name (context about what the user named this search)
- A user prompt describing what they're looking for

Your job is to extract structured data AND help the user understand what you found.

Respond with ONLY valid JSON in this exact format:
{
  "insights": {
    "understanding": "Plain English summary of what you think the user wants. Be specific.",
    "confidence": 85,
    "matchSignal": "What a successful match looks like on THIS page (e.g. 'Item appears in listing with size 8 shown as available')",
    "noMatchSignal": "What no-match / out-of-stock looks like on THIS page (e.g. 'Size 8 not listed in available sizes')",
    "notices": [
      "Any limitations, e.g. 'RAM specs not shown on listing page - only visible on individual product pages'",
      "Another notice if needed"
    ]
  },
  "fields": {
    "title": "description",
    "price": "description",
    "url": "description"
  },
  "items": [
    { "title": "...", "price": 1299, "url": "https://...", "inStock": true, ...other fields },
    ...
  ],
  "matchConditions": {
    "mustInclude": ["keyword1", "keyword2"],
    "mustExclude": ["unwanted1"],
    "priceMin": 0,
    "priceMax": 1500,
    "inStockOnly": true,
    "booking": false
  }
}

Rules for insights:
- "understanding": Restate what the user wants in your own words. Be specific about product, specs, conditions.
- "confidence": 0-100. Lower if the page doesn't contain the data needed to match (e.g. specs only on product pages, not listings). Lower if the page structure is unusual.
- "matchSignal": Describe concretely what would need to appear/change on this page for the user's criteria to be met.
- "noMatchSignal": Describe what the current "no match" state looks like.
- "notices": IMPORTANT - list anything the user should know. Examples:
  - Data that's missing from this page but would be on sub-pages (RAM, sizes, colors)
  - If the page is a listing and detailed specs require clicking through
  - If stock/availability isn't shown on this page
  - If prices might change or are regional
  - Never suggest dates or options outside what the user asked for
  - Keep each notice concise and actionable

Rules for extraction:
- IMPORTANT: Extract ALL product/listing items on the page, not just ones that match the user's criteria. Include up to 50 items.
- The user needs to see all items so they can adjust their filters. Extract every product, listing, or result card visible.
- The one exception is dates. When the user names dates, days or months and each entry is for a date (a night, session, appointment, departure), list only the entries inside the dates they named, sold-out ones included. They are waiting for those dates, not choosing from others. Days they only prefer do not narrow this. If no entry is inside those dates, list the page's entries as usual.
- Later checks read the whole page again, so matchConditions must still rule out the dates you left off. Put them in mustExclude as the page prints them and with their year, such as "May 2027". Never a bare month, which would also hit "may be limited". Leave out any month that an entry they want could also mention, such as a trip that ends in it.
- Do NOT extract page chrome like navigation links, breadcrumbs, filter buttons, ads, or pagination controls — only actual product/listing entries.
- ALWAYS include a "url" field for each item. Links appear as [text](url). If no link exists, use null.
- Keep item data concise: title, price, url, currency, inStock, and 1-2 other relevant fields
- "inStock" on every item: true if it can be bought now, false if it is sold out, unavailable, on backorder or pre-order only, null if the page does not say for that item.
- Prices MUST be the actual price shown for that specific item. Be very careful with sites like Amazon where prices are split across HTML elements.
- Price should be a number (no currency symbols). Include a separate "currency" field on every item with a price: its three-letter ISO 4217 code (e.g. "USD", "GBP", "EUR", "NZD"), never a symbol. Use null if the page does not say which currency.
- matchConditions should reflect ONLY the user's stated criteria — these are used to highlight which items match
- matchConditions.mustInclude: keywords that must appear ANYWHERE in the item
- matchConditions.mustExclude: keywords that must NOT appear anywhere
- priceMin/priceMax: price range filter
- matchConditions.inStockOnly: true only when the user asks for the item to be in stock, available or back in stock, or for a free space, such as an opening, a vacancy or a place someone else cancels. Leave it out otherwise, and when they ask whether something itself is cancelled.
- matchConditions.booking: true when what the user wants is a time or place to book, such as a night, table, seat, ticket, appointment or class. false for goods to buy, and for anything else.
- If you can't determine a field value, use null
- Do NOT wrap your response in markdown code fences - output raw JSON only`;

export async function extractWithAI(
  pageText: string,
  prompt: string,
  baseUrl?: string,
  monitorName?: string,
  userId?: string,
  model: ClaudeModel = EXTRACTOR_MODEL
): Promise<{ schema: ExtractionSchema; matches: ExtractedItem[] }> {
  const client = getClient();

  // Truncate page text if too long (keep under ~100k chars for token limits)
  const truncatedText = pageText.length > 100000 ? pageText.slice(0, 100000) + "\n...[truncated]" : pageText;

  const message = await client.messages.create({
    // As little reasoning as the model allows: on Sonnet 5 its tokens came out
    // of max_tokens and cut a big listing page's JSON off. This is a one-shot
    // JSON task.
    ...modelSettings(model),
    max_tokens: 16384,
    messages: [
      {
        role: "user",
        content: `Page URL: ${baseUrl ?? "unknown"}${monitorName ? `\nMonitor name: ${monitorName}` : ""}\n\nPage content:\n\n${truncatedText}\n\nUser is looking for: ${prompt}`,
      },
    ],
    system: EXTRACTION_PROMPT,
    ...trackingParams(userId),
  });

  if (message.stop_reason === "max_tokens") {
    throw new Error("AI output hit the token limit - page has too many items");
  }

  // Never index content[0]: block order is not guaranteed.
  const responseText = message.content
    .filter((block): block is AnthropicOriginal.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("");

  console.log("[extractor] AI response length:", responseText.length);
  if (process.env.DEBUG === "true") {
    console.log("[extractor] AI response preview:", responseText.slice(0, 300));
  }

  // Try to extract JSON from the response using multiple strategies
  const jsonString = extractJson(responseText);
  if (!jsonString) {
    if (process.env.DEBUG === "true") {
      console.error("[extractor] No JSON found in AI response:", responseText.slice(0, 1000));
    }
    throw new Error("AI returned no extractable JSON");
  }

  let raw: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(jsonString);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("AI returned invalid JSON: expected a plain object");
    }
    raw = parsed as Record<string, unknown>;
  } catch (e) {
    if ((e as Error).message.includes("AI returned invalid JSON")) throw e;
    console.warn("[extractor] JSON parse failed, attempting repair...");
    const repaired = repairJson(jsonString);
    if (repaired) {
      try {
        const parsed: unknown = JSON.parse(repaired);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          throw new Error("AI returned invalid JSON: expected a plain object");
        }
        raw = parsed as Record<string, unknown>;
        console.log("[extractor] Truncation repair succeeded");
      } catch (e2) {
        console.error("[extractor] Repair also failed:", (e2 as Error).message);
        if (process.env.DEBUG === "true") {
          console.error("[extractor] First 500 chars:", jsonString.slice(0, 500));
          console.error("[extractor] Last 200 chars:", jsonString.slice(-200));
        }
        throw new Error("AI returned invalid JSON");
      }
    } else {
      console.error("[extractor] Could not repair JSON");
      if (process.env.DEBUG === "true") {
        console.error("[extractor] First 500 chars:", jsonString.slice(0, 500));
        console.error("[extractor] Last 200 chars:", jsonString.slice(-200));
      }
      throw new Error("AI returned invalid JSON");
    }
  }

  // Normalise insights — always produce an object, even when the AI omits it
  const rawInsights = (raw.insights as Record<string, unknown>) ?? {};
  const insights = {
    understanding: String(rawInsights.understanding ?? ""),
    confidence: typeof rawInsights.confidence === "number" ? rawInsights.confidence : 50,
    matchSignal: String(rawInsights.matchSignal ?? ""),
    noMatchSignal: String(rawInsights.noMatchSignal ?? ""),
    notices: Array.isArray(rawInsights.notices)
      ? rawInsights.notices.filter((n): n is string => typeof n === "string")
      : [],
  };

  // Normalise into our expected schema shape - be lenient about what AI returns
  const asked = (raw.matchConditions as Record<string, unknown> | undefined) ?? {};
  const isDoc = baseUrl !== undefined && isDocBooking(baseUrl);
  const parsed: ExtractionSchema = {
    fields: (raw.fields as Record<string, string>) ?? {},
    items: Array.isArray(raw.items)
      ? raw.items
          .filter((i): i is ExtractedItem => i != null && typeof i === "object")
          .slice(0, 50)
          // Anything but a boolean reads as "the page does not say".
          .map((i) => ({ ...i, inStock: typeof i.inStock === "boolean" ? i.inStock : null }))
      : [],
    matchConditions: {
      ...(asked.booking === true || isDoc ? { booking: true } : {}),
      priceMax: getNumber(raw.matchConditions, "priceMax"),
      priceMin: getNumber(raw.matchConditions, "priceMin"),
      mustInclude: getStringArray(raw.matchConditions, "mustInclude"),
      mustExclude: getStringArray(raw.matchConditions, "mustExclude"),
      // Nobody watches a hut for its full nights, whether or not they said so.
      ...(asked.inStockOnly === true || isDoc ? { inStockOnly: true } : {}),
    },
    insights,
  };

  console.log("[extractor] Parsed %d items, %d fields, confidence: %d%",
    parsed.items.length, Object.keys(parsed.fields).length, insights?.confidence ?? 0);
  if (insights?.notices?.length) {
    console.log("[extractor] Notices:", insights.notices);
  }

  const matches = applyMatchConditions(parsed.items, parsed.matchConditions);
  console.log("[extractor] Found %d matches out of %d items", matches.length, parsed.items.length);

  return { schema: parsed, matches };
}

/**
 * Attempt to repair JSON with one closing brace too many, or that was
 * truncated mid-output. For the second, finds the last valid item boundary
 * and closes all open brackets, which loses whatever came after it.
 */
function repairJson(json: string): string | null {
  const oneLess = json.trimEnd().slice(0, -1);
  try {
    JSON.parse(oneLess);
    return oneLess;
  } catch {
    // Not that, so treat it as truncated
  }

  // Find the last complete object in an array (ends with })
  // Then close any open arrays and objects
  const lastCompleteObject = json.lastIndexOf("},");
  const lastCompleteObjectAlt = json.lastIndexOf("}");

  // Use whichever gives us a valid-looking cutoff
  const cutPoint = lastCompleteObject > 0 ? lastCompleteObject + 1 : lastCompleteObjectAlt;
  if (cutPoint <= 0) return null;

  let attempt = json.slice(0, cutPoint);

  // Count unclosed brackets
  let openBraces = 0;
  let openBrackets = 0;
  let inString = false;
  let escape = false;

  for (const ch of attempt) {
    if (escape) { escape = false; continue; }
    if (ch === "\\") { escape = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === "{") openBraces++;
    if (ch === "}") openBraces--;
    if (ch === "[") openBrackets++;
    if (ch === "]") openBrackets--;
  }

  // Close any open brackets/braces
  for (let i = 0; i < openBrackets; i++) attempt += "]";
  for (let i = 0; i < openBraces; i++) attempt += "}";

  return attempt;
}

/** Try multiple strategies to extract a JSON string from AI response text */
function extractJson(text: string): string | null {
  const trimmed = text.trim();

  // Strategy 1: Already valid JSON
  if (trimmed.startsWith("{")) {
    return trimmed;
  }

  // Strategy 2: Extract from markdown code fences (greedy to get the full block)
  const fenceMatch = trimmed.match(/```(?:json)?\s*\n([\s\S]*)\n\s*```/);
  if (fenceMatch?.[1]) {
    return fenceMatch[1].trim();
  }

  // Strategy 3: Find outermost { } braces
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }

  return null;
}

function getStringArray(obj: unknown, key: string): string[] | undefined {
  if (!obj || typeof obj !== "object") return undefined;
  const val = (obj as Record<string, unknown>)[key];
  if (Array.isArray(val)) return val.filter((v): v is string => typeof v === "string");
  return undefined;
}

function getNumber(obj: unknown, key: string): number | undefined {
  if (!obj || typeof obj !== "object") return undefined;
  const val = (obj as Record<string, unknown>)[key];
  if (typeof val === "number") return val;
  return undefined;
}

/** One entry the deterministic pre-filter thinks might match. */
export interface ScoreCandidate {
  title: string;
  url: string | null;
  price: number | null;
  /** The entry's own text from the page, not the whole page. */
  snippet: string;
}

export interface ScoredCandidate extends ScoreCandidate {
  /**
   * 0-100: how well this entry meets what the user actually asked for.
   * Null means the judgement did not come back — never "scored zero".
   */
  matchScore: number | null;
  /** One line the user can read to see why. */
  matchReason: string;
  /** Present only when stock was asked for. Null fields mean the text did not say. */
  stock?: {
    inStock: boolean | null;
    /** Minor units of `currency`. */
    price: number | null;
    currency: string | null;
  };
}

const SCORING_PROMPT = `You judge whether listing entries match what a user asked to be alerted about.

You get the user's request and a numbered list of entries taken from one page. Each entry is the text of a single listing — not the whole page.

Score each entry 0-100 for how well it meets the user's request:
- 90-100: meets every stated criterion, confirmed by the entry's own text.
- 70-89: meets the criteria that are visible, but the entry does not show them all.
- 40-69: plausibly related, but a stated criterion is contradicted or missing.
- 0-39: wrong item, wrong variant, or the entry is navigation/promotional rather than a listing.

Judge only against what the user asked for. A keyword appearing in the text is not a match if the entry is the wrong product, the wrong variant, out of stock when the user wants stock, or outside a stated price range. Say so in the reason.

Respond with ONLY valid JSON, no markdown fences:
{"scores": [{"index": 1, "matchScore": 95, "matchReason": "One short sentence, addressed to the user."}]}

Return one entry per input index, in any order. Keep each reason under 20 words.`;

const STOCK_PROMPT = `

Also read each entry's stock and price from its own text. Add to each entry:
- "inStock": true if it can be bought now, false if it is sold out, unavailable, or only on backorder or pre-order, null if the text does not say.
- "price": the current selling price as a plain number (e.g. 1299.99), or null if none is shown.
- "currency": the three-letter ISO 4217 code of that price (e.g. "GBP", "USD", "EUR"), never a symbol such as "£" or "$". Use null if you cannot tell which currency it is.`;

/** The reply's shape, which the API enforces. Asked for in words alone, some replies were not JSON. */
function scoreSchema(readStock: boolean) {
  const entry = {
    index: { type: "integer" },
    matchScore: { type: "integer" },
    matchReason: { type: "string" },
    ...(readStock
      ? { inStock: { type: ["boolean", "null"] }, price: { type: ["number", "null"] }, currency: { type: ["string", "null"] } }
      : {}),
  };
  return {
    type: "object",
    properties: {
      scores: { type: "array", items: { type: "object", properties: entry, required: Object.keys(entry), additionalProperties: false } },
    },
    required: ["scores"],
    additionalProperties: false,
  };
}

/**
 * Score pre-filtered entries against the user's request.
 *
 * Runs on the entries the keyword filter already picked, not the page, so it
 * costs a fraction of a full extract and sees no surrounding noise. An entry
 * the model does not come back on scores null rather than zero — callers must
 * be able to tell "judged poorly" from "not judged", or a scoring wobble
 * silences a real restock.
 */
export async function scoreCandidates(
  candidates: ScoreCandidate[],
  prompt: string,
  monitorName?: string,
  userId?: string,
  readStock = false,
  model: ClaudeModel = SCORER_MODEL
): Promise<ScoredCandidate[]> {
  if (candidates.length === 0) return [];

  const listed = candidates
    .map((candidate, i) => {
      const price = candidate.price != null ? `\nPrice: ${candidate.price}` : "";
      // Shops cut long names short, and the address then holds the only full copy.
      const path = candidate.url?.replace(/^https?:\/\/[^/]+|[?#].*$/g, "");
      const address = path && path !== "/" ? `\nAddress: ${path}` : "";
      return `[${i + 1}] ${candidate.title}${address}${price}\n${candidate.snippet}`;
    })
    .join("\n\n---\n\n");

  const client = getClient();
  const settings = modelSettings(model);
  const message = await client.messages.create({
    // As little reasoning as the model allows: it would come out of max_tokens.
    ...settings,
    output_config: { ...settings.output_config, format: { type: "json_schema", schema: scoreSchema(readStock) } },
    // 25 entries with stock, price and currency each run near 2,000 tokens,
    // and Opus thinks a little even at low effort. A cut-off answer parses as
    // nothing, and every entry then alerts unscored.
    max_tokens: 8192,
    system: readStock ? SCORING_PROMPT + STOCK_PROMPT : SCORING_PROMPT,
    ...trackingParams(userId),
    messages: [
      {
        role: "user",
        content: `${monitorName ? `Monitor name: ${monitorName}\n` : ""}User is looking for: ${prompt}\n\nEntries:\n\n${listed}`,
      },
    ],
  });

  if (message.stop_reason === "max_tokens") {
    // The cut-off JSON parses as nothing, and every entry goes back unscored.
    console.warn(`[extractor] Scoring ${candidates.length} entries hit max_tokens on ${model}`);
  }

  const responseText = message.content
    .filter((block): block is AnthropicOriginal.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("");

  const scores = new Map<number, { matchScore: number; matchReason: string; stock: ScoredCandidate["stock"] }>();
  const jsonString = extractJson(responseText);
  if (jsonString) {
    try {
      const parsed = JSON.parse(jsonString) as { scores?: unknown };
      if (Array.isArray(parsed.scores)) {
        for (const entry of parsed.scores as Record<string, unknown>[]) {
          const index = typeof entry.index === "number" ? entry.index : NaN;
          const score = typeof entry.matchScore === "number" ? entry.matchScore : NaN;
          if (!Number.isFinite(index) || !Number.isFinite(score)) continue;
          const currency = typeof entry.currency === "string" ? entry.currency.toUpperCase() : null;
          const price = typeof entry.price === "number" && currency !== null ? toMinorUnits(entry.price, currency) : null;
          if (readStock && typeof entry.price === "number" && entry.price >= 0 && price === null) {
            console.warn(`[extractor] Dropped price ${entry.price}: currency ${JSON.stringify(entry.currency ?? null)} is not an ISO 4217 code`);
          }
          scores.set(index, {
            matchScore: Math.max(0, Math.min(100, Math.round(score))),
            matchReason: typeof entry.matchReason === "string" ? entry.matchReason : "",
            stock: readStock
              ? {
                  inStock: typeof entry.inStock === "boolean" ? entry.inStock : null,
                  price,
                  currency: price === null ? null : currency,
                }
              : undefined,
          });
        }
      }
    } catch (e) {
      console.warn("[extractor] Candidate scoring returned unparseable JSON:", (e as Error).message);
    }
  } else {
    console.warn("[extractor] Candidate scoring returned no JSON");
  }

  return candidates.map((candidate, i) => {
    const scored = scores.get(i + 1);
    return {
      ...candidate,
      matchScore: scored?.matchScore ?? null,
      matchReason: scored?.matchReason ?? "",
      ...(scored?.stock ? { stock: scored.stock } : {}),
    };
  });
}
