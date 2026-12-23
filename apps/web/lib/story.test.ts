import { applyMatchConditions } from "@prowl/shared";
import { expect, test } from "vitest";
import { PLANS } from "./plans";
import { ruledOutReason } from "./ruled-out";
import {
  EXAMPLES,
  STORY_CHECK_HOURS,
  STORY_CHECKS,
  STORY_CONDITIONS,
  STORY_ITEMS,
  STORY_PROMPT,
  STORY_STEPS,
  checkedAgo,
  matchesFirst,
  pageAt,
  storyFrame,
} from "./story";

const PROGRESS = Array.from({ length: (STORY_STEPS.length + 1) * 100 }, (_, i) => i / 100 - 0.5);
const CHECKS = Array.from({ length: STORY_CHECKS }, (_, i) => i + 1);

// The homepage must only show what the app would show for the same page.
test("the first scan finds no match, and the app gives these reasons", () => {
  expect(STORY_PROMPT).toBe("RTX 5080 under £1,500, in stock");
  expect(pageAt(1).map((item) => [item.title, ruledOutReason(item, STORY_CONDITIONS)])).toEqual([
    ["RTX 5080 Triple Fan", "Over £1,500"],
    ["RTX 5070 Ti Twin Fan", "No “5080”"],
    ["RTX 5090 Triple Fan", "Over £1,500 · No “5080”"],
    ["RTX 5080 Twin Fan", "Over £1,500"],
    ["RTX 5080 Compact", "Out of stock"],
    ["RTX 5080 White", "Over £1,500"],
  ]);
});

test("only the last check finds a match, and the alert waits for it", () => {
  const matches = CHECKS.map((check) => applyMatchConditions(pageAt(check), STORY_CONDITIONS).map((item) => item.title));
  expect(matches).toEqual([[], [], [], [], ["RTX 5080 Triple Fan"]]);
  for (const progress of PROGRESS) {
    const frame = storyFrame(progress);
    if (frame.alerted) expect(frame.checks).toBe(STORY_CHECKS);
  }
});

// PC part prices are high and not falling overall (Dec 2026), so the demo must not imply it.
// The start and the dip are the promo video's: £1,679 down to £1,449.
test("the card goes up before it dips, and nothing else on the page moves", () => {
  expect(CHECKS.map((check) => pageAt(check)[0].price)).toEqual([1679, 1679, 1729, 1729, 1449]);
  for (const check of CHECKS) expect(pageAt(check).slice(1)).toEqual(pageAt(1).slice(1));
});

// The app lists matches first. The card that becomes one is already on top, so no row jumps.
test("the story's rows are in the app's order at every check", () => {
  for (const check of CHECKS) expect(matchesFirst(pageAt(check), STORY_CONDITIONS)).toEqual(pageAt(check));
});

test("each stage finishes before the next one starts, and all of them finish", () => {
  for (const progress of PROGRESS) {
    const frame = storyFrame(progress);
    if (frame.typed > 0) expect(frame.linked).toBe(true);
    if (frame.opened) expect(frame.typed).toBe(STORY_PROMPT.length);
    if (frame.read > 0) expect(frame.opened).toBe(true);
    if (frame.minute > 0) expect(frame.read).toBe(STORY_ITEMS.length);
  }
  expect(storyFrame(-0.5)).toEqual({
    linked: false,
    typed: 0,
    opened: false,
    read: 0,
    minute: 0,
    checks: 0,
    alerted: false,
  });
  expect(storyFrame(STORY_STEPS.length)).toEqual({
    linked: true,
    typed: STORY_PROMPT.length,
    opened: true,
    read: STORY_ITEMS.length,
    minute: 1440,
    checks: STORY_CHECKS,
    alerted: true,
  });
});

// With reduced motion each step shows one still, taken at the step's end.
test("the still for each step shows that step done and the next one not begun", () => {
  const stills = STORY_STEPS.map((_, i) => storyFrame(i + 0.85));
  expect(stills.map((f) => [f.typed > 0, f.opened, f.minute > 0, f.alerted])).toEqual([
    [true, false, false, false],
    [true, true, false, false],
    [true, true, true, false],
    [true, true, true, true],
  ]);
  expect(stills[1].read).toBe(STORY_ITEMS.length);
});

test("the demo checks as often as the free plan does, and says when it last did", () => {
  expect(PLANS[0].features.map((f) => f.text)).toContain(`${STORY_CHECK_HOURS} hour check interval`);
  expect([0, 50, 350, 360, 1430].map(checkedAgo)).toEqual(["just now", "50m ago", "5h ago", "just now", "5h ago"]);
});

// Switching examples must not move the page under the visitor.
test("every example has the same number of items, with matches first and some ruled out", () => {
  expect(new Set(EXAMPLES.map((e) => e.items.length)).size).toBe(1);
  for (const { id, items, conditions } of EXAMPLES) {
    const matches = applyMatchConditions(items, conditions);
    expect(matches.length, id).toBeGreaterThan(0);
    expect(matches.length, id).toBeLessThan(items.length);
    expect(matchesFirst(items, conditions).slice(0, matches.length), id).toEqual(matches);
  }
});

// A condition the prompt never asked for would give a reason the visitor cannot follow.
test("every word a demo looks for is in its prompt", () => {
  for (const { prompt, conditions } of [{ prompt: STORY_PROMPT, conditions: STORY_CONDITIONS }, ...EXAMPLES]) {
    for (const word of conditions.mustInclude ?? []) expect(prompt.toLowerCase()).toContain(word.toLowerCase());
  }
});
