import { applyMatchConditions, type ExtractedItem, type MatchConditions } from "@prowl/shared";
import { expect, test } from "vitest";
import { PLANS } from "./plans";
import {
  EXAMPLES,
  STORY_CHECK_HOURS,
  STORY_ITEMS,
  STORY_PROMPT,
  STORY_STEPS,
  checkedPrice,
  itemPrice,
  pounds,
  ruledOut,
  storyFrame,
  storyStatus,
} from "./story";

const PROGRESS = Array.from({ length: (STORY_STEPS.length + 1) * 100 }, (_, i) => i / 100 - 0.5);

// What the scraper pulls out of STORY_PROMPT.
const CONDITIONS: MatchConditions = { titleContains: ["RTX 5080"], priceMax: 1500, inStockOnly: true };

test("the prompt asks for what the demo rules on", () => {
  expect(STORY_PROMPT).toBe("RTX 5080 under £1,500, in stock");
});

// The homepage must not show a match the product would not make.
test("the demo rules items in and out the way the real matcher does", () => {
  for (const minute of [0, 360, 720, 1080, 1440]) {
    const page: ExtractedItem[] = STORY_ITEMS.map((item) => ({
      title: item.title,
      price: itemPrice(item, minute),
      inStock: item.inStock,
    }));
    const real = applyMatchConditions(page, CONDITIONS).map((item) => item.title);
    const demo = STORY_ITEMS.filter((item) => ruledOut(item, itemPrice(item, minute)) === null).map((item) => item.title);
    expect(demo, `minute ${minute}`).toEqual(real);
  }
});

test("only the last check finds a new match, and the alert waits for it", () => {
  const matchesAt = (checks: number) =>
    STORY_ITEMS.filter((item) => ruledOut(item, itemPrice(item, (checks - 1) * STORY_CHECK_HOURS * 60)) === null).length;
  expect([1, 2, 3, 4, 5].map(matchesAt)).toEqual([1, 1, 1, 1, 2]);
  for (const progress of PROGRESS) {
    const frame = storyFrame(progress);
    if (frame.alerted) expect(frame.checks).toBe(5);
  }
});

// PC part prices are high and not falling overall (Dec 2026), so the demo must not imply it.
// The start and the dip are the promo video's: £1,679 down to £1,449.
test("the card goes up before it dips, and the status line quotes the price just checked", () => {
  const card = STORY_ITEMS.find((item) => item.priceChanges)!;
  const [first, third, fifth] = [1, 3, 5].map((checks) => checkedPrice(card, checks));
  expect([first, fifth]).toEqual([1679, 1449]);
  expect(third).toBeGreaterThan(first);
  const status = (checks: number) => storyStatus({ ...storyFrame(STORY_STEPS.length), checks });
  expect(status(3)).toContain(pounds(third));
  expect(status(5)).toContain(pounds(fifth));
});

test("each stage finishes before the next one starts, and all of them finish", () => {
  for (const progress of PROGRESS) {
    const frame = storyFrame(progress);
    if (frame.read > 0) expect(frame.typed).toBe(STORY_PROMPT.length);
    if (frame.minute > 0) expect(frame.read).toBe(STORY_ITEMS.length);
  }
  expect(storyFrame(-0.5)).toEqual({ typed: 0, read: 0, reading: null, minute: 0, checks: 0, alerted: false });
  expect(storyFrame(STORY_STEPS.length)).toEqual({
    typed: STORY_PROMPT.length,
    read: STORY_ITEMS.length,
    reading: null,
    minute: 1440,
    checks: 5,
    alerted: true,
  });
});

// With reduced motion each step shows one still, taken at the step's end.
test("the still for each step shows that step done and the next one not begun", () => {
  const stills = STORY_STEPS.map((_, i) => storyFrame(i + 0.85));
  expect(stills.map((f) => [f.typed > 0, f.read > 0, f.minute > 0, f.alerted])).toEqual([
    [true, false, false, false],
    [true, true, false, false],
    [true, true, true, false],
    [true, true, true, true],
  ]);
});

test("the demo checks as often as the free plan does", () => {
  expect(PLANS[0].features.map((f) => f.text)).toContain(`${STORY_CHECK_HOURS} hour check interval`);
});

// Switching examples must not move the page under the visitor.
test("every example has the same number of results, with a match among them", () => {
  expect(new Set(EXAMPLES.map((e) => e.results.length)).size).toBe(1);
  for (const example of EXAMPLES) expect(example.results.some((r) => r.ruledOut === null), example.id).toBe(true);
});
