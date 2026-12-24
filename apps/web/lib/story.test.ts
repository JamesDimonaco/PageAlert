import { applyMatchConditions } from "@prowl/shared";
import { expect, test } from "vitest";
import { PLANS } from "./plans";
import { ruledOutReason } from "./ruled-out";
import {
  EXAMPLES,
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

test("the demo says when it last checked", () => {
  expect([0, 50, 350, 360, 1430].map(checkedAgo)).toEqual(["just now", "50m ago", "5h ago", "just now", "5h ago"]);
});

// The homepage must not promise a check rate that the plan does not have.
test("the check rates in the captions are the ones on the plans", () => {
  const interval = (plan: string) =>
    PLANS.find((p) => p.name === plan)?.features.find((f) => f.text.endsWith("check interval"))?.text;
  const body = STORY_STEPS[2].body;
  const free = body.match(/every (\d+ hour)s on the free plan/)?.[1];
  const max = body.match(/On Max it can check every (\d+ minute)s/)?.[1];
  expect([`${free} check interval`, `${max} check interval`]).toEqual([interval("Free"), interval("Max")]);
});

// Switching examples must not move the page under the visitor.
test("every example has the same number of items", () => {
  expect(new Set(EXAMPLES.map((e) => e.items.length)).size).toBe(1);
});

// Written out by hand, so a change to an example or to the matching shows here first.
test("each example lists its matches first, then the app's reason for the rest", () => {
  const listed = EXAMPLES.map(({ id, items, conditions }) => [
    id,
    matchesFirst(items, conditions).map((item) => [item.title, ruledOutReason(item, conditions)]),
  ]);
  expect(Object.fromEntries(listed)).toEqual({
    ram: [
      ["32GB DDR5-6000 CL36 kit", null],
      ["32GB DDR5-6000 CL30 kit", null],
      ["16GB DDR5-6000 kit", "No “32GB”"],
      ["32GB DDR5-5200 kit", "No “DDR5-6000”"],
      ["64GB DDR5-6000 kit", "Over £450 · No “32GB”"],
    ],
    gpu: [
      ["RTX 5090 Liquid Cooled", null],
      ["RTX 5090 Triple Fan", "Out of stock"],
      ["RTX 5090 White", "Out of stock"],
      ["RTX 5080 Triple Fan", "No “5090”"],
      ["RTX 5090 Compact", "Out of stock"],
    ],
    pokemon: [
      ["Booster box, 36 packs", null],
      ["Booster bundle, 6 packs", "No “booster box”"],
      ["Japanese booster box", "Out of stock"],
      ["Booster box, first print", "Over £150"],
      ["Card sleeves, pack of 65", "No “booster box”"],
    ],
    house: [
      ["3 bed terraced house, Mill Lane", null],
      ["3 bed semi-detached house, Station Road", null],
      ["2 bed terraced house, Park Street", "No “3 bed”"],
      ["3 bed detached house, The Green", "Over £400,000"],
      ["3 bed flat, Dock Road", "No “house”"],
    ],
    job: [
      ["Senior React developer, remote", null],
      ["React and Node engineer, remote", null],
      ["Front-end developer, Vue, remote", "No “React”"],
      ["React developer, Leeds office", "No “remote”"],
      ["React lead, 3 days in London", "No “remote”"],
    ],
  });
});

// A condition the prompt never asked for would give a reason the visitor cannot follow.
test("every word a demo looks for is in its prompt", () => {
  for (const { prompt, conditions } of [{ prompt: STORY_PROMPT, conditions: STORY_CONDITIONS }, ...EXAMPLES]) {
    for (const word of conditions.mustInclude ?? []) expect(prompt.toLowerCase()).toContain(word.toLowerCase());
  }
});
