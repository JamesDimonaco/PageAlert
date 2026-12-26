import { generateProtectedResourceMetadata, metadataCorsOptionsRequestHandler } from "mcp-handler";
import { siteUrl } from "@/lib/site-url";

/**
 * Tells an AI app where to sign a user in for /api/mcp (RFC 9728). The resource
 * has to equal the URL the user pasted, and the issuer has to equal the one
 * Better Auth publishes, which is its base URL.
 */
export function GET(): Response {
  return Response.json(
    generateProtectedResourceMetadata({
      resourceUrl: `${siteUrl()}/api/mcp`,
      authServerUrls: [`${siteUrl()}/api/auth`],
      additionalMetadata: { scopes_supported: ["offline_access"], bearer_methods_supported: ["header"] },
    }),
    { headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "max-age=3600" } }
  );
}

export const OPTIONS = metadataCorsOptionsRequestHandler();
