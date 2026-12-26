import { afterEach, expect, test, vi } from "vitest";
import { GET } from "@/app/.well-known/oauth-protected-resource/[[...path]]/route";
import { POST } from "@/app/api/mcp/route";

afterEach(() => vi.unstubAllEnvs());

/** A caller can put any host here, and the answer tells an AI app where to send the user's password. */
const SPOOFED = { "x-forwarded-host": "evil.example", "x-forwarded-proto": "https" };

test("sign-in details name our own site, whatever host the request claims", async () => {
  vi.stubEnv("SITE_URL", "https://pagealert.io");
  vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://test.convex.cloud");

  const metadata = await GET().json();
  expect(metadata).toMatchObject({
    resource: "https://pagealert.io/api/mcp",
    authorization_servers: ["https://pagealert.io/api/auth"],
  });

  const refused = await POST(new Request("https://evil.example/api/mcp", { method: "POST", headers: SPOOFED }));
  expect(refused.status).toBe(401);
  // The app reads this header to start its sign-in.
  expect(refused.headers.get("www-authenticate")).toContain(
    'resource_metadata="https://pagealert.io/.well-known/oauth-protected-resource/api/mcp"'
  );
});
