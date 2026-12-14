import { expect, test } from "vitest";
import { planLabel } from "./plans";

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
