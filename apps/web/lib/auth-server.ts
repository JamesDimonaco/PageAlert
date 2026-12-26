import { convexBetterAuthNextJs } from "@convex-dev/better-auth/nextjs";
import { SITE_KEY_HEADER, VISITOR_HEADER } from "@/convex/shared";

const auth = convexBetterAuthNextJs({
  convexUrl: process.env.NEXT_PUBLIC_CONVEX_URL!,
  convexSiteUrl: process.env.NEXT_PUBLIC_CONVEX_SITE_URL!,
});

export const { isAuthenticated, getToken } = auth;

/**
 * Passes auth requests on to Convex. A POST carries the visitor's address for
 * the login limits (convex/rateLimits.ts). It comes from x-real-ip, which
 * Vercel sets itself and a browser cannot change.
 */
export const handler = {
  GET: auth.handler.GET,
  POST: async (request: Request) => {
    const headers = new Headers(request.headers);
    headers.set(VISITOR_HEADER, request.headers.get("x-real-ip") ?? "unknown");
    headers.set(SITE_KEY_HEADER, process.env.SCRAPER_API_KEY ?? "");
    return auth.handler.POST(new Request(request.url, { method: "POST", headers, body: await request.arrayBuffer() }));
  },
};

/** The signed-in user's id (the JWT subject), or null. Not a replacement for isAuthenticated. */
export async function getUserId(): Promise<string | null> {
  const token = await getToken();
  const payload = token?.split(".")[1];
  if (!payload) return null;
  try {
    const { sub } = JSON.parse(Buffer.from(payload, "base64url").toString()) as { sub?: unknown };
    return typeof sub === "string" ? sub : null;
  } catch {
    return null;
  }
}
