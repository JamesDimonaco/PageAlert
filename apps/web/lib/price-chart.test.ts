import { expect, test } from "vitest";
import { priceSteps } from "./price-chart";

const DAY = 86_400_000;

// Rows are changes. Joining them with a slope would draw prices the shop never charged.
test("holds each price until the next change, and the last one until now", () => {
  const rows = [{ price: 167900, readAt: 0 }, { price: 144900, readAt: 5 * DAY }];
  const { points } = priceSteps(rows, undefined, 10 * DAY, { width: 100, height: 100 });
  expect(points.map((p) => [p.x, p.y])).toEqual([[0, points[0]!.y], [50, points[0]!.y], [50, points[2]!.y], [100, points[2]!.y]]);
  // A lower price sits lower.
  expect(points[2]!.y).toBeGreaterThan(points[0]!.y);
});

test("keeps the target on the chart when every price is above it", () => {
  const { targetY } = priceSteps([{ price: 167900, readAt: 0 }], 150000, DAY, { width: 100, height: 100 });
  expect(targetY).toBeGreaterThan(0);
  expect(targetY).toBeLessThan(100);
});

test("draws a price that never moved, and one read just now, as a flat line", () => {
  for (const now of [0, DAY]) {
    const { points } = priceSteps([{ price: 100, readAt: 0 }], undefined, now, { width: 100, height: 100 });
    expect(points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
    expect(points.at(-1)!.x).toBe(100);
  }
});
