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
  expect(convex.countCalls).toHaveBeenLastCalledWith({ key: "a-token", calls: 1, usesTool: false });
  expect((await call([PING, { ...PING, id: 2 }])).status).toBe(200);
  expect(convex.countCalls).toHaveBeenLastCalledWith({ key: "a-token", calls: 2, usesTool: false });
});

// Only a tool shows that a person is there. See countCalls.
test("a call to a tool is marked as one, alone or in a batch", async () => {
  const tool = { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "no_such_tool", arguments: {} } };
  await call(tool);
  expect(convex.countCalls).toHaveBeenLastCalledWith({ key: "a-token", calls: 1, usesTool: true });
  await call([PING, tool]);
  expect(convex.countCalls).toHaveBeenLastCalledWith({ key: "a-token", calls: 2, usesTool: true });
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

interface ListedTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: Record<"readOnlyHint" | "destructiveHint" | "openWorldHint", boolean | undefined> & { title?: string };
}

async function listTools(): Promise<ListedTool[]> {
  const response = await call({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const data = (await response.text()).split("\n").find((line) => line.startsWith("data: "));
  return (JSON.parse(data!.slice("data: ".length)) as { result: { tools: ListedTool[] } }).result.tools;
}

// The Claude and ChatGPT directories turn away a server with a tool missing one of these.
test("every tool has a title and says whether it reads, destroys and reaches the open web", async () => {
  const tools = await listTools();
  expect(tools.length).toBeGreaterThan(0);
  for (const { name, title, annotations } of tools) {
    expect(title, name).toBeTruthy();
    expect(annotations, name).toMatchObject({
      // The Claude directory shows this one, not the tool's own title.
      title,
      readOnlyHint: expect.any(Boolean),
      destructiveHint: expect.any(Boolean),
      openWorldHint: expect.any(Boolean),
    });
  }
});

// AI apps run a read-only tool without asking the user, and ask before a destructive one.
test("only tools that just read skip the user's approval, and changes to saved work ask for it", async () => {
  for (const { name, annotations } of await listTools()) {
    expect(annotations?.readOnlyHint, name).toBe(/^(get|list)_/.test(name));
    expect(annotations?.destructiveHint, name).toBe(/^(update|delete)_/.test(name));
  }
});

// The Claude directory's submission form makes us declare both. A description that steers
// the AI app reads as prompt injection, and the listing can be refused for it.
test("tool descriptions say what a tool does, and never steer the app or point at another tool", async () => {
  const tools = await listTools();
  const names = tools.map((tool) => tool.name);
  for (const { name, description, inputSchema } of tools) {
    expect(description, name).toBeTruthy();
    const text = `${description} ${JSON.stringify(inputSchema)}`;
    expect(names.filter((other) => text.includes(other)), name).toEqual([]);
    expect(text, name).not.toMatch(/\b(use (it|this)|call (it|this)|pass (it|the|its)|send|confirm|you|must|don't)\b/i);
  }
});
