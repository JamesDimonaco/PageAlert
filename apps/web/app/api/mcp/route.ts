import { after } from "next/server";
import { createMcpHandler } from "mcp-handler";
import type { McpServer } from "@modelcontextprotocol/server";
import { ConvexHttpClient } from "convex/browser";
import { ConvexError } from "convex/values";
import { z } from "zod";
import {
  DEFAULT_AGENT_MATCHES,
  MAX_AGENT_MATCHES,
  SEARCH_REGIONS,
  formatToolResult,
  isUnreadableScan,
  productItem,
  toAgentItem,
  toAgentNotices,
} from "@prowl/shared";
import { api } from "@/convex/_generated/api";
import type { ToolError } from "@/convex/mcp";
import { isBlockedError, isProxyFirstHost } from "@/convex/shared";
import { extractPage, urlRejection, type ExtractResponse } from "@/lib/scraper-server";
import { logger } from "@/lib/server-logger";
import { siteUrl } from "@/lib/site-url";

// A first scan (scrape, AI extract, then scoring its matches) takes about 25-40s.
export const maxDuration = 120;
/**
 * create_monitor has already inserted the monitor when the scan starts, and a
 * function killed at maxDuration would leave it in "scanning" with no check
 * until scheduler.releaseStuckScans takes it back after STUCK_SCAN_MS. This
 * leaves room for the saves either side.
 */
const FIRST_SCAN_TIMEOUT_MS = 80_000;
/** preview_page's direct read and proxy read together, inside maxDuration. */
const PREVIEW_BUDGET_MS = 110_000;
/**
 * With less time left, a proxy read would likely be cut off, so the user's
 * daily proxy preview is not spent on it. A proxy fetch plus the AI extract
 * often runs 30-45s.
 */
const MIN_PROXY_READ_MS = 50_000;

const SITE_URL = "https://pagealert.io";
/** Matches shown from a scan. The dashboard has the rest. */
const MAX_SCAN_MATCHES = 20;

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

function ok(data: unknown): ToolResult {
  return { content: [{ type: "text", text: formatToolResult(data) }] };
}

/** Every tool fails the same way, so an agent can act on the code. See ToolError. */
function fail(error: ToolError): ToolResult {
  return { isError: true, content: [{ type: "text", text: JSON.stringify(error) }] };
}

/** Convex keeps a ConvexError's data and hides every other error in prod. */
function convexFailure(e: unknown): ToolError {
  if (e instanceof ConvexError && typeof e.data === "object" && e.data !== null) return e.data as ToolError;
  if (e instanceof ConvexError) return { code: "failed", message: String(e.data), retry: false };
  return { code: "failed", message: "Something went wrong on our side. Try again shortly.", retry: true };
}

function invalidUrl(message: string): ToolError {
  return { code: "invalid_url", message, retry: false };
}

function scanSummary(data: ExtractResponse, pageUrl: string) {
  const totalItems = data.totalItems ?? data.schema?.items?.length ?? 0;
  return {
    readable: !isUnreadableScan({ confidence: data.schema?.insights?.confidence, totalItems }),
    totalItems,
    // The page's own product, when it is a product page, so an agent can read
    // its price and stock without parsing the notices.
    product: toAgentItem(productItem(data.schema, pageUrl)),
    matches: (data.matches ?? [])
      .slice(0, MAX_SCAN_MATCHES)
      .map(toAgentItem)
      .filter((item) => item !== null),
    notices: toAgentNotices(data.schema?.insights?.notices),
  };
}

const intervals = z.enum(["5m", "15m", "30m", "1h", "6h", "24h"]);
const monitorId = z.string().describe("The id from list_monitors or create_monitor.");
const folderId = z.string().describe("A folder id from create_folder.");
const region = z.enum(SEARCH_REGIONS.map((r) => r.code) as [string, ...string[]]);
const alertOn = z
  .object({
    backInStock: z.boolean().optional().describe("Alert when the product goes from out of stock to in stock."),
    priceDrop: z.boolean().optional().describe("Alert on any price drop. Not with priceBelow."),
    priceBelow: z
      .object({
        amount: z.number().int().positive().describe("In minor units: 9500 for NZ$95.00."),
        currency: z.string().length(3).describe("ISO 4217 code, e.g. NZD."),
      })
      .optional()
      .describe("Alert when the price falls below this target. Not with priceDrop."),
  })
  .describe(
    "Stock and price alerts. They run only on a product page; on a listing the result says so. " +
      "Refused on a price comparison page: put the target in the prompt there. Send {} to turn them off."
  );
