import { expect, test } from "vitest";
import { DAILY_SEARCH_LIMITS } from "@prowl/shared";
import { PLANS, planLabel } from "./plans";

// A Sprint buyer saw "Free trial" in the header and "Pro" in the account menu.
// Grants from before grantSource have none. Settings and billing treat them as
// admin trials, so the header must too.
test("each plan shows its own name, and a live grant that is not a pass reads as a trial", () => {
  const until = Date.now() + 86_400_000;
  expect(planLabel("free")).toBe("Free");
  expect(planLabel("sprint", { grantUntil: until, grantSource: "pass" })).toBe("Sprint");
  expect(planLabel("pro")).toBe("Pro");
  expect(planLabel("pro", { grantUntil: null, grantSource: null })).toBe("Pro");
  expect(planLabel("pro", { grantUntil: until, grantSource: "admin" })).toBe("Pro trial");
  expect(planLabel("max", { grantUntil: until, grantSource: null })).toBe("Max trial");
  expect(planLabel("max")).toBe("Max");
});

// Someone pays for the number on the card, and the server counts against its own.
test("each plan sells the product searches the server allows", () => {
  expect(DAILY_SEARCH_LIMITS).toEqual({ free: 5, sprint: 15, pro: 30, max: 100 });
  for (const plan of PLANS) {
    const texts = plan.features.map((f) => f.text);
    expect(texts, plan.name).toContain(`${DAILY_SEARCH_LIMITS[plan.slug ?? "free"]} product searches a day`);
  }
});

// The homepage shows only the first four, so what a buyer compares has to come first.
test("each paid plan opens with monitors, speed, texts and history", () => {
  for (const plan of PLANS.filter((p) => p.slug)) {
    const top = plan.features.slice(0, 4).map((f) => f.text);
    for (const [i, part] of [/monitors$/, /check interval$/, /text alerts a month$/, /days of history/].entries()) {
      expect(top[i], plan.name).toMatch(part);
    }
  }
});
