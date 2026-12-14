import type { FaqEntry } from "@/lib/faq";
import { PLANS, type Plan } from "@/lib/plans";

export const COMPARE_URL = "https://pagealert.io/vs";

type RowKey =
  | "free"
  | "paid"
  | "fastest"
  | "setup"
  | "shop"
  | "channels"
  | "screenshots"
  | "integrations"
  | "openSource";

const ROW_LABELS: Record<RowKey, string> = {
  free: "Free plan",
  paid: "Cheapest paid plan",
  fastest: "Fastest checks",
  setup: "How you choose what to watch",
  shop: "Stock and price alerts",
  channels: "Alert channels",
  screenshots: "Screenshot comparison",
  integrations: "API and integrations",
  openSource: "Open source",
};

export interface Comparison {
  slug: string;
  name: string;
  /** Their home page. Every source must sit on this site. */
  website: string;
  /** ISO date we last read their pages for the facts below */
  checked: string;
  title: string;
  description: string;
  /** One line for the /vs index */
  summary: string;
  intro: string[];
  /**
   * Their side of the table, in display order. A fact we could not confirm
   * on their own site is left out rather than guessed.
   */
  rows: { key: RowKey; them: string; source: string }[];
  suitsThem: string[];
  suitsUs: string[];
  theyDoBetter: string[];
  faq: FaqEntry[];
}

function plan(slug: Plan["slug"]): Plan {
  const found = PLANS.find((p) => p.slug === slug);
  if (!found) throw new Error(`No ${slug ?? "free"} plan in PLANS`);
  return found;
}

/** A plan's feature line, so the pages can't drift from the pricing page. */
function feature(p: Plan, pattern: RegExp): string {
  const found = p.features.find((f) => !f.comingSoon && pattern.test(f.text));
  if (!found) throw new Error(`${p.name} plan lists no feature matching ${pattern}`);
  return found.text;
}

const free = () => plan(undefined);
const monitors = (p: Plan) => feature(p, /monitors$/);
const interval = (p: Plan) => feature(p, /check interval$/);

/** "3 monitors and a 1 hour check interval" for the current free plan */
export function freePlanSummary(): string {
  return `${monitors(free())} and a ${interval(free())}`;
}

function price(p: Plan): string {
  if (p.period === "once") return `$${p.price} once for 30 days`;
  if (p.period === "month") return `$${p.price}/month`;
  return "Free";
}

/** PageAlert's side of every row. Facts come from PLANS and the code. */
function pageAlertCell(key: RowKey): string {
  const sprint = plan("sprint");
  const pro = plan("pro");
  const max = plan("max");
  switch (key) {
    case "free":
      return `Yes: ${monitors(free())}, ${interval(free())}`;
    case "paid":
      return `${sprint.name}: ${price(sprint)}, no subscription (${monitors(sprint)}, ${interval(sprint)}). ${pro.name}: ${price(pro)} (${monitors(pro)})`;
    case "fastest":
      return `${interval(max)} on ${max.name} (${price(max)})`;
    case "setup":
      return "Describe it in plain English. AI reads the page, with no selectors to set up";
    case "shop":
      return "Back in stock, price drop and price below a target. Find a product watches one product across several shops";
    case "channels":
      return "Email, browser and phone push, and Telegram on every plan. Text messages on paid plans (UK, EU, US and Canada)";
    case "screenshots":
      return "No";
    case "integrations":
      return "MCP server, so AI assistants such as Claude can create monitors and read matches. No webhooks yet";
    case "openSource":
      return "Yes, MIT licence on GitHub. No supported self-hosted setup";
  }
}

export function comparisonTable(c: Comparison) {
  return c.rows.map((row) => ({
    label: ROW_LABELS[row.key],
    pagealert: pageAlertCell(row.key),
    them: row.them,
    source: row.source,
  }));
}

const sprint = () => plan("sprint");
const pro = () => plan("pro");
const max = () => plan("max");

/** "Pro is $9/month for 25 monitors at a 15 minute check interval" */
function planSentence(p: Plan): string {
  return `${p.name} is ${price(p)} for ${monitors(p)} at a ${interval(p)}`;
}

