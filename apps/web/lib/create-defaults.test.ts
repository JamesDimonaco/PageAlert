import { afterEach, expect, test, vi } from "vitest";
import { MONITOR_DRAFT_KEY, writeMonitorDraft } from "./monitor-draft";
import { findLinkDefaults, findSeed } from "./create-defaults";

afterEach(() => vi.unstubAllGlobals());

const TEMPLATE_PROMPT = "Tell me when the price drops or it comes back in stock";

// The create sheet saves its name, URL and prompt as a draft 300ms after they
// change. A template's prompt in the form replaced the user's own unfinished
// draft, and the next "New monitor" opened on a prompt they never typed.
test("a ?find= link's prompt sets the alerts and leaves the user's draft alone", () => {
  const theirs = JSON.stringify({ name: "My desk", url: "https://example.com/desk", prompt: "under £200" });
  const store = new Map([[MONITOR_DRAFT_KEY, theirs]]);
  vi.stubGlobal("window", {
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
  });

  const defaults = findLinkDefaults("Samsung 990 Pro 2TB", TEMPLATE_PROMPT);
  // What the sheet's draft effect writes once these defaults are in the form.
  writeMonitorDraft({ name: defaults.name, url: defaults.url, prompt: defaults.prompt, checkInterval: "1h", channels: ["email"] });
  expect(store.get(MONITOR_DRAFT_KEY)).toBe(theirs);

  const seed = findSeed(defaults);
  expect(seed?.query).toBe("Samsung 990 Pro 2TB");
  expect(seed?.guess).toMatchObject({ backInStock: true, priceDrop: true });
});

// The first-monitor announcement links here with no prompt.
test("a ?find= link with no prompt opens the search with nothing guessed", () => {
  expect(findSeed(findLinkDefaults("Nintendo Switch 2", null))).toEqual({
    query: "Nintendo Switch 2",
    guess: { backInStock: false, priceDrop: false, priceBelow: null },
  });
});

// Clone copies a monitor into the form on purpose, and reads the alerts from
// the same prompt. Pinned so the ?find= fix does not take that away.
test("a clone still guesses its alerts from the prompt it puts in the form", () => {
  const seed = findSeed({ name: "PS5 (copy)", url: "https://example.com/ps5", prompt: "PS5 under £400", searchTerm: "PS5" });
  expect(seed?.query).toBe("PS5");
  expect(seed?.guess.priceBelow?.amount).toBe(400);
});

// A ?try= link has no search, so the sheet opens on Paste a URL.
test("defaults with no search have no Find a product seed", () => {
  expect(findSeed({ name: "", url: "https://example.com", prompt: "in stock" })).toBeNull();
});
