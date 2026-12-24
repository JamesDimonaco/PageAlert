import { expect, it, vi } from "vitest";

const create = vi.fn<(request: { messages: { content: string }[] }) => Promise<unknown>>(async () => ({ content: [{ type: "text", text: '{"scores":[]}' }], stop_reason: "end_turn" }));
vi.mock("@anthropic-ai/sdk", () => ({ default: class { messages = { create }; } }));
vi.stubEnv("POSTHOG_KEY", "");

const { scoreCandidates } = await import("./extractor.js");

// Shops cut long names short, and the address is then the only full copy.
// Without it a right match reads as unproven and never alerts.
it("shows the judge an entry's address without its tracking", async () => {
  await scoreCandidates([{ title: "A Light in the ...", url: "https://books.test/a-light-in-the-attic_1000/?utm_source=x#top", price: 51.77, snippet: "£51.77" }], "A Light in the Attic");
  const sent = create.mock.calls[0]![0].messages[0]!.content;
  expect(sent).toContain("[1] A Light in the ...\nAddress: /a-light-in-the-attic_1000/\nPrice: 51.77\n£51.77");
});