const NO_IMPORT =
  "There is no import yet. Paste each link into PageAlert and say what you want from it. The first scan shows what it found, so you can check it reads the page before you rely on it.";

export const COMPARISONS: Comparison[] = [
  {
    slug: "visualping",
    name: "Visualping",
    website: "https://visualping.io",
    checked: "2026-12-14",
    title: "Visualping alternative: PageAlert vs Visualping",
    description:
      "PageAlert vs Visualping: prices, free plans, check speed and alert channels compared. See which suits stock and price alerts, and where Visualping is stronger.",
    summary:
      "Visualping watches an area of a page and shows screenshots of what changed. PageAlert reads shop pages for the stock, price or listing you described.",
    intro: [
      "Visualping is one of the best-known website change monitors. You watch a whole page or drag a box around part of it, and it tells you when that area changes. You can add an \"alert me when\" prompt, and its AI flags the changes that look important.",
      "PageAlert starts from what you want, not from what changed. You describe it in plain English, such as \"PS5 back in stock\" or \"under $500\". AI reads the page into items with names, prices and stock, and alerts you when one matches.",
      "Each tool is better at different jobs. The facts below come from Visualping's own site, so you can pick the right one.",
    ],
    rows: [
      { key: "free", them: "Yes: 5 pages, 150 checks a month, checks every 60 minutes at most", source: "https://visualping.io/pricing" },
      { key: "paid", them: "Personal 1K: $14/month, or $120/year (10 pages, 1,000 checks a month, every 15 minutes)", source: "https://visualping.io/pricing" },
      { key: "fastest", them: "Every 2 minutes, from Personal 10K ($70/month)", source: "https://visualping.io/pricing" },
      { key: "setup", them: "Watch the whole page or drag a box around an area. Add an \"alert me when\" prompt and AI marks the important changes", source: "https://visualping.io/blog/notify-me-when-back-in-stock" },
      { key: "shop", them: "Back-in-stock and price-drop alerts, set with a prompt such as \"Alert me when Size 10 becomes available\"", source: "https://visualping.io/blog/notify-me-when-back-in-stock" },
      { key: "channels", them: "Email, webhooks, Zapier, Telegram and n8n on Free. SMS from Personal 5K. Slack, Teams, Google Chat and Discord on Business", source: "https://visualping.io/pricing" },
      { key: "screenshots", them: "Yes: before-and-after screenshots with the change highlighted", source: "https://visualping.io/" },
      { key: "integrations", them: "REST API, MCP server, Zapier and n8n on every plan", source: "https://visualping.io/pricing" },
    ],
    suitsThem: [
      "You want a screenshot that shows exactly what changed",
      "Any edit matters, such as on a policy, a document or a competitor's page",
      "Your team needs shared workspaces and Slack or Teams alerts",
      "You need to watch pages behind a login, through its Chrome extension",
    ],
    suitsUs: [
      "You are waiting for stock, a price or a new listing, not any change",
      "You would rather describe the item than mark an area of the page",
      "You want one product watched across several shops with Find a product",
      `You want a short burst: ${sprint().name} is ${price(sprint())}, with nothing to cancel`,
    ],
    theyDoBetter: [
      "Screenshots. Visualping shows before-and-after images with the change highlighted. PageAlert has no screenshot comparison.",
      `A bigger free plan by page count: 5 pages, where PageAlert's free plan has ${monitors(free())}.`,
      `Faster top-end checks: every 2 minutes, where PageAlert's fastest is a ${interval(max())}.`,
      "More places to send alerts: webhooks, Zapier and n8n on every plan, and Slack, Teams and Discord on Business.",
      "Pages behind a login. Its Chrome extension can watch pages that need 2FA or SSO. PageAlert cannot read pages behind a login.",
    ],
    faq: [
      {
        q: "Is PageAlert a good Visualping alternative?",
        a: "Yes, if you mostly watch shop pages, listings or job boards and want an alert when something specific appears. If you need screenshots of every change, or team features, Visualping is the better fit.",
      },
      {
        q: "Is PageAlert cheaper than Visualping?",
        a: `Visualping's cheapest paid plan is $14 a month for 10 pages and 1,000 checks a month. PageAlert's ${planSentence(pro())}. ${sprint().name} is ${price(sprint())} for ${monitors(sprint())}. Both have a free plan.`,
      },
      {
        q: "Does PageAlert show screenshots of changes?",
        a: "No. PageAlert reads the text on the page and tells you which item matched, with its price and a link. If you need a picture of the change, Visualping does that.",
      },
      { q: "Can I move my Visualping monitors to PageAlert?", a: NO_IMPORT },
    ],
  },
  {
    slug: "distill",
    name: "Distill",
    website: "https://distill.io",
    checked: "2026-12-14",
    title: "Distill.io alternative: PageAlert vs Distill",
    description:
      "PageAlert vs Distill.io: free plans, prices, check speed and alerts compared. Distill gives you selectors and local checks; PageAlert reads the page with AI.",
    summary:
      "Distill runs checks in your browser and in its cloud, and you pick elements or write selectors. PageAlert reads the page with AI from a plain-English description.",
    intro: [
      "Distill.io has run since 2009. It works as a browser extension, a desktop and phone app, and a cloud service. You click the part of a page to watch, or write CSS, XPath or JavaScript selectors. An AI assistant can also set up a monitor from a request.",
      "PageAlert runs every check on its own servers, so nothing needs to stay open. You describe what you want in plain English. AI reads the page into items with names, prices and stock, and alerts you when one matches.",
      "Distill gives you more control. PageAlert asks for less setup. The facts below come from Distill's own site.",
    ],
    rows: [
      { key: "free", them: "Yes: 25 monitors, 5 of them in the cloud. 1,000 cloud checks a month, every 6 hours at most in the cloud", source: "https://distill.io/pricing/" },
      { key: "paid", them: "Starter: $15/month, or $12/month billed yearly (50 monitors, 30,000 cloud checks a month, every 10 minutes)", source: "https://distill.io/pricing/" },
      { key: "fastest", them: "Cloud: every 2 minutes on its top plan. Local: every 5 seconds, while your browser or app is open", source: "https://distill.io/pricing/" },
      { key: "setup", them: "Click part of the page, or write CSS, XPath or JavaScript selectors. An AI assistant can set up a monitor from a request", source: "https://distill.io/features/" },
      { key: "shop", them: "Price threshold alerts, such as when a price drops below $150", source: "https://distill.io/" },
      { key: "channels", them: "Browser pop-up and sound with no account. Email and push on Free. SMS, Slack, Discord, Teams and webhooks on paid plans", source: "https://distill.io/features/" },
      { key: "integrations", them: "Webhooks that connect to Zapier and n8n", source: "https://distill.io/features/" },
    ],
    suitsThem: [
      "You want checks every few seconds, run from your own browser",
      "You know exactly which element to watch and like writing selectors",
      "You want a desktop or phone app as well as the cloud",
      "You need Slack, Teams or webhook alerts",
    ],
    suitsUs: [
      "You don't want to pick elements or write selectors",
      "You want checks to run with your computer off",
      "You are waiting for stock, a price or a new listing",
      "You want one product watched across several shops with Find a product",
    ],
    theyDoBetter: [
      "Local checks. Distill can check every 5 seconds from your browser or desktop app. PageAlert's fastest check is a " + interval(max()) + ", always from its servers.",
      `More monitors on the free plan: 25, 5 of them in the cloud. PageAlert's free plan has ${monitors(free())}.`,
      "Fine control. CSS, XPath and JavaScript selectors let you say exactly what to watch, which suits pages where AI reading is overkill.",
      "More places to send alerts on paid plans: Slack, Discord, Teams and webhooks.",
      "A long track record. Distill has run since 2009.",
    ],
    faq: [
      {
        q: "Is PageAlert a good Distill alternative?",
        a: "Yes, if you'd rather describe what you want than pick elements, and you mostly watch shops, listings or job boards. If you want local checks every few seconds or full selector control, stay with Distill.",
      },
      {
        q: "Do I need CSS selectors or XPath with PageAlert?",
        a: "No. You describe what you want, such as \"back in stock\" or \"under $300\". AI learns how the page is laid out and reads it again from time to time, so a redesign doesn't break your monitor.",
      },
      {
        q: "Does PageAlert run in my browser like Distill?",
        a: "No. Every check runs on PageAlert's servers, so your computer can be off. The trade-off: PageAlert can't read pages behind a login.",
      },
      {
        q: "How do the prices compare?",
        a: `Distill's Starter plan is $15 a month, or $12 a month billed yearly, for 50 monitors. PageAlert's ${planSentence(pro())}. ${sprint().name} is ${price(sprint())}, with no subscription.`,
      },
    ],
  },
  {
    slug: "changedetection-io",
    name: "changedetection.io",
    website: "https://changedetection.io",
    checked: "2026-12-14",
    title: "changedetection.io alternative: PageAlert compared",
    description:
      "PageAlert vs changedetection.io: self-hosted vs hosted, price, setup and restock alerts compared. See where changedetection.io is stronger and who each suits.",
    summary:
      "changedetection.io is open source and free to self-host, with filters for every case. PageAlert is hosted: paste a link and say what you want.",
    intro: [
      "changedetection.io is open-source software. You can run it on your own server for free, or use the hosted version for $8.99 a month. It has CSS and XPath filters, Browser Steps to log in or add to a cart, restock and price alerts, and over 170 alert services. You can bring your own AI key to set alert rules in plain words.",
      "PageAlert is a hosted service with less to set up. You paste a link and describe what you want. AI reads the page, and the first scan shows what it found straight away.",
      "If you like running your own tools, changedetection.io is hard to beat. The facts below come from its own site.",
    ],
    rows: [
      { key: "free", them: "Free to run on your own server. No free hosted plan listed", source: "https://changedetection.io/" },
      { key: "paid", them: "Hosted: $8.99/month for up to 5,000 URLs", source: "https://changedetection.io/" },
      { key: "fastest", them: "Hosted: about every 5 minutes per browser runner", source: "https://changedetection.io/" },
      { key: "setup", them: "Pick elements, or use CSS/XPath rules, trigger text and ignore text. Your own AI key can set alert rules", source: "https://changedetection.io/" },
      { key: "shop", them: "Restock alerts and price tracking", source: "https://changedetection.io/" },
      { key: "channels", them: "Over 170 services, including email, Slack, Discord, Telegram, Teams and custom endpoints", source: "https://changedetection.io/" },
      { key: "integrations", them: "API, MCP server and custom endpoint alerts", source: "https://changedetection.io/" },
      { key: "openSource", them: "Yes, Apache-2.0. Free to self-host", source: "https://changedetection.io/" },
    ],
    suitsThem: [
      "You want to self-host and keep everything on your own server",
      "You need Browser Steps to log in, search or add to a cart first",
      "You want alerts in Slack, Discord, Matrix, Home Assistant or a custom endpoint",
      "You are happy to tune filters, and you have your own AI key",
    ],
    suitsUs: [
      "You don't want to run a server or tune filters",
      "You want AI reading built in, with no API key of your own",
      "You want one product watched across several shops with Find a product",
      "You want phone push and text alerts without extra setup",
    ],
    theyDoBetter: [
      "Self-hosting. It is free on your own server, and your data stays with you. PageAlert's code is public, but it has no supported self-hosted setup.",
      "Pages behind a login. Browser Steps can log in, search and add to a cart before it checks. PageAlert can't read pages behind a login.",
      "Alert channels. Over 170 services, against PageAlert's email, push, Telegram and text.",
      "Price for volume. The hosted plan covers up to 5,000 URLs for $8.99 a month.",
      "Filters. CSS, XPath, trigger text and ignore text give you exact control.",
    ],
    faq: [
      {
        q: "Is PageAlert a good changedetection.io alternative?",
        a: "Yes, if you want a hosted tool where you describe what you want and AI does the rest. If you want to self-host, or need logins and custom filters, changedetection.io is the better fit.",
      },
      {
        q: "Is PageAlert open source too?",
        a: "Yes, its code is on GitHub under the MIT licence. It is built to run as a hosted service, though, and there is no supported self-hosted setup.",
      },
      {
        q: "Do I need my own AI key for PageAlert?",
        a: `No. AI reading is part of every plan, including Free. The free plan gives you ${freePlanSummary()}.`,
      },
      { q: "Can I move my changedetection.io watches to PageAlert?", a: NO_IMPORT },
    ],
  },
  {
    slug: "pagecrawl",
    name: "PageCrawl",
    website: "https://pagecrawl.io",
    checked: "2026-12-14",
    title: "PageCrawl alternative: PageAlert vs PageCrawl.io",
    description:
      "PageAlert vs PageCrawl.io: free plans, prices, price and stock tracking, and alerts compared. See where PageCrawl is stronger and who PageAlert suits.",
    summary:
      "PageCrawl covers many pages cheaply, with screenshots, documents and lots of integrations. PageAlert focuses on shops, with Find a product across stores.",
    intro: [
      "PageCrawl.io has run since 2018. You watch a whole page or click the parts that matter. It has monitor types for prices and stock, AI summaries and an importance score, screenshots, and checks on PDF, Word and Excel files.",
      "PageAlert focuses on shops, listings and job boards. You describe what you want in plain English, and AI reads the page into items with names, prices and stock. Find a product lets you type a product name and watch it across the shops that sell it.",
      "Both track prices and stock. They differ in setup, price and extras. The facts below come from PageCrawl's own site.",
    ],
    rows: [
      { key: "free", them: "Yes: 6 pages, 220 check credits a month, every 60 minutes at most, 90 days of history", source: "https://pagecrawl.io/pricing" },
      { key: "paid", them: "Standard: $8/month for 100 pages, or $6.67/month billed yearly (15,000 checks a month, every 15 minutes)", source: "https://pagecrawl.io/pricing" },
      { key: "setup", them: "Watch the whole page or click the parts that matter. AI Extract pulls out data you describe in plain language", source: "https://pagecrawl.io/help/what-to-track/article/available-tracked-monitoring-types" },
      { key: "shop", them: "Price and Availability monitor types, with a price chart and alerts when a price crosses your limit", source: "https://pagecrawl.io/help/what-to-track/article/available-tracked-monitoring-types" },
      { key: "channels", them: "Email, Slack, Discord, Telegram, Teams and webhooks on every plan. Push through its phone app", source: "https://pagecrawl.io/pricing" },
      { key: "screenshots", them: "Yes: visual checks with the changed area marked", source: "https://pagecrawl.io/" },
      { key: "integrations", them: "API, MCP server, Zapier, n8n, Make and Google Sheets on every plan", source: "https://pagecrawl.io/pricing" },
    ],
    suitsThem: [
      "You watch many pages and want the lowest price per page",
      "You want screenshots of what changed",
      "You need to watch PDF, Word or Excel files",
      "You want Zapier, Sheets or webhooks on the free plan",
    ],
    suitsUs: [
      "You want to type a product name and have PageAlert find the shops",
      "You'd rather describe what you want than pick parts of the page",
      "You want text message alerts on a paid plan",
      `You want a short burst: ${sprint().name} is ${price(sprint())}, with nothing to cancel`,
    ],
    theyDoBetter: [
      `A bigger free plan: 6 pages, with Slack, Discord and webhooks included. PageAlert's free plan has ${monitors(free())}.`,
      "Price per page. $8 a month covers 100 pages.",
      "Screenshots and documents. PageCrawl marks the changed area on a screenshot and can watch PDF, Word and Excel files.",
      "Integrations. Zapier, n8n, Make, Google Sheets and webhooks come on every plan.",
    ],
    faq: [
      {
        q: "Is PageAlert a good PageCrawl alternative?",
        a: "Yes, if you mostly track products and want to describe them in plain English, or want one product watched across several shops. If you need many pages, screenshots or documents, PageCrawl is the better fit.",
      },
      {
        q: "Can PageAlert find the shops that sell a product?",
        a: "Yes. Find a product takes a product name, finds shops that sell it, and watches its price and stock across them. You don't need a link to start.",
      },
      {
        q: "How do the prices compare?",
        a: `PageCrawl's Standard plan is $8 a month for 100 pages. PageAlert's ${planSentence(pro())}. ${sprint().name} is ${price(sprint())}, with no subscription.`,
      },
      { q: "Can I move my PageCrawl monitors to PageAlert?", a: NO_IMPORT },
    ],
  },
];
