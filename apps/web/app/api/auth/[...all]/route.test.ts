import { expect, test, vi } from "vitest";

const upstream = vi.hoisted(() => ({ GET: vi.fn() }));
vi.mock("@/lib/auth-server", () => ({ handler: { GET: upstream.GET, POST: vi.fn() } }));

import { GET } from "./route";

const URL_ = "https://pagealert.io/api/auth/oauth2/authorize";
const NEXT = "https://pagealert.io/login?sig=x";

async function get(headers: Record<string, string>) {
  upstream.GET.mockResolvedValue(
    Response.json({ redirect: true, url: NEXT }, { headers: { "set-cookie": "session=1" } })
  );
  return GET(new Request(URL_, { headers }));
}

// Without the redirect, the user sees raw JSON halfway through connecting an app.
test.each([
  ["a browser that says it is navigating", { "sec-fetch-mode": "navigate" }],
  ["Safari before 16.4, which sends no fetch mode", { accept: "text/html,application/xhtml+xml" }],
])("redirects %s", async (_, headers: Record<string, string>) => {
  const response = await get(headers);
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe(NEXT);
  expect(response.headers.get("set-cookie")).toBe("session=1");
});

test.each([
  ["a script", { "sec-fetch-mode": "cors", accept: "text/html" }],
  ["a caller that asks for JSON", { accept: "application/json" }],
])("leaves the JSON for %s", async (_, headers: Record<string, string>) => {
  const response = await get(headers);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ redirect: true, url: NEXT });
});
