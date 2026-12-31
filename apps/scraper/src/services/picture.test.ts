import { describe, expect, it } from "vitest";
import { calendarHtml } from "./picture.js";

const dates = ["2027-01-30", "2027-01-31", "2027-02-01", "2027-02-02"];
const calendar = { title: "Mueller Hut", dates, open: ["2027-02-01"], full: ["2027-01-31", "2027-02-02"] };

describe("a drawn booking calendar", () => {
  it("marks each night open, full or not on sale, a month at a time", () => {
    const html = calendarHtml(calendar);
    expect(html.match(/<h2>[^<]+/g)).toEqual(["<h2>January 2027", "<h2>February 2027"]);
    expect(html.match(/<td class="open">\d+/g)).toEqual(['<td class="open">1']);
    expect(html.match(/<td class="full">\d+/g)).toEqual(['<td class="full">31', '<td class="full">2']);
    expect(html).toContain("<td>30</td>");
  });

  // 1 February 2027 is a Monday, and 31 January the Sunday before it.
  it("puts each night under its weekday", () => {
    const [january, february] = calendarHtml(calendar).split("<h2>").slice(1);
    expect(january).toMatch(/<td class="full">31<\/td><\/tr>/);
    expect(february).toMatch(/<tr><td class="open">1<\/td>/);
  });

  // The name comes from another site.
  it("does not let a name add markup", () => {
    expect(calendarHtml({ ...calendar, title: "<img src=x>" })).not.toContain("<img");
  });
});
