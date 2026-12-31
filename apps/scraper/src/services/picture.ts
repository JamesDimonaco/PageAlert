import type { Page } from "playwright";
import { longDate } from "./doc-huts.js";

const SIZE = { width: 1280, height: 1600 };
const IMAGES_WAIT_MS = 3_000;
const JPEG = { type: "jpeg", quality: 60, timeout: 5_000 } as const;

/** A base64 JPEG of the top of the page as it stands, once the images there have had time to load. */
export async function takePicture(page: Page, blocked: boolean): Promise<string> {
  await page.setViewportSize(SIZE);
  // On a block page, what covers it is what stopped us
  if (!blocked) await uncover(page);
  // They were refused while the page was read, and setting an address again asks again.
  await page.evaluate(() => {
    for (const img of document.images) {
      const { top, bottom } = img.getBoundingClientRect();
      if (bottom < 0 || top > innerHeight) continue;
      img.loading = "eager";
      if (img.srcset) img.srcset = img.srcset;
      else if (img.src) img.src = img.src;
    }
  });
  await page
    .waitForFunction(
      () => [...document.images].every((img) => img.complete || img.getBoundingClientRect().top > innerHeight),
      undefined,
      { timeout: IMAGES_WAIT_MS }
    )
    .catch(() => {});
  return (await page.screenshot({ ...JPEG, animations: "disabled" })).toString("base64");
}

/** Take cookie boxes and other pop-ups off a page. One that is most of the page itself stays. */
export async function uncover(page: Page): Promise<void> {
  // No named function in here: tsx rewrites those into something the page does not have
  await page.evaluate(() => {
    const MIN_TEXT_LEFT = 200;
    const MAX_LAYERS = 10;
    const x = innerWidth / 2;
    // Not the top, where a shop keeps its own menu
    for (const height of [0.25, 0.5, 0.75, 0.99]) {
      for (let layer = 0; layer < MAX_LAYERS; layer++) {
        let el = document.elementFromPoint(x, innerHeight * height);
        while (el?.shadowRoot) {
          const inner = el.shadowRoot.elementFromPoint(x, innerHeight * height);
          // A shadow root answers with its host when nothing inside is there
          if (!inner || inner === el) break;
          el = inner;
        }
        while (el && getComputedStyle(el).position !== "fixed") {
          const root = el.getRootNode();
          el = el.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
        }
        if (!(el instanceof HTMLElement) || el === document.body) break;
        const { display } = el.style;
        el.style.setProperty("display", "none", "important");
        if (document.body.innerText.trim().length < MIN_TEXT_LEFT) {
          el.style.display = display;
          break;
        }
        // While one is open, nothing else on the page can be found by where it is
        if (el instanceof HTMLDialogElement) el.close();
      }
    }
  });
}

/** The same of a calendar we draw ourselves, on an empty page. */
export async function pictureCalendar(page: Page, calendar: BookingCalendar): Promise<string> {
  await page.setViewportSize({ width: SIZE.width, height: 1 });
  await page.setContent(calendarHtml(calendar));
  return (await page.screenshot({ ...JPEG, fullPage: true })).toString("base64");
}

/** Nights as YYYY-MM-DD. One in neither `open` nor `full` is not on sale. */
export type BookingCalendar = { title: string; dates: string[]; open: string[]; full: string[] };

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");

/** A booking calendar as a page to picture, for a site whose data we read rather than its page. */
export function calendarHtml({ title, dates, open, full }: BookingCalendar): string {
  const months = [...new Set(dates.map((date) => date.slice(0, 7)))].sort();
  const month = (key: string) => {
    const nights = dates.filter((date) => date.startsWith(key)).sort();
    // Weeks start on Monday
    const cells: string[] = Array((new Date(nights[0]!).getUTCDay() + 6) % 7).fill("<td></td>");
    for (const night of nights) {
      const kind = open.includes(night) ? ' class="open"' : full.includes(night) ? ' class="full"' : "";
      cells.push(`<td${kind}>${Number(night.slice(8))}</td>`);
    }
    const weeks = Array.from({ length: Math.ceil(cells.length / 7) }, (_, i) => `<tr>${cells.slice(i * 7, i * 7 + 7).join("")}</tr>`);
    return `<section><h2>${longDate(nights[0]!).split(" ").slice(2).join(" ")}</h2><table><tr>${"MTWTFSS".replace(/./g, "<th>$&</th>")}</tr>${weeks.join("")}</table></section>`;
  };
  return `<!doctype html><meta charset="utf-8"><style>
    body { margin: 0; padding: 48px; font: 24px system-ui, sans-serif; color: #18181b; background: #fff }
    h1 { margin: 0 0 12px; font-size: 40px } h2 { margin: 0 0 8px; font-size: 26px }
    main { display: grid; grid-template-columns: 1fr 1fr; gap: 40px 64px; margin-top: 36px }
    table { width: 100%; border-spacing: 4px; table-layout: fixed; text-align: center } th { color: #71717a; font-weight: 500 }
    td, b { border-radius: 8px; color: #a1a1aa } td { height: 48px } b { padding: 4px 14px; font-weight: 500 }
    .open { background: #16a34a; color: #fff; font-weight: 700 } .full { background: #e4e4e7; color: #52525b }
  </style><h1>${escapeHtml(title)}</h1><p><b class="open">1</b> At least one space &nbsp; <b class="full">2</b> Full &nbsp; <b>3</b> Not on sale</p>
  <main>${months.map(month).join("")}</main>`;
}
