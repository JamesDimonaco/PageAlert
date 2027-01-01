import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Every scrape launches or reuses a real browser and then waits 3s for
// the page's scripts, so vitest's 5s default is not enough.
vi.setConfig({ testTimeout: 30_000 });

// The SSRF guard rejects loopback, which is the only place a test server can live.
// "localhost" stands in for an internal host: the same server under a name the mock calls private.
vi.mock("../utils/url-validation.js", () => ({
  validateUrlForScraping: async () => {},
  resolvesToPrivate: async (host: string) => host === "localhost",
}));

const { scrapeUrl, PageGone } = await import("./scraper.js");
const { hashContent } = await import("../utils/content-hash.js");

// Long enough to clear the scraper's "page has rendered" wait, and free of
// every text marker detectAntiBot looks for, so only the status can flag it.
const FILLER = "Listing results for your search. ".repeat(10);

let server: Server;
let base: string;
let internalHits = 0;
let photoHits = 0;

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = req.url ?? "/";
    const html = (body: string) => `<html><head><title>t</title></head><body>${body}</body></html>`;
    res.setHeader("content-type", "text/html");

    if (path === "/headers") {
      res.end(html(`<p>ua=${req.headers["user-agent"]}</p><p>ch=${req.headers["sec-ch-ua"]}</p><p>${FILLER}</p>`));
      return;
    }
    // A challenge that clears itself: 403 first, then a script navigates to the real page.
    if (path === "/challenge") {
      res.statusCode = 403;
      res.end(html(`<p>${FILLER}</p><script>setTimeout(() => location.replace("/status/200"), 200)</script>`));
      return;
    }
    // A real shop page: a reCAPTCHA under its sign-up form and a <noscript>
    // nag in the markup, neither of which makes it a challenge.
    if (path === "/shop-with-recaptcha") {
      res.end(html(`<noscript>Please enable JavaScript to use this site.</noscript><p>${FILLER.repeat(2)}</p>`
        + `<form><p>This site is protected by reCAPTCHA.</p></form><script>window.grecaptchaSiteKey = "x";</script>`));
      return;
    }
    if (path === "/cookie-banner") {
      res.end(html(`<div>We use cookies. Please enable cookies in your browser for the best experience.</div><p>${FILLER.repeat(20)}</p>`));
      return;
    }
    if (path === "/cookie-wall") {
      res.end(html(`<p>Please enable cookies to continue.</p>`));
      return;
    }
    if (path === "/amazon-captcha") {
      res.end(html(`<form action="/errors/validateCaptcha"><p>Type the characters you see in this image.</p></form>`));
      return;
    }
    if (path === "/redirect-inside") {
      res.statusCode = 302;
      res.setHeader("location", `http://localhost:${(server.address() as AddressInfo).port}/internal`);
      res.end();
      return;
    }
    if (path === "/internal") {
      res.end(html(`<p>INTERNAL ADMIN TOKEN 12345</p><p>${FILLER}</p>`));
      return;
    }
    if (path === "/loads-inside") {
      res.end(html(`<p>${FILLER}</p><iframe src="http://localhost:${(server.address() as AddressInfo).port}/internal"></iframe>`
        + `<script>fetch("http://localhost:${(server.address() as AddressInfo).port}/hit").catch(() => {})</script>`));
      return;
    }
    // Markup far past 5 MB with little text: inline data a shop ships in
    // attributes, which no part of the check reads.
    if (path === "/heavy-markup") {
      res.end(html(`<p>${FILLER}</p><div data-state="${"x".repeat(6 * 1024 * 1024)}"></div>`));
      return;
    }
    // B&H's markup. The second is a footnote, not cents.
    if (path === "/raised-cents") {
      res.end(html(`<p>${FILLER}</p><p><span><span>$1,289</span><sup>99</sup></span></p><p>16 cores<sup>12</sup></p>
        <div><span>1.599</span>\n<sup><span>95</span>\n<span>&euro;</span></sup></div><p>Now <sup>45 &euro;</sup></p>
        <div><div>$</div><div>1,939</div><div>49</div></div><a href="/webcam"><div>$</div><div>19</div><div>99</div><div>Webcam</div></a><div><div>$</div><div>25</div><div>12 left</div></div>
        <div><div>4&#8239;399</div> <div><span>99</span> <span>z&#322;</span></div></div><div><div>49</div> <div>95</div> <span>z&#322;</span></div><p><span>12</span> <span>watching</span> <span><b>25</b> <b>z&#322;</b></span></p>`));
      return;
    }
    if (path === "/struck-out") {
      res.end(html(`<style>.rrp{text-decoration:line-through}</style><p>${FILLER}</p>`
        + `<p><a href="/a">Card</a> <span class="rrp">&pound;802</span> <b>&pound;749</b></p>`
        + `<p><del><span>6 790 kr</span></del> <ins>5 790 kr</ins></p><p>Was <s>&pound;50</s> &pound;40</p><p><s>RRP: &pound;30</s> &pound;20</p><p><s>From <del>&pound;8</del></s> &pound;6</p>`
        + `<p><s>Sold in 5s</s> <a href="/b">Pad <s>$9</s> $7</a></p><p><span>749 SEK</span><s>802 SEK</s></p><p>6 999,00 kr</p><p>1 234 567,-</p><p>iPhone 15 799 kr</p><p>5 250 ml</p>`));
      return;
    }
    if (path === "/blank-lines") {
      const gap = "\n".repeat(20_000);
      res.end(html(`<p>${FILLER}</p><pre>$${gap}5${gap}x was${" ".repeat(200_000)}x <s>$5</s></pre>
        <div>${"<b>12</b> ".repeat(40_000)}</div>`));
      return;
    }
    // Two offers for one thing, then three cards that say the same things in the same boxes, as a shop's grid does.
    if (path === "/grid") {
      const card = (name: string, price: string) => `<li><div><a href="/${name}">${name}</a></div><p>4.8 stars</p>\n\n\n<b>&pound;${price}</b></li>`;
      res.end(html(`<p>${FILLER}</p><ul><li><a href="/new">New</a> &pound;9</li><li><a href="/used">Used</a> &pound;8</li></ul>`
        + `<ul>${card("Alpha", "10")}${card("Beta", "20")}${card("Gamma", "30")}</ul><p>Prices include VAT</p>`));
      return;
    }
    // Rows of cards, the last one short. Then rows whose cards have a price in each of two boxes.
    if (path === "/rows") {
      const row = (...names: string[]) => `<div class="row">${names.map((name) => `<div class="col"><a href="/${name}">${name}</a> <b>&pound;10</b></div>`).join("")}</div>`;
      res.end(html(`<p>${FILLER}</p><section>${row("A", "B")}${row("C", "D")}${row("E", "F")}</section><section>${row("G", "H", "I")}${row("J", "K", "L")}${row("M", "N")}</section>`
        + `<ul>${["X", "Y", "Z"].map((name) => `<li><div class="name"><a href="/${name}">${name}</a> &pound;5</div><div class="buy">&pound;5 <a href="/cart">Buy</a></div></li>`).join("")}</ul>`
        + `<ul>${["P", "Q", "R"].map((name) => `<li><div><a href="/${name}">${name}</a> &pound;5</div><div>&pound;5 <a href="/${name}">Buy</a></div></li>`).join("")}</ul>`
        + `<ul>${["S", "T", "U"].map((name) => `<li><div><a href="/${name}">${name}</a> &pound;5</div><div>In stock</div></li>`).join("")}</ul>`));
      return;
    }
    // Boxes with no space in the markup between them. The last is one price in two boxes.
    if (path === "/boxes") {
      res.end(html(`<p>${FILLER}</p><div style="display:flex"><span>156</span><b>189 &euro;</b></div>`
        + `<a href="/card"><div>Dual OC\n  Card</div><div>&pound;599.99</div></a><div>3 colours</div>`
        + `<div style="display:flex"><span>$1,999</span><span>.50</span></div><p>4<b>K</b> <i>TV</i></p>`));
      return;
    }
    // A booking page: the calendar arrives from the last of a chain of slow
    // calls, with a pause between two of them, after the menu has rendered.
    if (path === "/late-data") {
      res.end(html(`<p>${FILLER}</p><div id="grid"></div><script>(async () => {
        await (await fetch("/slow")).text(); await new Promise((r) => setTimeout(r, 1200)); await (await fetch("/slow")).text();
        document.getElementById("grid").textContent = "3 January: 1 bunk free";
      })()</script>`));
      return;
    }
    if (path === "/slow") {
      // Answers at once, and takes its time over the body
      res.write(" ");
      setTimeout(() => res.end("ok"), 2500);
      return;
    }
    // DoubleClick's beacon, which is never answered, and a replay tool's, sent every second
    if (path === "/beacons") {
      res.end(html(`<p>${FILLER}</p><script>fetch("/never", { method: "POST" });
        setInterval(() => fetch("/ping", { method: "POST", body: "clicks" }), 1000)</script>`));
      return;
    }
    if (path === "/never") return;
    if (path === "/with-photo") {
      res.end(html(`<p>${FILLER}</p><img src="/photo.png" width="200" height="200">`));
      return;
    }
    if (path === "/stuck-photo") {
      res.end(html(`<p>${FILLER}</p><img src="/never" width="200" height="200">`));
      return;
    }
    // The same cover over a page, once from a shop and once from a bot check
    if (path === "/covered" || path === "/covered-by-check") {
      res.statusCode = path === "/covered" ? 200 : 403;
      res.end(html(`<p>${FILLER.repeat(10)}</p><div style="position:fixed;inset:0;background:red">Hello</div>`));
      return;
    }
    // Gone, then its script moves on while the page is being read
    if (path === "/gone-then-home") {
      res.statusCode = 404;
      res.end(html(`<p>${FILLER}</p><script>Object.defineProperty(document.body, "cloneNode", { value() { throw new Error("page moved on"); } })</script>`));
      return;
    }
    if (path === "/photo.png") {
      photoHits++;
      res.setHeader("content-type", "image/svg+xml");
      res.end('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="red"/></svg>');
      return;
    }
    // The route handler lets this through, then the server sends it inside
    if (path === "/frames-inside") {
      res.end(html(`<p>${FILLER}</p><iframe src="/redirect-inside" width="800" height="400"></iframe>`));
      return;
    }
    if (path === "/polls-forever") {
      res.end(html(`<p>${FILLER}</p><script>setInterval(() => fetch("/ping"), 500)</script>`));
      return;
    }
    if (path === "/ping") {
      res.end("ok");
      return;
    }
    if (path === "/hit") {
      internalHits++;
      res.end("ok");
      return;
    }
    // A WAF that hangs up instead of answering
    if (path === "/drop") {
      req.socket.destroy();
      return;
    }
    // Anything else, like the favicon the full browser asks for, is a 404:
    // a NaN status throws inside the server and takes the test worker down.
    const status = Number(path.split("/")[2]);
    res.statusCode = Number.isInteger(status) ? status : 404;
    res.end(html(`<p>${FILLER}</p>`));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe("a picture of the page", () => {
  const isJpeg = (picture: { jpeg: string } | undefined) => Buffer.from(picture?.jpeg ?? "", "base64").subarray(0, 3).toString("hex") === "ffd8ff";

  /** Whether the middle of a picture is red. */
  async function isRed(jpeg: string) {
    const browser = await chromium.launch();
    const page = await browser.newPage();
    const [r, g] = await page.evaluate(async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const canvas = document.createElement("canvas").getContext("2d")!;
      canvas.drawImage(image, -image.width / 2, -image.height / 2);
      return canvas.getImageData(0, 0, 1, 1).data;
    }, `data:image/jpeg;base64,${jpeg}`);
    await browser.close();
    return r! > 200 && g! < 50;
  }

  it("is taken when the text is not the text last pictured", async () => {
    const { picture, text } = await scrapeUrl(`${base}/with-photo`, { pictureUnless: "" });
    expect(isJpeg(picture)).toBe(true);
    expect(picture!.of).toBe(hashContent(text));
    expect((await scrapeUrl(`${base}/with-photo`, { pictureUnless: picture!.of })).picture).toBeUndefined();
  });

  // Reading needs no images, and a check that wants no picture should not pay for them.
  it("loads the page's images only for the picture", async () => {
    photoHits = 0;
    expect((await scrapeUrl(`${base}/with-photo`)).picture).toBeUndefined();
    expect(photoHits).toBe(0);
    await scrapeUrl(`${base}/with-photo`, { pictureUnless: "" });
    // Not a count: Chrome on CI has fetched it twice
    expect(photoHits).toBeGreaterThan(0);
  });

  // The failures are when an owner most wants to see what we saw.
  it("is taken of a page that blocks us", async () => {
    const result = await scrapeUrl(`${base}/status/403`, { pictureUnless: "" });
    expect(result.blocked).toBe(true);
    expect(isJpeg(result.picture)).toBe(true);
  });

  it("goes with the error for a page that is gone", async () => {
    const error = await scrapeUrl(`${base}/status/404`, { pictureUnless: "" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PageGone);
    expect(isJpeg((error as InstanceType<typeof PageGone>).picture)).toBe(true);
  });

  // Playwright's own limit is 30s, which on a slow page runs past the scheduler's 90.
  it("waits 3 seconds for an image that never loads, then goes on", async () => {
    const plain = Date.now();
    await scrapeUrl(`${base}/stuck-photo`);
    const pictured = Date.now();
    const { picture } = await scrapeUrl(`${base}/stuck-photo`, { pictureUnless: "" });
    expect(isJpeg(picture)).toBe(true);
    expect(Date.now() - pictured - (pictured - plain)).toBeLessThan(8_000);
  });

  // What stopped us is the news there.
  it("has no pop-ups on it, unless the page is a block page", async () => {
    const { picture } = await scrapeUrl(`${base}/covered`, { pictureUnless: "" });
    expect(await isRed(picture!.jpeg)).toBe(false);
    const { picture: refused, blocked } = await scrapeUrl(`${base}/covered-by-check`, { pictureUnless: "" });
    expect(blocked).toBe(true);
    expect(await isRed(refused!.jpeg)).toBe(true);
  });

  // Scrapfly leaves the doctype out. Without one a box of height 100% fills the
  // window, which pushed every Amazon product below the picture.
  it("lays out a page from the fallback proxy as the shop does", async () => {
    vi.stubEnv("SCRAPFLY_API_KEY", "test");
    const content = `<html><head></head><body><div style="height:100%;background:red">1-48 of 900 results</div><p>${FILLER}</p></body></html>`;
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ result: { success: true, status_code: 200, content } })));
    try {
      const { picture } = await scrapeUrl("https://shop.test/search", { useProxy: true, pictureUnless: "" });
      expect(await isRed(picture!.jpeg)).toBe(false);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("does not hide that a page is gone when the page cannot be read", async () => {
    await expect(scrapeUrl(`${base}/gone-then-home`)).rejects.toThrow("Page not found (HTTP 404)");
    await expect(scrapeUrl(`${base}/gone-then-home`, { pictureUnless: "" })).rejects.toThrow("Page not found (HTTP 404)");
  });

  // The text leaves frames out, but a picture would show them.
  it("is not handed back when anything on the page came from inside our network", async () => {
    const result = await scrapeUrl(`${base}/frames-inside`, { pictureUnless: "" });
    expect(result.text).toContain("Listing results");
    expect(result.picture).toBeUndefined();
  });
});

