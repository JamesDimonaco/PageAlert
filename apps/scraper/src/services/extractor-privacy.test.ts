import { gunzipSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// People's prompts and the pages they watch go to Claude, not to our analytics.
it("sends PostHog the cost of an AI call, never the prompt or the answer", async () => {
  vi.stubEnv("POSTHOG_KEY", "phc_test");
  vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test");
  let sent = "";
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("anthropic")) {
      return Response.json({
        id: "msg_1", type: "message", role: "assistant", model: "claude", stop_reason: "end_turn", stop_sequence: null,
        content: [{ type: "text", text: '{"scores":[],"note":"secret answer"}' }],
        usage: { input_tokens: 12, output_tokens: 3 },
      });
    }
    sent += gunzipSync(init?.body as Uint8Array).toString();
    return Response.json({ status: 1 });
  });

  const { scoreCandidates } = await import("./extractor.js");
  const items = [{ title: "secret item", url: null, price: 1, snippet: "secret page" }];
  await scoreCandidates(items, "secret prompt", "secret name", "user_1");
  await scoreCandidates(items, "secret prompt"); // A scan by someone with no account
  await vi.waitFor(() => expect(sent.split("$ai_generation")).toHaveLength(3), { timeout: 15_000 });
  expect(sent).toContain('"$ai_input_tokens":12');
  expect(sent).not.toContain("secret");
}, 20_000);
