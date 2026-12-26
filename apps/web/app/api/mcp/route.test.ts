import { getFunctionName, type FunctionReference } from "convex/server";
import { beforeEach, expect, test, vi } from "vitest";

const convex = vi.hoisted(() => ({ verify: vi.fn(), countCalls: vi.fn() }));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    mutation(ref: FunctionReference<"mutation">, args: unknown) {
      return getFunctionName(ref) === "apiKeys:verify" ? convex.verify(args) : convex.countCalls(args);
    }
  },
}));
vi.mock("next/server", async (original) => ({ ...(await original<object>()), after: vi.fn() }));

import { POST } from "./route";

const PING = { jsonrpc: "2.0", id: 1, method: "ping" };

const call = (body: unknown = PING) =>
  POST(
    new Request("https://pagealert.io/api/mcp", {
      method: "POST",
      headers: {
        authorization: "Bearer a-token",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(body),
    })
  );

beforeEach(() => {
  convex.verify.mockReset().mockResolvedValue({ userId: "ann" });
  convex.countCalls.mockReset().mockResolvedValue(true);
});

test("a call past the account's limit is told to slow down, not to sign in again", async () => {
  convex.countCalls.mockResolvedValue(false);
  const response = await call();
  // A 401 here would make the app throw its sign-in away.
  expect(response.status).toBe(429);
  expect(response.headers.get("retry-after")).toBe("60");
  expect(response.headers.get("www-authenticate")).toBeNull();
  expect(((await response.json()) as { error: string }).error).toMatch(/wait a minute/i);
});

test("a batch is counted as every call in it, and the body still reaches the tools", async () => {
  expect((await call()).status).toBe(200);
  expect(convex.countCalls).toHaveBeenLastCalledWith({ key: "a-token", calls: 1 });
  expect((await call([PING, { ...PING, id: 2 }])).status).toBe(200);
  expect(convex.countCalls).toHaveBeenLastCalledWith({ key: "a-token", calls: 2 });
});

// Calls made at the same moment can collide on the count. That is not the agent's fault.
test("a call goes through when it could not be counted", async () => {
  convex.countCalls.mockRejectedValue(new Error("OptimisticConcurrencyControlFailure"));
  expect((await call()).status).toBe(200);
});

test("a dead token is sent to sign in, and counts for nobody", async () => {
  convex.verify.mockResolvedValue(null);
  const response = await call();
  expect(response.status).toBe(401);
  expect(response.headers.get("www-authenticate")).toContain("resource_metadata=");
  expect(convex.countCalls).not.toHaveBeenCalled();
});
