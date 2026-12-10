import { expect, test } from "vitest";
import { planLabel } from "./plans";

// A Sprint buyer saw "Free trial" in the header and "Pro" in the account menu.
test("each plan shows its own name, and only an admin grant reads as a trial", () => {
  expect(planLabel("free", null)).toBe("Free");
  expect(planLabel("sprint", "pass")).toBe("Sprint");
  expect(planLabel("pro", null)).toBe("Pro");
  expect(planLabel("pro", "admin")).toBe("Pro trial");
  expect(planLabel("max", null)).toBe("Max");
});