describe("scrapeUrl block detection by HTTP status", () => {
  // eBay, Vinted and Argos all answer a datacenter IP with a 403 whose text
  // none of the markers match; left unflagged, the scheduler never reaches
  // for the fallback proxy.
  it("flags a 403 response as blocked", async () => {
    const result = await scrapeUrl(`${base}/status/403`);
    expect(result.blocked).toBe(true);
    expect(result.blockReason).toBe("HTTP 403");
  });

  // A 503 is as often a site outage as a block, and escalating an outage
  // spends proxy credits that cannot fix it. A 429 is usually our own burst
  // being rate limited, and one success through the proxy marks the monitor
  // proxy-preferred, moving it to the 6h interval.
  it.each([200, 429, 500, 503])("does not flag a %i response", async (status) => {
    const result = await scrapeUrl(`${base}/status/${status}`);
    expect(result.blocked).toBeUndefined();
  });

  // Prod, 15/11/2026: a removed listing's 404 page was handed to the AI,
  // which found nothing and called it a success. The owner was never told.
  it.each([404, 410])("fails a %i as a page the shop says is gone", async (status) => {
    await expect(scrapeUrl(`${base}/status/${status}`)).rejects.toThrow(`Page not found (HTTP ${status})`);
  });

  it("judges the page it ended on, not a challenge it passed through", async () => {
    const result = await scrapeUrl(`${base}/challenge`);
    expect(result.blocked).toBeUndefined();
  });
});

