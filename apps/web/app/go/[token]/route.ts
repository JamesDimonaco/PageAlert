import { after } from "next/server";
import { fetchMutation, fetchQuery } from "convex/nextjs";
import { api } from "@/convex/_generated/api";
import { siteUrl } from "@/lib/site-url";

/**
 * A link in an alert. Opens the shop and records that the alert was used. The
 * click is recorded after the redirect, so it can never slow or stop it.
 */

const CHANNELS = ["email", "telegram", "discord"] as const;

/** Previews, scanners and scripts, by the words they name themselves with. Cubot makes phones. */
const BOT = /(?<!cu)bot|crawl|spider|preview|scan|fetch|python|curl|wget|http-?client|headless|externalhit|whatsapp|slack|barracuda|proofpoint|mimecast/i;

function isPerson(headers: Headers): boolean {
  const agent = headers.get("user-agent");
  const purpose = `${headers.get("sec-purpose") ?? ""} ${headers.get("purpose") ?? ""}`;
  return !!agent && !BOT.test(agent) && !/prefetch|preview/i.test(purpose);
}

/** Long enough for a slow lookup, short enough that nobody gives up on a blank page. */
const LOOKUP_TIMEOUT_MS = 3_000;

type Context = { params: Promise<{ token: string }> };

async function open(request: Request, { params }: Context, record: boolean): Promise<Response> {
  const { token } = await params;
  const query = new URL(request.url).searchParams;
  const index = query.get("item");
  const target = { token, ...(index && /^\d{1,2}$/.test(index) ? { item: Number(index) } : {}) };

  const lookup = fetchQuery(api.alertLinks.destination, target).catch((e) => {
    console.error("[go] could not look up the alert:", e);
    return null;
  });
  const url = await Promise.race([lookup, new Promise<null>((resolve) => setTimeout(resolve, LOOKUP_TIMEOUT_MS, null))]);

  const via = CHANNELS.find((c) => c === query.get("via"));
  if (record && url && via && isPerson(request.headers)) {
    after(() =>
      fetchMutation(api.alertLinks.recordClick, { ...target, via }).catch((e) =>
        console.error("[go] could not record the click:", e)
      )
    );
  }
  return new Response(null, {
    status: 302,
    headers: { location: url ?? `${siteUrl()}/dashboard`, "cache-control": "no-store", "x-robots-tag": "noindex" },
  });
}

export const GET = (request: Request, context: Context) => open(request, context, true);
export const HEAD = (request: Request, context: Context) => open(request, context, false);