const url = z.string().max(2048).describe("The full http(s) URL of the page to watch.");
const prompt = z
  .string()
  .min(1)
  .max(2000)
  .describe("What to look for on the page, in plain words, e.g. 'any hut booking in February under $100'.");

/** What saveScanError will have done with the monitor, in words for the agent. */
function afterFailedScan(error: string) {
  return isBlockedError(error)
    ? { status: "retrying", next: "The site blocked the first scan. The monitor is kept and will retry through a proxy." }
    : { status: "error", next: "The first scan failed. The user can fix the monitor or retry it from the dashboard." };
}

// What an AI app may do without asking the user. Claude and ChatGPT need all
// three on every tool before they list the server in their directories.
const READS = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
/** Takes any URL or searches the web, and spends an allowance or adds a monitor. */
const ADDS = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };
/** Overwrites or deletes something the user saved. */
const CHANGES = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

function registerTools(server: McpServer, convex: ConvexHttpClient, apiKey: string, userId: string) {
  server.registerTool(
    "preview_page",
    {
      title: "Preview a page",
      description:
        "Read a page once and show what PageAlert would match on it for this prompt. Saves nothing. " +
        "Counts as one of the user's daily scans, as a rescan in the web app does. " +
        "Use it to check a page is readable and the prompt picks out the right items before creating a monitor. " +
        "product is the page's own product on a product page, else null. Prices are in minor units of currency; " +
        "priceText is a price as the page wrote it, when it could not be read. " +
        "If the site blocks the read, it tries once through a proxy, up to 5 times a day per user, " +
        "while the service's hourly proxy allowance lasts.",
      inputSchema: z.object({ url, prompt }),
      annotations: ADDS,
    },
    async (args) => {
      const rejection = await urlRejection(args.url);
      if (rejection) return fail(invalidUrl(rejection));
      try {
        await convex.mutation(api.mcp.consumeScan, { apiKey });
      } catch (e) {
        return fail(convexFailure(e));
      }
      const deadline = Date.now() + PREVIEW_BUDGET_MS;
      // A proxy-first site's direct read comes back empty, often without an
      // error, so it goes straight to the proxy.
      const proxyFirst = isProxyFirstHost(args.url);
      let outcome = proxyFirst
        ? ({ ok: false, error: "This site only answers through a proxy" } as const)
        : await extractPage({ url: args.url, prompt: args.prompt, userId }, PREVIEW_BUDGET_MS);
      let usedProxy = false;
      if (!outcome.ok && (proxyFirst || isBlockedError(outcome.error))) {
        if (deadline - Date.now() < MIN_PROXY_READ_MS) {
          return fail({ code: "blocked", message: `${outcome.error}. There was no time left to try the proxy.`, retry: true });
        }
        let claim;
        try {
          claim = await convex.mutation(api.mcp.claimPreviewProxy, { apiKey });
        } catch (e) {
          return fail(convexFailure(e));
        }
        if (!claim.granted) {
          return fail({
            code: "blocked",
            message: `${outcome.error}. ${claim.reason} A monitor on this page would still retry through the proxy.`,
            // Both reasons pass with time: the daily allowance, and the hourly one.
            retry: true,
          });
        }
        usedProxy = true;
        outcome = await extractPage({ url: args.url, prompt: args.prompt, userId, useProxy: true }, deadline - Date.now());
      }
      if (!outcome.ok) {
        return fail(
          isBlockedError(outcome.error)
            ? { code: "blocked", message: `${outcome.error}, even through the proxy.`, retry: false }
            // A retry after a proxy read would spend another of the day's 5.
            : { code: "failed", message: outcome.error, retry: !usedProxy }
        );
      }
      return ok(scanSummary(outcome.data, args.url));
    }
  );

  server.registerTool(
    "create_monitor",
    {
      title: "Create a monitor",
      description:
        "Start watching a page. PageAlert checks it on a schedule and alerts the user by their usual channels " +
        "(email, Telegram, push) when something matching the prompt appears. Runs the first scan " +
        "before returning, which takes up to a minute and counts as one of the user's daily scans. " +
        "The user's plan limits how many monitors they can " +
        "have and how often they are checked; a faster interval than the plan allows is lowered to the fastest it does.",
      inputSchema: z.object({
        url,
        prompt,
        name: z.string().min(1).max(200).describe("A short name the user will recognise in alerts."),
        checkInterval: intervals.optional().describe("How often to check. Defaults to 1h, or 6h on the free plan."),
        alertOn: alertOn.optional().describe("Stock and price alerts. Left out, the first scan of a product page sets them from the prompt."),
        folderId: folderId.optional(),
      }),
      annotations: ADDS,
    },
    async (args) => {
      const rejection = await urlRejection(args.url);
      if (rejection) return fail(invalidUrl(rejection));

      let monitorId;
      try {
        monitorId = await convex.mutation(api.mcp.createMonitor, { apiKey, ...args });
      } catch (e) {
        return fail(convexFailure(e));
      }
      const dashboardUrl = `${SITE_URL}/dashboard/monitors/${monitorId}`;

      // A failed claim only costs the proxy: the direct scan still runs.
      const proxyUrl = await convex.mutation(api.mcp.claimFirstScanProxy, { apiKey, id: monitorId }).catch(() => null);
      const outcome = await extractPage(
        { url: args.url, prompt: args.prompt, name: args.name, userId, ...(proxyUrl ? { useProxy: true } : {}) },
        FIRST_SCAN_TIMEOUT_MS
      );
      try {
        if (!outcome.ok) {
          await convex.mutation(api.mcp.saveScanError, { apiKey, id: monitorId, error: outcome.error });
          const { status, next } = afterFailedScan(outcome.error);
          return ok({ monitorId, dashboardUrl, status, firstScan: { error: outcome.error, next } });
        }

        const summary = scanSummary(outcome.data, args.url);
        if (!summary.readable) {
          const reason = summary.notices[0] ?? "Page appears inaccessible - no data could be extracted";
          await convex.mutation(api.mcp.saveScanError, { apiKey, id: monitorId, error: reason });
          const { status, next } = afterFailedScan(reason);
          return ok({ monitorId, dashboardUrl, status, firstScan: { ...summary, next } });
        }

        const { note } = await convex.mutation(api.mcp.saveScanResult, {
          apiKey,
          id: monitorId,
          schema: outcome.data.schema,
          matches: outcome.data.matches ?? [],
          contentFingerprint: outcome.data.contentHash,
        });
        return ok({ monitorId, dashboardUrl, status: "active", firstScan: summary, ...(note ? { note } : {}) });
      } catch (e) {
        // Get it out of "scanning" now, not when the stuck-scan release runs.
        await convex
          .mutation(api.mcp.saveScanError, { apiKey, id: monitorId, error: "Saving the first scan failed" })
          .catch(() => {});
        const { message } = convexFailure(e);
        return fail({
          code: "failed",
          message: `The monitor was created (${dashboardUrl}) but saving its first scan failed: ${message}`,
          retry: false,
        });
      }
    }
  );

  server.registerTool(
    "list_monitors",
    {
      title: "List monitors",
      description:
        "The user's monitors, newest first, up to 50, each with its prompt, alerts and shop. productId is set on " +
        "a product's shop pages: pass it to get_product. neverSucceeded means PageAlert has never read the page " +
        "successfully, which usually means the monitor needs fixing.",
      inputSchema: z.object({}),
      annotations: READS,
    },
    async () => {
      try {
        return ok(await convex.query(api.mcp.listMonitors, { apiKey }));
      } catch (e) {
        return fail(convexFailure(e));
      }
    }
  );

  server.registerTool(
    "get_matches",
    {
      title: "Get matches",
      description:
        "The most recent items that matched a monitor's prompt, newest first, with when each matched. " +
        "Prices are in minor units of currency; priceText is a price as the page wrote it, when it could not be read.",
      inputSchema: z.object({
        monitorId,
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_AGENT_MATCHES)
          .optional()
          .describe(`How many to return. Defaults to ${DEFAULT_AGENT_MATCHES}.`),
      }),
      annotations: READS,
    },
    async (args) => {
      try {
        return ok(await convex.query(api.mcp.getMatches, { apiKey, ...args }));
      } catch (e) {
        return fail(convexFailure(e));
      }
    }
  );

  server.registerTool(
    "get_recent_matches",
    {
      title: "Get recent matches",
      description:
        "New matches across all the user's monitors since a time, newest first, each with its monitor's id " +
        "and name and when it matched. Reads up to the 20 monitors that matched most recently. Use it to " +
        "list new items on monitors. A product's listings are not included: they alert on stock and price only. " +
        "For every alert the user got, products and errors included, use get_recent_alerts.",
      inputSchema: z.object({
        since: z.string().describe("ISO 8601 time, e.g. 2026-11-13T00:00:00Z."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_AGENT_MATCHES)
          .optional()
          .describe(`How many to return. Defaults to ${DEFAULT_AGENT_MATCHES}.`),
      }),
      annotations: READS,
    },
    async (args) => {
      try {
        return ok(await convex.query(api.mcp.getRecentMatches, { apiKey, ...args }));
      } catch (e) {
        return fail(convexFailure(e));
      }
    }
  );

  server.registerTool(
    "get_recent_alerts",
    {
      title: "Get recent alerts",
      description:
        "Every alert in the user's in-app list since a time, newest first: new matches, a product back in stock or " +
        "moving in price, and pages that stopped working. Each has its title and message as the user saw them, " +
        "its monitorId, and its productId when the monitor is a product's shop page. Use it to answer " +
        "'what's new?' in one call. A user with every channel off has none. A repeat error within a week is listed " +
          "but was not sent to their other channels.",
      inputSchema: z.object({
        since: z.string().describe("ISO 8601 time, e.g. 2026-11-13T00:00:00Z."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_AGENT_MATCHES)
          .optional()
          .describe(`How many to return. Defaults to ${DEFAULT_AGENT_MATCHES}.`),
      }),
      annotations: READS,
    },
    async (args) => {
      try {
        return ok(await convex.query(api.mcp.getRecentAlerts, { apiKey, ...args }));
      } catch (e) {
        return fail(convexFailure(e));
      }
    }
  );

  server.registerTool(
    "update_monitor",
    {
      title: "Update a monitor",
      description:
        "Change a monitor's name, prompt, check interval or stock and price alerts, or pause and resume it. " +
        "Send only what changes. The URL can't change: delete the monitor and create a new one. " +
        "A new prompt takes effect at the next full read of the page, as in the web app. " +
        "A faster interval than the plan allows is lowered to the fastest it does. Returns the monitor as saved.",
      inputSchema: z.object({
        monitorId,
        name: z.string().min(1).max(200).optional(),
        prompt: prompt.optional(),
        checkInterval: intervals.optional(),
        alertOn: alertOn.optional(),
        paused: z.boolean().optional().describe("true pauses checks and alerts; false resumes them."),
        folderId: folderId.nullable().optional().describe("A folder id from create_folder, or null to take it out of its folder."),
        url: z.string().optional().describe("Not allowed. Present only so the refusal can say why."),
      }),
      annotations: { ...CHANGES, idempotentHint: true },
    },
    async (args) => {
      try {
        return ok(await convex.mutation(api.mcp.updateMonitor, { apiKey, ...args }));
      } catch (e) {
        return fail(convexFailure(e));
      }
    }
  );

  server.registerTool(
    "find_product",
    {
      title: "Find a product",
      description:
        "Search shops in one country for a product by name. Returns up to 8 shop pages, each labelled same, " +
        "similar or accessory. Counts against the user's " +
        "daily searches, as in the web app; a search that fails or finds nothing is not counted. " +
        "No prices or stock: search results get them wrong. get_product has each page's own once it is read, " +
        "within a minute of create_product. Price comparison and deal sites, duty-free shops and articles are left out. " +
        "Pass the pages you pick to create_product.",
      inputSchema: z.object({
        query: z.string().min(2).max(200).describe("The product's name, e.g. 'Sony WH-1000XM5'."),
        region: region.describe("Country to search in."),
      }),
      annotations: ADDS,
    },
    async (args) => {
      try {
        return ok(await convex.action(api.mcp.findProduct, { apiKey, ...args }));
      } catch (e) {
        return fail(convexFailure(e));
      }
    }
  );

  server.registerTool(
    "create_product",
    {
      title: "Create a product",
      description:
        "Watch one product across several shop pages, with one set of stock and price alerts. A product " +
        "alerts only on stock and price, never on other items on its pages. Each page becomes a monitor " +
        "and is first read on the server within a minute. Counts against the plan's monitor limits. " +
        "Shops' own product pages only: a price comparison site or an article is refused. " +
        "To watch a comparison page, use create_monitor with a prompt.",
      inputSchema: z.object({
        title: z.string().min(1).max(200).describe("The product's name, used to find it on each page."),
        region: region.describe("The country the shops are in."),
        urls: z.array(url).min(1).max(8).describe("Shop pages for this product, e.g. from find_product."),
        alertOn: alertOn.describe("What to alert on. At least one of backInStock, priceDrop or priceBelow."),
        checkInterval: intervals.optional().describe("How often to check. Defaults to 1h, or 6h on the free plan."),
        folderId: folderId.optional(),
      }),
      annotations: ADDS,
    },
    async (args) => {
      const rejections = await Promise.all(args.urls.map(urlRejection));
      const bad = rejections.findIndex((r) => r !== null);
      if (bad !== -1) return fail(invalidUrl(`${args.urls[bad]}: ${rejections[bad]}`));
      try {
        return ok(await convex.mutation(api.mcp.createProduct, { apiKey, ...args }));
      } catch (e) {
        return fail(convexFailure(e));
      }
    }
  );

  server.registerTool(
    "get_product",
    {
      title: "Get a product",
      description:
        "A product's alerts and, for each shop page it watches, the price and stock PageAlert last read and when. " +
        "summary counts the pages being read without error (working) and those in stock, and gives the cheapest " +
        "in-stock price. A page in error or paused is left out of it, as its last reading is stale. " +
        "Each page's priceHistory gives its lowest and highest price over the last 30 and 90 days, and since " +
        "when PageAlert has its prices: a range covers only that time. " +
        "Prices are in minor units. null means not read yet, or the page did not show it.",
      inputSchema: z.object({ productId: z.string().describe("The productId from create_product or list_monitors.") }),
      annotations: READS,
    },
    async (args) => {
      try {
        return ok(await convex.query(api.mcp.getProduct, { apiKey, ...args }));
      } catch (e) {
        return fail(convexFailure(e));
      }
    }
  );

  server.registerTool(
    "update_product",
    {
      title: "Update a product",
      description:
        "Change a product's stock and price alerts or check interval on all its shop pages, pause or resume it, " +
        "file it in a folder, or add and remove shop pages. Send only the fields that change. Added pages count against the " +
        "plan's monitor limits and are first read within a minute. A faster interval than the plan allows is " +
        "lowered to the fastest it does. Returns the product as get_product does.",
      inputSchema: z.object({
        productId: z.string().describe("The productId from create_product or list_monitors."),
        checkInterval: intervals.optional(),
        alertOn: alertOn
          .describe(
            "Stock and price alerts for every shop page. Replaces the product's alerts, so include the ones to keep. " +
              "A product needs at least one: to stop alerts, pause it."
          )
          .optional(),
        paused: z.boolean().optional().describe("true pauses checks and alerts on every page; false resumes them."),
        folderId: folderId.nullable().optional().describe("A folder id from create_folder, or null to take it out of its folder."),
        addUrls: z.array(url).max(8).optional().describe("Shop pages to add. One already in the product is left as it is."),
        removeMonitorIds: z.array(z.string()).max(24).optional().describe("Listings to stop watching, by monitorId from get_product."),
      }),
      annotations: { ...CHANGES, openWorldHint: true, idempotentHint: true },
    },
    async (args) => {
      const rejections = await Promise.all((args.addUrls ?? []).map(urlRejection));
      const bad = rejections.findIndex((r) => r !== null);
      if (bad !== -1) return fail(invalidUrl(`${args.addUrls![bad]}: ${rejections[bad]}`));
      try {
        return ok(await convex.mutation(api.mcp.updateProduct, { apiKey, ...args }));
      } catch (e) {
        return fail(convexFailure(e));
      }
    }
  );

  server.registerTool(
    "create_folder",
    {
      title: "Create a folder",
      description:
        "A named folder, such as 'PC build', to file monitors and products under on the user's dashboard. " +
        "If the user already has a folder with this name, returns that one. Pass its id as folderId to " +
        "create_monitor, create_product, update_monitor or update_product. A folder holds no settings.",
      inputSchema: z.object({ name: z.string().min(1).max(100) }),
      annotations: { ...ADDS, openWorldHint: false, idempotentHint: true },
    },
    async (args) => {
      try {
        return ok(await convex.mutation(api.mcp.createFolder, { apiKey, ...args }));
      } catch (e) {
        return fail(convexFailure(e));
      }
    }
  );

  server.registerTool(
    "delete_monitor",
    {
      title: "Delete a monitor",
      description: "Delete a monitor and its history for good. It can't be undone, so confirm with the user first.",
      inputSchema: z.object({ monitorId }),
      annotations: CHANGES,
    },
    async (args) => {
      try {
        return ok(await convex.mutation(api.mcp.deleteMonitor, { apiKey, ...args }));
      } catch (e) {
        return fail(convexFailure(e));
      }
    }
  );
}

