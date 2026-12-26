import { beforeEach, expect, test, vi } from "vitest";

const convex = vi.hoisted(() => ({ mutation: vi.fn() }));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    mutation = convex.mutation;
  },
}));

import { POST } from "./route";

const call = () =>
  POST(
    new Request("https://pagealert.io/api/mcp", {
      method: "POST",
      headers: { authorization: "Bearer a-token", "content-type": "application/json" },
      body: "{}",
    })
  );

beforeEach(() => convex.mutation.mockReset());

test("a call past the account's limit is told to slow down, not to sign in again", async () => {
  convex.mutation.mockResolvedValue({ userId: "ann", limited: true });
  const response = await call();
  // A 401 here would make the app throw its sign-in away.
  expect(response.status).toBe(429);
  expect(response.headers.get("retry-after")).toBe("60");
  expect(response.headers.get("www-authenticate")).toBeNull();
  expect(((await response.json()) as { error: string }).error).toMatch(/wait a minute/i);
});

test("a dead token is sent to sign in", async () => {
  convex.mutation.mockResolvedValue(null);
  const response = await call();
  expect(response.status).toBe(401);
  expect(response.headers.get("www-authenticate")).toContain("resource_metadata=");
});
