import { expect, test } from "vitest";
import { channelList, foundAt, goneAfter, timelineRows, type TimelineEvent } from "./timeline";

const HOUR = 60 * 60 * 1000;
const event = (kind: TimelineEvent["kind"], checkCount?: number, extra: Partial<TimelineEvent> = {}): TimelineEvent => ({ _id: `${kind}-${checkCount}` as TimelineEvent["_id"], kind, at: (checkCount ?? 0) * HOUR, checkCount, ...extra });
/** Rows as "kind" or the number of quiet checks. */
const read = (events: TimelineEvent[], checkCount: number, reachesStart = true, countedFrom: number | undefined = 0) =>
  timelineRows(events, checkCount, { reachesStart, countedFrom }).map((row) => (row.type === "quiet" ? row.checks : row.event.kind));

// Newest first throughout, as the query returns them.
test("folds the checks between two events into one count", () => {
  expect(read([event("gone", 20), event("found", 5)], 23)).toEqual([3, "gone", 14, "found", 4]);
});

test("adds no row where nothing was quiet", () => {
  expect(read([event("gone", 2), event("found", 1)], 2)).toEqual(["gone", "found"]);
});

test("counts two events from one check once", () => {
  expect(read([event("price", 5), event("gone", 5), event("found", 4)], 5)).toEqual(["price", "gone", "found", 3]);
});

// Neither is a check, so every check since the one before it was quiet.
test("a failure or an edit is not itself one of the checks", () => {
  expect(read([event("edited", 8), event("failed", 5), event("found", 5)], 8)).toEqual(["edited", 3, "failed", "found", 4]);
});

// A monitor older than the timeline had finds and failures nobody recorded.
test("claims no quiet checks from before the timeline was kept", () => {
  expect(read([], 900, true, 890)).toEqual([10]);
  expect(read([event("found", 895)], 900, true, 890)).toEqual([5, "found", 4]);
  expect(timelineRows([event("found", 895)], 900, { reachesStart: true, countedFrom: undefined })).toHaveLength(2);
  // Rows filled in from before it do not know their count.
  expect(read([event("gone", 895), event("found")], 900, true, 890)).toEqual([5, "gone", 4, "found"]);
  expect(read([event("found"), event("found")], 900, true, 890)).toEqual([10, "found", "found"]);
});

// Older events are there, just past what the plan shows.
test("does not call checks before the plan's window quiet", () => {
  expect(read([event("found", 9)], 9, false)).toEqual(["found"]);
  expect(read([], 9, false)).toEqual([]);
  expect(read([], 9)).toEqual([9]);
});

const night = { key: "huts.test/book?night=12", title: "Tuesday 12 January" };

test("a match's date is when it was last found", () => {
  const events = [event("found", 9, { items: [night] }), event("gone", 5, { items: [night] }), event("found", 3, { items: [night] })];
  expect(foundAt(events, night.key)).toBe(9 * HOUR);
  expect(foundAt(events, "other")).toBeUndefined();
});

test("a match that went says how long it had been there", () => {
  const gone = event("gone", 5, { items: [night] });
  const events = [event("found", 9, { items: [night] }), gone, event("found", 3, { items: [night] })];
  expect(goneAfter(events, gone)).toBe(2 * HOUR);
  expect(goneAfter([gone], gone)).toBeUndefined();
  // Several can have been there for different times.
  expect(goneAfter(events, { ...gone, items: [night, { key: "b", title: "B" }] })).toBeUndefined();
});

test("names the channels as people say them", () => {
  expect(channelList(["email"])).toBe("email");
  expect(channelList(["email", "telegram"])).toBe("email and Telegram");
  expect(channelList(["email", "push", "sms"])).toBe("email, browser and text");
});
