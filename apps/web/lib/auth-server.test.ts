import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { SITE_KEY_HEADER, VISITOR_HEADER } from "@/convex/shared";

let forwarded: Headers;
let forwardedBody: string;

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "https://example.convex.cloud");
  vi.stubEnv("NEXT_PUBLIC_CONVEX_SITE_URL", "https://example.convex.site");
  vi.stubEnv("SCRAPER_API_KEY", "the-shared-key");
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    forwarded = new Headers(init.headers);
    forwardedBody = new TextDecoder().decode(init.body as ArrayBuffer);
    return Response.json({});
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Next gives a route a proxy, not a real Request, and copying one throws: every sign-in would fail. */
const asNextPassesIt = (request: Request) =>
  new Proxy(request, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

// Login limits count per visitor. Vercel sets x-real-ip from the connection and
// overwrites one the browser sent, so it is the only address to believe.
test("a sign-in is passed on with the address Vercel saw, not one the visitor claims", async () => {
  const { handler } = await import("./auth-server");
  const request = asNextPassesIt(
    new Request("https://pagealert.test/api/auth/sign-in/email", {
      method: "POST",
      headers: {
        "x-real-ip": "203.0.113.7",
        "x-forwarded-for": "10.0.0.1",
        [VISITOR_HEADER]: "10.0.0.2",
        [SITE_KEY_HEADER]: "guess",
        cookie: "a=b",
      },
      body: JSON.stringify({ email: "a@example.com" }),
    })
  );
  await handler.POST(request);
  expect(forwarded.get(VISITOR_HEADER)).toBe("203.0.113.7");
  expect(forwarded.get(SITE_KEY_HEADER)).toBe("the-shared-key");
  expect(forwarded.get("cookie")).toBe("a=b");
  expect(JSON.parse(forwardedBody)).toEqual({ email: "a@example.com" });
});