// Prod, 15/11/2026: a removed Warehouse listing came back from Scrapfly as
// "Fallback provider error". That pinged "Scrapfly is failing" every hour,
// and the owner was told the proxy broke rather than that the page is gone.
describe("scrapeUrl through the fallback proxy", () => {
  it.each([404, 410])("names a page the shop says is gone (%i), not the provider", async (status) => {
    vi.stubEnv("SCRAPFLY_API_KEY", "test");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      result: {
        success: false,
        status_code: status,
        content: "<title>404 Page Not Found</title>",
        error: { code: "ERR::SCRAPE::BAD_UPSTREAM_RESPONSE", message: `The website you target respond with an unexpected status code (>400) - respond with ${status}` },
      },
    }, { status: 422 })));
    try {
      const failure = scrapeUrl("https://shop.test/gone", { useProxy: true });
      await expect(failure).rejects.toThrow(`Page not found (HTTP ${status})`);
      await expect(failure).rejects.not.toThrow("Fallback provider error");
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  // Scrapfly can pass the shop's answer through as a success. Read as a
  // page, a 404 is an empty success, which is the bug this guards.
  it("names a gone page that Scrapfly returns as a success", async () => {
    vi.stubEnv("SCRAPFLY_API_KEY", "test");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ result: { success: true, status_code: 404, content: "<title>404</title>" } })));
    try {
      await expect(scrapeUrl("https://shop.test/gone", { useProxy: true })).rejects.toThrow("Page not found (HTTP 404)");
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  // Any other upstream status is still Scrapfly's problem to report.
  it("keeps other provider failures as provider errors", async () => {
    vi.stubEnv("SCRAPFLY_API_KEY", "test");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ result: { success: false, status_code: 500, error: { code: "ERR::SCRAPE::BAD_UPSTREAM_RESPONSE", message: "respond with 500" } } }, { status: 422 })));
    try {
      await expect(scrapeUrl("https://shop.test/down", { useProxy: true })).rejects.toThrow("Fallback provider error: respond with 500");
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

// Prod, 26/11 to 26/12/2026: 82 proxied fetches were cut off at 45s, with
// successes still arriving right up to it. Scrapfly runs a dropped fetch to
// its end and bills it, so each one was paid for, lost, and paid for again.
describe("scrapeUrl when the fallback proxy is slow", () => {
  // First scans and previews have someone waiting, and time limits built round 45s.
  it.each([
    ["45s", undefined, 45_000],
    ["as long as the caller asks", 75_000, 75_000],
  ])("waits %s for a proxied page", async (_name, proxyTimeout, expected) => {
    vi.stubEnv("SCRAPFLY_API_KEY", "test");
    const limit = vi.spyOn(AbortSignal, "timeout");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ result: { success: true, status_code: 200, content: "<p>page</p>" } })));
    try {
      await scrapeUrl("https://shop.test/slow", { useProxy: true, proxyTimeout });
      expect(limit).toHaveBeenCalledExactlyOnceWith(expected);
    } finally {
      limit.mockRestore();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  // The headers can arrive in time and the page not. Prod reported that as
  // "Fallback provider error: HTTP 200" and told the operator Scrapfly was failing.
  it("reports a page cut off half way as slow, not as a provider fault", async () => {
    vi.stubEnv("SCRAPFLY_API_KEY", "test");
    const body = new ReadableStream({ start: (c) => c.error(new DOMException("The operation was aborted due to timeout", "TimeoutError")) });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 200 })));
    try {
      const failure = scrapeUrl("https://shop.test/slow", { useProxy: true });
      await expect(failure).rejects.toThrow("aborted due to timeout");
      await expect(failure).rejects.not.toThrow("Fallback provider error");
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("still names the provider when its answer is not JSON", async () => {
    vi.stubEnv("SCRAPFLY_API_KEY", "test");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>Bad gateway</html>", { status: 502 })));
    try {
      await expect(scrapeUrl("https://shop.test/down", { useProxy: true })).rejects.toThrow("Fallback provider error: HTTP 502");
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

describe("scrapeUrl block detection by page content", () => {
  // Matching "captcha" anywhere in the source failed real shops in seconds
  // and parked monitors that would have worked.
  it("does not flag a real page that carries a reCAPTCHA or a noscript nag", async () => {
    const result = await scrapeUrl(`${base}/shop-with-recaptcha`);
    expect(result.blocked).toBeUndefined();
  });

  // A cookie banner says "enable cookies" on a page that is otherwise all
  // there. Read as a block, it sent a working monitor to the proxy.
  it("does not flag a full page whose cookie banner asks to enable cookies", async () => {
    const result = await scrapeUrl(`${base}/cookie-banner`);
    expect(result.blocked).toBeUndefined();
  });

  it("flags a page that is nothing but a demand to enable cookies", async () => {
    const result = await scrapeUrl(`${base}/cookie-wall`);
    expect(result.blocked).toBe(true);
    expect(result.blockReason).toBe("Cookies required");
  }, 60_000);

  // Longer timeout: a near-empty page waits out the scraper's 15s render wait
  it("flags Amazon's captcha page", async () => {
    const result = await scrapeUrl(`${base}/amazon-captcha`);
    expect(result.blocked).toBe(true);
    expect(result.blockReason).toBe("CAPTCHA challenge");
  }, 60_000);
});

describe("scrapeUrl connection drops", () => {
  // Thrown as a generic error, a dropped connection never escalated to the
  // proxy, so a site behind such a WAF retried direct until it parked.
  it("reports a dropped connection as a block", async () => {
    const result = await scrapeUrl(`${base}/drop`);
    expect(result.blocked).toBe(true);
    expect(result.blockReason).toMatch(/^Connection dropped/);
  });
});

describe("scrapeUrl browser fingerprint", () => {
  // The old headless shell announced itself in both headers, and a spoofed
  // user agent contradicted the real engine version in sec-ch-ua.
  it("does not announce a headless browser", async () => {
    const { text } = await scrapeUrl(`${base}/headers`);
    expect(text).toContain("ua=Mozilla/5.0");
    expect(text).not.toMatch(/headless/i);
  });

  it("sends a user agent that matches the engine's own client hints", async () => {
    const { text } = await scrapeUrl(`${base}/headers`);
    const uaVersion = text.match(/Chrome\/(\d+)/)?.[1];
    const hintVersion = text.match(/"Chromium";v="(\d+)"/)?.[1];
    expect(uaVersion).toBeDefined();
    expect(uaVersion).toBe(hintVersion);
  });
});

describe("scrapeUrl browser launch", () => {
  // Checks arrive in bursts. Before the launch was shared, each scrape that
  // found no browser launched its own and all but the last were never
  // closed: whole Chromium processes left running on Railway.
  it("launches one browser for concurrent scrapes on a cold start", async () => {
    vi.resetModules();
    const fresh = await import("./scraper.js");
    const launch = vi.spyOn(chromium, "launch");
    try {
      await Promise.all([1, 2, 3].map(() => fresh.scrapeUrl(`${base}/status/200`)));
      expect(launch).toHaveBeenCalledTimes(1);
    } finally {
      launch.mockRestore();
    }
  });

  // Prod, 5/9/2026: a deps bump left no browser in the image and every
  // check failed. That says nothing about the pages, so it must not read as
  // their failure.
  it("reports a browser that will not launch as the scraper's own fault", async () => {
    vi.resetModules();
    const fresh = await import("./scraper.js");
    const launch = vi.spyOn(chromium, "launch").mockRejectedValue(new Error("browserType.launch: Executable doesn't exist at /ms-playwright/chromium"));
    try {
      const failure = fresh.scrapeUrl(`${base}/status/200`);
      await expect(failure).rejects.toBeInstanceOf(fresh.ServiceFault);
      await expect(failure).rejects.toThrow("Executable doesn't exist");
    } finally {
      launch.mockRestore();
    }
  });

  // The web app puts a faulted check off and tries again every 5 minutes
  // for as long as the fault lasts. Each try must not buy a proxy fetch.
  it("does not pay for a proxy fetch when the browser will not launch", async () => {
    vi.resetModules();
    const fresh = await import("./scraper.js");
    vi.stubEnv("SCRAPFLY_API_KEY", "test");
    const proxyFetch = vi.fn(async () => Response.json({ result: { success: true, status_code: 200, content: "<p>page</p>" } }));
    vi.stubGlobal("fetch", proxyFetch);
    const launch = vi.spyOn(chromium, "launch").mockRejectedValue(new Error("browserType.launch: Executable doesn't exist"));
    try {
      await expect(fresh.scrapeUrl("https://shop.test/item", { useProxy: true })).rejects.toBeInstanceOf(fresh.ServiceFault);
      expect(proxyFetch).not.toHaveBeenCalled();
    } finally {
      launch.mockRestore();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

describe("scrapeUrl waiting for a page's data", () => {
  async function timed(path: string) {
    const start = Date.now();
    const result = await scrapeUrl(`${base}${path}`);
    return { text: result.text, ms: Date.now() - start };
  }

  // DOC's hut calendar came in after the read, so a monitor saw only the menu
  // and could never alert on a free bunk.
  it("reads data that arrives after the first render", async () => {
    expect((await timed("/late-data")).text).toContain("3 January: 1 bunk free");
  });

  // Every shop page carries these. Waiting on one would hold a browser slot for the full cap.
  it("does not wait on ad and analytics beacons", async () => {
    expect((await timed("/beacons")).ms).toBeLessThan(6_000);
  });

  // The dashboard gives up on a first scan at 55s.
  it("stops waiting on a page that polls forever", async () => {
    const { text, ms } = await timed("/polls-forever");
    expect(text).toContain("Listing results");
    expect(ms).toBeGreaterThan(13_000);
    expect(ms).toBeLessThan(18_000);
  });
});

describe("scrapeUrl size limit", () => {
  // Every check reads the text alone. A page whose markup passed 5 MB failed
  // on cleaned HTML that nothing read, though its text was small.
  it("reads a page with heavy markup and small text", async () => {
    const result = await scrapeUrl(`${base}/heavy-markup`);
    // What every caller reads: the web app's first scan, quick-check and extract.
    expect(result.text).toContain(FILLER.trim());
    expect(result.blocked).toBeUndefined();
    expect(result).not.toHaveProperty("html");
  });
});

describe("scrapeUrl prices", () => {
  // Read as $128,999, a price in budget is never in range and never alerts.
  it("keeps the point in a price whose cents are raised", async () => {
    const { text } = await scrapeUrl(`${base}/raised-cents`);
    expect(text).toContain("$1,289.99");
    expect(text).toContain("16 cores12");
    // Coolmod's 1599,95 € read as 95 €.
    expect(text).toMatch(/1\.599,95\s€/);
    expect(text).toContain("Now 45 €");
    // Best Buy gives the sign, the dollars and the cents a box each.
    expect(text).toContain(`$1,939.49\n[$19.99 Webcam](${base}/webcam)\n$\n25\n12 left`);
    // Media Expert's 4 399,99 zł read as 99 zł.
    expect(text).toMatch(/4\u202f399,99\szł/);
    expect(text).toMatch(/49,95\szł/);
    expect(text).toMatch(/12 watching 25\szł/);
  });

  // Lost in plain text, the line through a price leaves two that a shopper could pay.
  it("says which prices the page strikes out", async () => {
    const { text } = await scrapeUrl(`${base}/struck-out`);
    expect(text).toContain(`[Card](${base}/a) Was £802 £749`);
    expect(text).toContain("Was 6 790 kr 5 790 kr");
    expect(text).toContain("\nWas £50 £40\nRRP: £30 £20\nWas From £8 £6\n");
    expect(text).toContain(`\nSold in 5s [Pad Was $9 $7](${base}/b)`);
    expect(text).toContain("749 SEK Was 802 SEK");
  });

  it("joins the thousands of a price on a line of its own", async () => {
    const { text } = await scrapeUrl(`${base}/struck-out`);
    expect(text).toContain("6\u00a0999,00 kr\n1\u00a0234\u00a0567,-\niPhone 15 799 kr\n5 250 ml");
  });

  // Two thousand blank lines around a split price took five seconds, and the browser with them.
  it("reads a page of blank lines and numbers in linear time", async () => {
    const started = performance.now();
    await scrapeUrl(`${base}/blank-lines`);
    expect(performance.now() - started).toBeLessThan(10_000);
  }, 20_000);

  // Thomann's "156" reviews and "189 €" read as 156189 €, and a link holding
  // a line break was not read as a link, so its card had no name or address.
  it("keeps apart text the page shows in separate boxes", async () => {
    const { text } = await scrapeUrl(`${base}/boxes`);
    expect(text).toContain(`156\n189 €\n[Dual OC Card £599.99](${base}/card)\n3 colours\n$1,999.50\n4K TV`);
  });

  // Without the marks a price can only be guessed at by which link is nearer,
  // and whole listings read one product up or down.
  it("marks each card of a grid, and leaves no other blank line", async () => {
    const { text } = await scrapeUrl(`${base}/grid`);
    const cards = ["Alpha", "Beta", "Gamma"].map((name, i) => `• [${name}](${base}/${name})\n4.8 stars\n£${i + 1}0`);
    expect(text.slice(text.indexOf("[New]"))).toBe(`[New](${base}/new) £9\n[Used](${base}/used) £8\n\n${cards.join("\n\n")}\n\nPrices include VAT`);
  });

  // Marked as one card, a row gave its second product's price to the first and lost the second.
  it("marks the cards of a row and not the row", async () => {
    const { text } = await scrapeUrl(`${base}/rows`);
    const cards = [..."ABCDEFGHIJKLMN"].map((name) => `• [${name}](${base}/${name}) £10`);
    const split = [..."XYZ"].map((name) => `• [${name}](${base}/${name}) £5\n£5 [Buy](${base}/cart)`);
    const stocked = [..."STU"].map((name) => `• [${name}](${base}/${name}) £5\nIn stock`);
    const linkedTwice = [..."PQR"].map((name) => `• [${name}](${base}/${name}) £5\n£5 [Buy](${base}/${name})`);
    expect(text.slice(text.indexOf("•"))).toBe([...cards, ...split, ...linkedTwice, ...stocked].join("\n\n"));
  });
});

// The URL check runs once, on the address the monitor names. A public page
// that then sends the browser inside our network got it read out in the scrape.
describe("scrapeUrl and addresses inside our network", () => {
  it("does not follow a redirect to an internal address", async () => {
    const outcome = await scrapeUrl(`${base}/redirect-inside`).then((r) => r.text, (e: Error) => `threw: ${e.message}`);
    expect(outcome).not.toContain("INTERNAL ADMIN TOKEN");
  });

  it("does not let a page load or call an internal address", async () => {
    internalHits = 0;
    const result = await scrapeUrl(`${base}/loads-inside`);
    expect(result.text).not.toContain("INTERNAL ADMIN TOKEN");
    expect(internalHits).toBe(0);
  });
});
