import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { calendarHtml, uncover } from "./picture.js";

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

describe("taking pop-ups off a page before its picture", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(() => browser.close());

  const SHOP = `<main id="shop" style="height:3000px">${"Desk lamp, in stock. ".repeat(30)}</main>`;
  const COVER = "position:fixed;inset:0;z-index:9;background:#0008";
  /** What shows in the middle, and at the bottom, once it is done. */
  async function left(body: string) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 1600 } });
    await page.setContent(`<body style="margin:0">${body}`);
    await uncover(page);
    const ids = await page.evaluate(() => [800, 1590].map((y) => document.elementFromPoint(640, y)?.id));
    await page.close();
    return ids;
  }

  it("takes off a cookie box, the shade behind it and the bars at the bottom", async () => {
    const box = `<div id="shade" style="${COVER}"></div><div style="${COVER}"><p id="box" style="margin:700px 300px;height:300px">We use cookies</p></div>`;
    const bar = `<div id="bar" style="position:fixed;bottom:0;left:0;right:0;height:80px;z-index:9">Get our app</div>`;
    expect(await left(SHOP + box + bar + bar)).toEqual(["shop", "shop"]);
  });

  it.each([
    ["", COVER],
    [COVER, "height:100%"],
  ])("takes off one a cookie tool keeps in a shadow root (%s)", async (outside, inside) => {
    const box = `<div id="tool" style="${outside}"><template shadowrootmode="open"><div style="${inside}">We use cookies</div></template></div>`;
    const page = await browser.newPage({ viewport: { width: 1280, height: 1600 } });
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: `<!doctype html><body style="margin:0">${SHOP}${box}` }));
    await page.goto("http://shop.test/");
    expect(await page.evaluate(() => document.elementFromPoint(640, 800)?.id)).toBe("tool");
    await uncover(page);
    expect(await page.evaluate(() => document.elementFromPoint(640, 800)?.id)).toBe("shop");
    await page.close();
  });

  it("takes off an open dialog", async () => {
    const dialog = `<dialog id="box" style="width:600px;height:600px">We use cookies</dialog><script>document.querySelector("dialog").showModal()</script>`;
    expect(await left(SHOP + dialog)).toEqual(["shop", "shop"]);
  });

  // A site can fix its whole page in place so it cannot scroll under the box.
  it.each(["body", "html"])("keeps a page whose %s is held still behind its cookie box", async (element) => {
    const held = `<style>${element} { position: fixed; width: 100% }</style><div style="${COVER}">We use cookies</div>`;
    expect(await left(SHOP + held)).toEqual(["shop", "shop"]);
  });

  // Some sites put the whole page in a box like that.
  it("keeps one that is the page itself", async () => {
    const app = `<div id="app" style="${COVER}">${"Desk lamp, in stock. ".repeat(30)}</div>`;
    const bar = `<div style="position:fixed;bottom:0;left:0;right:0;z-index:10">${"We use cookies. ".repeat(20)}</div>`;
    expect(await left(app)).toEqual(["app", "app"]);
    // Drawn in a frame, so none of its text can be seen from here
    expect(await left(`<div style="${COVER}"><iframe id="app" style="width:100%;height:100%"></iframe></div>`)).toEqual(["app", "app"]);
    expect(await left(app + bar)).toEqual(["app", "app"]);
  });
});
