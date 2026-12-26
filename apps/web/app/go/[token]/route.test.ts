import { beforeEach, expect, test, vi } from "vitest";
import { GET, HEAD } from "./route";

const convex = vi.hoisted(() => ({ fetchQuery: vi.fn(), fetchMutation: vi.fn() }));
const background = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock("convex/nextjs", () => convex);
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (work: () => Promise<unknown>) => { background.push(work()); },
}));

const SHOP = "https://shop.test/ddr5?a=1&b=2";
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

beforeEach(() => {
  convex.fetchQuery.mockReset().mockResolvedValue(SHOP);
  convex.fetchMutation.mockReset().mockResolvedValue(null);
  background.length = 0;
});

const open = async (query: string, headers: Record<string, string> = {}, handler = GET) => {
  const res = await handler(new Request(`https://pagealert.io/go/tok${query}`, { headers: { "user-agent": CHROME, ...headers } }), {
    params: Promise.resolve({ token: "tok" }),
  });
  await Promise.all(background);
  return res;
};
const recorded = () => convex.fetchMutation.mock.calls.map((c) => c[1]);

test("a click goes to the shop and is recorded", async () => {
  const res = await open("?via=email&item=1");
  expect(res.status).toBe(302);
  expect(res.headers.get("location")).toBe(SHOP);
  // A cached redirect would skip us on the second click.
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(convex.fetchQuery.mock.calls[0]![1]).toEqual({ token: "tok", item: 1 });
  expect(recorded()).toEqual([{ token: "tok", item: 1, via: "email" }]);
});

test("the shop still opens when the click cannot be recorded", async () => {
  convex.fetchMutation.mockRejectedValue(new Error("down"));
  expect((await open("?via=email")).headers.get("location")).toBe(SHOP);
});

test.each(["?via=email&item=-1", "?via=email&item=1.5", "?via=email&item=x", "?via=email&item="])(
  "a broken item in the link (%s) opens the page the monitor watches",
  async (query) => {
    await open(query);
    expect(convex.fetchQuery.mock.calls[0]![1]).toEqual({ token: "tok" });
  }
);

test("a link whose alert is gone opens the dashboard, never an address from the URL", async () => {
  convex.fetchQuery.mockResolvedValue(null);
  const res = await open("?via=email&url=https://evil.test");
  expect(res.headers.get("location")).toBe("https://pagealert.io/dashboard");
  expect(recorded()).toEqual([]);
});

test("a lookup that hangs gives up after 3 seconds", async () => {
  vi.useFakeTimers();
  try {
    convex.fetchQuery.mockReturnValue(new Promise(() => {}));
    let res: Response | undefined;
    void open("?via=email").then((r) => { res = r; });
    await vi.advanceTimersByTimeAsync(2_999);
    expect(res).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(res?.headers.get("location")).toBe("https://pagealert.io/dashboard");
  } finally {
    vi.useRealTimers();
  }
});

test("the dashboard opens if the alert cannot be looked up", async () => {
  convex.fetchQuery.mockRejectedValue(new Error("down"));
  expect((await open("?via=email")).headers.get("location")).toBe("https://pagealert.io/dashboard");
});

// Chat apps and mail scanners fetch links nobody has tapped. Counted, they
// would keep the monitors of someone who has left running for good.
test.each([
  ["a chat preview", { "user-agent": "TelegramBot (like TwitterBot)" }],
  ["a Discord preview", { "user-agent": "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)" }],
  ["a script", { "user-agent": "python-requests/2.32" }],
  ["a scanner with no name", { "user-agent": "" }],
  ["a prefetch", { "sec-purpose": "prefetch;prerender" }],
  ["a Safari preview", { purpose: "preview" }],
])("%s is redirected but not recorded", async (_name, headers) => {
  expect((await open("?via=email", headers)).headers.get("location")).toBe(SHOP);
  expect(recorded()).toEqual([]);
});

test("a phone whose maker is called Cubot is a person", async () => {
  await open("?via=email", { "user-agent": "Mozilla/5.0 (Linux; Android 14; CUBOT KINGKONG) Chrome/140.0.0.0 Mobile Safari/537.36" });
  expect(recorded()).toHaveLength(1);
});

test("a HEAD request is redirected but not recorded", async () => {
  expect((await open("?via=email", {}, HEAD)).headers.get("location")).toBe(SHOP);
  expect(recorded()).toEqual([]);
});

test("a link with no known channel is not recorded", async () => {
  await open("?via=carrier-pigeon");
  expect(recorded()).toEqual([]);
});
