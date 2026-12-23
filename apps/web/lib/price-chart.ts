export interface PricePoint {
  x: number;
  y: number;
  price: number;
  at: number;
}

/** Room above and below the line, as a share of the range drawn. */
const PADDING = 0.15;

/**
 * A price history as the corners of a step line. The rows are changes, so
 * each price holds until the next row, and the last one until `now`.
 */
export function priceSteps(
  changes: { price: number; readAt: number }[],
  target: number | undefined,
  now: number,
  { width, height }: { width: number; height: number }
): { points: PricePoint[]; targetY: number | null } {
  const start = changes[0]!.readAt;
  const span = now - start;
  const values = [...changes.map((c) => c.price), ...(target !== undefined ? [target] : [])];
  const low = Math.min(...values);
  // A price that never moved still needs a range to sit in the middle of.
  const range = Math.max(...values) - low || low || 1;
  const x = (at: number) => (span > 0 ? ((at - start) / span) * width : 0);
  const y = (price: number) => height - ((price - low + range * PADDING) / (range * (1 + 2 * PADDING))) * height;

  const points = changes.flatMap((change, i) => {
    const next = changes[i + 1];
    const point = { y: y(change.price), price: change.price };
    return [
      { ...point, x: x(change.readAt), at: change.readAt },
      { ...point, x: next ? x(next.readAt) : width, at: next?.readAt ?? now },
    ];
  });
  return { points, targetY: target !== undefined ? y(target) : null };
}
