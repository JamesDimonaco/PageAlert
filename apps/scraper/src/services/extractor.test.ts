import { expect, it, vi } from "vitest";

const create = vi.fn<(request: { messages: { content: string }[]; output_config?: { effort?: string; format?: { type: string; schema: { properties: { scores: { items: { required: string[] } } } } } } }) => Promise<unknown>>(async () => ({ content: [{ type: "text", text: '{"scores":[]}' }], stop_reason: "end_turn" }));
vi.mock("@anthropic-ai/sdk", () => ({ default: class { messages = { create }; } }));
vi.stubEnv("POSTHOG_KEY", "");

const { extractWithAI, scoreCandidates } = await import("./extractor.js");

// Shops cut long names short, and the address is then the only full copy.
// Without it a right match reads as unproven and never alerts.
it("shows the judge an entry's address without its tracking", async () => {
  await scoreCandidates([{ title: "A Light in the ...", url: "https://books.test/a-light-in-the-attic_1000/?utm_source=x#top", price: 51.77, snippet: "£51.77" }], "A Light in the Attic");
  const sent = create.mock.calls[0]![0].messages[0]!.content;
  expect(sent).toContain("[1] A Light in the ...\nAddress: /a-light-in-the-attic_1000/\nPrice: 51.77\n£51.77");
});

// About one reply in six was not JSON, two checks running on one campsite, and
// its free nights were never judged. The API holds the reply to a schema.
it("holds the judge's reply to a schema, with stock only when it is asked for", async () => {
  const asked = async (readStock: boolean) => {
    await scoreCandidates([{ title: "a", url: null, price: null, snippet: "a" }], "a", undefined, undefined, readStock);
    const { effort, format } = create.mock.calls.at(-1)![0].output_config!;
    return [effort, format?.type, format?.schema.properties.scores.items.required];
  };
  expect(await asked(false)).toEqual(["low", "json_schema", ["index", "matchScore", "matchReason"]]);
  expect(await asked(true)).toEqual(["low", "json_schema", ["index", "matchScore", "matchReason", "inStock", "price", "currency"]]);
});

// "Nights in February" says nothing about availability, so a month listed as
// full passed as a match and told the user a night had opened.
it("never matches a hut's full month, however the user worded it", async () => {
  const items = [{ title: "Mueller Hut, February 2027: 28 nights full", url: null, inStock: false }, { title: "Mueller Hut, Tuesday 9 February 2027", url: "https://bookings.doc.govt.nz/?night=1", inStock: true }];
  create.mockResolvedValue({ content: [{ type: "text", text: JSON.stringify({ items, matchConditions: { mustInclude: ["February 2027"] } }) }], stop_reason: "end_turn" });
  const hut = await extractWithAI("page", "nights in February", "https://bookings.doc.govt.nz/Web/Default.aspx#!park/747/2487");
  expect(hut.matches.map((m) => m.title)).toEqual(["Mueller Hut, Tuesday 9 February 2027"]);
  // A shop's sold-out item still matches when nobody asked for stock.
  expect((await extractWithAI("page", "nights in February", "https://shop.test/")).matches).toHaveLength(2);
});

// Seen in 2 of 50 reads of one page. The repair then cut the reply back to its
// last item, and the monitor was saved with none of the user's rules.
it("keeps the user's rules when the AI's reply has one brace too many", async () => {
  const reply = { items: [{ title: "a" }, { title: "b" }], matchConditions: { mustExclude: ["April 2027"] } };
  create.mockResolvedValue({ content: [{ type: "text", text: `${JSON.stringify(reply)}}` }], stop_reason: "end_turn" });
  const { schema } = await extractWithAI("page", "not April", "https://shop.test/");
  expect(schema.items).toHaveLength(2);
  expect(schema.matchConditions.mustExclude).toEqual(["April 2027"]);
});

// The app words the monitor from this: "available" for a hut, "in stock" for a graphics card.
it("marks a booking as one, and always on DOC's site", async () => {
  const read = async (matchConditions: object, url: string) => {
    create.mockResolvedValue({ content: [{ type: "text", text: JSON.stringify({ items: [{ title: "a" }], matchConditions }) }], stop_reason: "end_turn" });
    return (await extractWithAI("page", "a free space", url)).schema.matchConditions.booking;
  };
  expect(await read({ booking: true }, "https://restaurant.test/")).toBe(true);
  expect(await read({}, "https://bookings.doc.govt.nz/Web/Default.aspx#!park/747/2487")).toBe(true);
  expect(await read({ inStockOnly: true }, "https://shop.test/")).toBeUndefined();
  expect(await read({ booking: "no" }, "https://shop.test/")).toBeUndefined();
});