function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  const match = header?.match(/^Bearer\s+(\S+)$/i);
  return match?.[1] ?? null;
}

async function handler(request: Request): Promise<Response> {
  // Per request: a ConvexHttpClient runs its mutations one at a time, so a
  // shared one would queue every agent on this instance behind each other.
  const convex = new ConvexHttpClient(process.env.NEXT_PUBLIC_CONVEX_URL!);
  const apiKey = bearerToken(request);
  const owner = apiKey ? await convex.mutation(api.apiKeys.verify, { key: apiKey }) : null;
  if (!apiKey || !owner) {
    // The Claude and ChatGPT apps start their sign-in from this header. It
    // has to come on a 401.
    const metadata = `${siteUrl()}/.well-known/oauth-protected-resource/api/mcp`;
    return Response.json(
      {
        error:
          "Sign in through your AI app, or send a PageAlert API key as 'Authorization: Bearer pa_live_…'. " +
          "Settings → Connect AI has both.",
      },
      { status: 401, headers: { "WWW-Authenticate": `Bearer realm="pagealert", resource_metadata="${metadata}"` } }
    );
  }

  // Null for a body that is not JSON, which the handler below answers.
  const body: unknown = await request.clone().json().catch(() => null);
  const calls: unknown[] = Array.isArray(body) ? body : [body];
  const usesTool = calls.some((c) => (c as { method?: unknown } | null)?.method === "tools/call");
  const allowed = await convex
    .mutation(api.apiKeys.countCalls, { key: apiKey, calls: calls.length, usesTool })
    .catch((e: unknown) => {
      logger.warn("mcp: call not counted", { userId: owner.userId, error: String(e) });
      return true;
    });
  if (!allowed) {
    return Response.json(
      { error: "Too many calls to PageAlert. Wait a minute, then carry on." },
      { status: 429, headers: { "Retry-After": "60" } }
    );
  }

  const response = await createMcpHandler((server) => registerTools(server, convex, apiKey, owner.userId), {
    serverInfo: { name: "pagealert", version: "1.0.0" },
    onEvent: (event) => {
      if (event.type === "ERROR") {
        logger.error("mcp: error", {
          userId: owner.userId,
          error: event.error instanceof Error ? event.error.message : event.error,
          context: event.context,
        });
      }
    },
  })(request);
  after(() => logger.flush());
  return response;
}

export { handler as GET, handler as POST, handler as DELETE };
