import type { FaqEntry } from "@/lib/faq";

export const PC_PARTS_URL = "https://pagealert.io/pc-parts";
export const PC_PARTS_TITLE = "GPU, RAM and SSD price alerts for PC builders | PageAlert";
export const PC_PARTS_DESCRIPTION =
  "PC part prices are high and change every week. Pick a ready-made monitor for a GPU, DDR5 kit, SSD or CPU and get an alert when it hits your price or restocks.";

export type PartCategory = "gpu" | "ram" | "ssd" | "cpu" | "pc";
export type AlertKind = "price" | "stock";

export const CATEGORY_LABELS: Record<PartCategory, string> = {
  gpu: "Graphics cards",
  ram: "Memory",
  ssd: "Storage",
  cpu: "Processors",
  pc: "Whole PCs",
};

interface TemplateBase {
  id: string;
  category: PartCategory;
  /** The monitor's name. For a product, also the search Find a product runs. */
  name: string;
  prompt: string;
  /** The badges on the card. The prompt is what sets the alerts; a test holds the two together. */
  alerts: AlertKind[];
}

/** One shop's listing or search page, watched as a single monitor. */
export interface PageTemplate extends TemplateBase {
  kind: "page";
  shop: string;
  region: "UK" | "US";
  url: string;
}

/** One item, which Find a product looks up at shops in the visitor's own region. */
export interface ProductTemplate extends TemplateBase {
  kind: "product";
}

export type PartTemplate = PageTemplate | ProductTemplate;

/**
 * Every shop page here was read through the scraper on the `checked` day in
 * PRICE_FACTS. Shops that blocked it then (Newegg, Micro Center, Overclockers
 * UK, Box, CCL, Novatech) are left out. Each price target is under the
 * cheapest in-stock price that day, so a match is a price nobody could buy at
 * then. The gap varies: 5% for the RTX 5070 Ti at Scan, 19% for the RTX 5080 at
 * B&H, where $1,750 is just over the cheapest listed card, which was out of stock.
 */
export const PART_TEMPLATES: PartTemplate[] = [
  {
    id: "rtx-5080-scan",
    kind: "page",
    category: "gpu",
    name: "RTX 5080 at Scan",
    shop: "Scan",
    region: "UK",
    url: "https://www.scan.co.uk/shop/gaming/gpu-nvidia-gaming/geforce-rtx-5080-graphics-cards",
    prompt: "RTX 5080 graphics cards that are in stock and under £1,500",
    alerts: ["price", "stock"],
  },
  {
    id: "rtx-5070-ti-scan",
    kind: "page",
    category: "gpu",
    name: "RTX 5070 Ti at Scan",
    shop: "Scan",
    region: "UK",
    url: "https://www.scan.co.uk/shop/gaming/gpu-nvidia-gaming/geforce-rtx-5070-ti-graphics-cards",
    prompt: "RTX 5070 Ti graphics cards that are in stock and under £1,250",
    alerts: ["price", "stock"],
  },
  {
    id: "rx-9070-xt-scan",
    kind: "page",
    category: "gpu",
    name: "RX 9070 XT at Scan",
    shop: "Scan",
    region: "UK",
    url: "https://www.scan.co.uk/shop/gaming/gpu-amd-gaming/amd-radeon-rx-9070-xt-graphics-cards",
    prompt: "RX 9070 XT graphics cards that are in stock and under £850",
    alerts: ["price", "stock"],
  },
  {
    id: "rtx-5080-bh",
    kind: "page",
    category: "gpu",
    name: "RTX 5080 at B&H",
    shop: "B&H",
    region: "US",
    url: "https://www.bhphotovideo.com/c/search?q=rtx%205080%20graphics%20card",
    prompt: "RTX 5080 graphics cards that are in stock and under $1,750. Cards only, not whole PCs.",
    alerts: ["price", "stock"],
  },
  {
    id: "rx-9070-xt-bh",
    kind: "page",
    category: "gpu",
    name: "RX 9070 XT at B&H",
    shop: "B&H",
    region: "US",
    url: "https://www.bhphotovideo.com/c/search?q=rx%209070%20xt",
    prompt: "RX 9070 XT graphics cards that are in stock and under $1,000. Cards only, not whole PCs.",
    alerts: ["price", "stock"],
  },
  {
    id: "ddr5-32gb-scan",
    kind: "page",
    category: "ram",
    name: "32GB DDR5-6000 kits at Scan",
    shop: "Scan",
    region: "UK",
    url: "https://www.scan.co.uk/shop/computer-hardware/memory-ram/ddr5-single-dual-channel-6000mhzplus",
    prompt: "32GB (2x16GB) DDR5 6000MHz memory kits under £400",
    alerts: ["price"],
  },
  {
    id: "ddr5-32gb-bh",
    kind: "page",
    category: "ram",
    name: "32GB DDR5-6000 kits at B&H",
    shop: "B&H",
    region: "US",
    url: "https://www.bhphotovideo.com/c/search?q=ddr5%2032gb%206000%20desktop%20memory%20kit",
    prompt: "32GB (2x16GB) DDR5 6000 desktop memory kits that are in stock and under $400",
    alerts: ["price", "stock"],
  },
  {
    id: "nvme-2tb-scan",
    kind: "page",
    category: "ssd",
    name: "2TB NVMe SSDs at Scan",
    shop: "Scan",
    region: "UK",
    url: "https://www.scan.co.uk/shop/computer-hardware/solid-state-drives/ssd-m2-pcie-40-nvme",
    prompt: "2TB M.2 NVMe SSDs under £200",
    alerts: ["price"],
  },
  {
    id: "samsung-990-pro-2tb",
    kind: "product",
    category: "ssd",
    name: "Samsung 990 Pro 2TB",
    prompt: "Tell me when the price drops or it comes back in stock",
    alerts: ["price", "stock"],
  },
  {
    id: "ryzen-7-9800x3d",
    kind: "product",
    category: "cpu",
    name: "AMD Ryzen 7 9800X3D",
    prompt: "Tell me when the price drops or it comes back in stock",
    alerts: ["price", "stock"],
  },
  {
    id: "core-ultra-7-270k-plus-bh",
    kind: "page",
    category: "cpu",
    name: "Core Ultra 7 270K Plus at B&H",
    shop: "B&H",
    region: "US",
    url: "https://www.bhphotovideo.com/c/search?q=core%20ultra%207%20270k%20plus",
    prompt:
      "Intel Core Ultra 7 270K Plus processor that is in stock and under $260. The processor on its own, not a motherboard kit.",
    alerts: ["price", "stock"],
  },
  {
    id: "gaming-pc-ebuyer",
    kind: "page",
    category: "pc",
    name: "RTX 5070 gaming PCs at Ebuyer",
    shop: "Ebuyer",
    region: "UK",
    url: "https://www.ebuyer.com/search?q=rtx+5070+gaming+pc",
    prompt: "Gaming PCs with an RTX 5070 or better graphics card, under £1,900",
    alerts: ["price"],
  },
];

/** The dashboard link that opens the create sheet with this template filled in. */
export function templateHref(template: PartTemplate): string {
  const params: Record<string, string> =
    template.kind === "page"
      ? { try: template.url, prompt: template.prompt, name: template.name }
      : { find: template.name, prompt: template.prompt };
  return `/dashboard?${new URLSearchParams(params)}`;
}

/** Sign-up, then on to `path`. */
export function signUpHref(path: string): string {
  return `/login?${new URLSearchParams({ mode: "signup", next: path })}`;
}

export interface Source {
  label: string;
  url: string;
  /** ISO day it was published. For a shop page, the day we read it. */
  date: string;
}

export interface PriceFact {
  heading: string;
  /** Two or three words for the card's headline */
  trend: string;
  body: string;
  sources: Source[];
}

/**
 * What prices were doing on the `checked` day. Dated on the page, because it
 * goes stale: read the sources again before changing a word, and move the day.
 */
export const PRICE_FACTS: { checked: string; facts: PriceFact[] } = {
  checked: "2026-12-23",
  facts: [
    {
      heading: "Graphics cards",
      trend: "Far above launch price",
      body: "Every current NVIDIA and AMD card sells for more than its launch price. NVIDIA launched the RTX 5080 at $999. US price trackers put it near $2,000 in December. Listings change from week to week, and the cheapest card is often the one out of stock.",
      sources: [
        { label: "TechFuelHQ, GPU prices against launch price", url: "https://techfuelhq.com/articles/when-will-gpu-prices-drop/", date: "2026-12-20" },
        { label: "Capital & Compute, RTX 50 price tracker", url: "https://capitalandcompute.net/gpu-prices/nvidia/", date: "2026-12-02" },
        { label: "B&H, RTX 5080 listings", url: "https://www.bhphotovideo.com/c/search?q=rtx%205080%20graphics%20card", date: "2026-12-23" },
      ],
    },
    {
      heading: "DDR5 memory",
      trend: "At a record high",
      body: "DDR5 kit prices reached an all-time high in December 2026. The cheapest 32GB DDR5-6000 kits cost about $430 to $440 in the US. Memory chip prices on the spot market have fallen for five weeks, but kits in shops have not followed yet. TrendForce, a market analyst, expects the contract prices that makers pay to level off in late 2027 and fall in 2028.",
      sources: [
        { label: "PC Games Hardware, DDR5 prices in December 2026", url: "https://www.pcgameshardware.de/RAM-Hardware-154108/Specials/DDR5-prices-December-2026-RAM-barometer-1562045/", date: "2026-12-07" },
        { label: "Notebookcheck, DDR5 RAM stays near $440", url: "https://www.notebookcheck.net/DDR5-RAM-stays-near-440-as-TrendForce-sees-2028-drop.1470130.0.html", date: "2026-12-06" },
        { label: "PC Gamer, five weeks of DDR5 spot price drops", url: "https://www.pcgamer.com/hardware/memory/thats-five-weeks-of-ddr5-spot-price-drops-people-is-the-memory-crisis-coming-to-an-end-i-wish-it-were-so/", date: "2026-12-11" },
      ],
    },
    {
      heading: "SSDs",
      trend: "Wholesale falling, shops slow",
      body: "The wholesale price of NAND flash fell about 46% between 19 October and 7 December 2026. SSDs in shops still cost far more than a year ago. TrendForce expects contract prices to fall by up to 5% in early 2027, so shop prices should come down slowly.",
      sources: [
        { label: "Wccftech, NAND flash spot prices", url: "https://wccftech.com/nand-flash-spot-prices-plummet-by-over-20-in-a-single-week-as-sellers-rush-to-dump-inventory-offering-renewed-hope-for-cheaper-ssds-in-2027/", date: "2026-12-09" },
        { label: "XenoSpectrum, NAND spot prices and SSD shop prices", url: "https://xenospectrum.com/en/nand-spot-akiba-ssd-price-gap/", date: "2026-12-09" },
        { label: "TrendForce, memory spot price update", url: "https://www.trendforce.com/news/2026/12/16/insights-memory-spot-price-update-ddr5-prices-fall-5-28-nand-price-declines-expected-to-moderate/", date: "2026-12-16" },
      ],
    },
  ],
};

export interface BoardRow {
  title: string;
  /** Pence. Null where the shop shows no price until the card is back. */
  price: number | null;
  status: "In stock" | "Pre-order" | "Notify me";
}

/**
 * The first scan of the RTX 5080 template, run through the production scraper
 * and AI on the `scanned` day: the counts it returned, and six of its rows.
 */
export const SCAN_BOARD: {
  templateId: string;
  scanned: string;
  cardsRead: number;
  inStock: number;
  /** Pence */
  target: number;
  rows: BoardRow[];
} = {
  templateId: "rtx-5080-scan",
  scanned: "2026-12-23",
  cardsRead: 42,
  inStock: 16,
  target: 150000,
  rows: [
    { title: "ZOTAC RTX 5080 SOLID CORE OC 16GB", price: 168998, status: "In stock" },
    { title: "ASUS PRIME RTX 5080 16GB EVO OC", price: 169999, status: "In stock" },
    { title: "PALIT RTX 5080 16GB INFINITY 3", price: 169999, status: "In stock" },
    { title: "MSI RTX 5080 16GB VENTUS 3X OC", price: 174998, status: "In stock" },
    { title: "Gigabyte AORUS RTX 5080 XTREME WATERFORCE 16GB", price: 178999, status: "Pre-order" },
    { title: "ASUS PRIME RTX 5080 16GB", price: null, status: "Notify me" },
  ],
};

export interface ScanExample {
  templateId: string;
  /** ISO day PageAlert ran this first scan */
  scanned: string;
  /** What the scan read, such as "24 cards" */
  read: string;
  findings: string[];
  outcome: string;
}

/**
 * First scans of three templates above, run through the production scraper
 * and AI on the `scanned` day. The numbers are what it returned, not samples.
 */
export const SCAN_EXAMPLES: ScanExample[] = [
  {
    templateId: "rtx-5070-ti-scan",
    scanned: "2026-12-23",
    read: "24 cards",
    findings: [
      "9 in stock, from £1,319.99 to £1,459.99",
      "12 show no price until they are back in stock",
    ],
    outcome: "No match yet. The cheapest card in stock is £69.99 over the £1,250 target.",
  },
  {
    templateId: "rtx-5080-bh",
    scanned: "2026-12-23",
    read: "20 cards",
    findings: [
      "4 in stock, the cheapest at $2,149.99",
      "One card at $1,749.95, under the target, but out of stock",
    ],
    outcome: "No match yet. The alert comes when a card under $1,750 can be bought.",
  },
  {
    templateId: "ddr5-32gb-scan",
    scanned: "2026-12-23",
    read: "50 kits and modules",
    findings: [
      "Cheapest 32GB (2x16GB) kit: £474.98, in stock",
      "16GB kits under £400 are on the page, and are not counted as matches",
    ],
    outcome: "No match yet. The cheapest kit is £74.98 over the £400 target.",
  },
];

export const PC_PARTS_FAQ: FaqEntry[] = [
  {
    q: "Are PC part prices going down?",
    a: "Not in shops yet. In December 2026 graphics cards sell far above launch price and DDR5 kits are at a record high. Chip prices on the spot market have started to fall, but shop prices have not followed. TrendForce, a market analyst, expects the contract prices that makers pay for memory to level off in late 2027 and fall in 2028. Nobody can name the week a shop cuts a price. A monitor tells you when it happens.",
  },
  {
    q: "Which shops can PageAlert watch?",
    a: "Most shop pages that load without a login. The templates here use Scan, Ebuyer and B&H, because PageAlert read each of those pages when we checked. Some shops block automated reading, and Newegg, Micro Center and Overclockers UK did when we tried. You can paste any shop's link, and the first scan tells you within a minute whether PageAlert can read it.",
  },
  {
    q: "Can I change the price in a template?",
    a: "Yes. A template only fills in the form. Change the price, the model or the shop link before you start the monitor, and edit the prompt at any time afterwards.",
  },
  {
    q: "How fast will I hear about a restock?",
    a: "It depends on how often your plan checks. Free monitors check every 6 hours, Pro every 15 minutes and Max every 5 minutes. A card that sells out in a few minutes can come and go between two checks, so a fast-selling launch needs a paid plan, and even then an alert is not a guarantee.",
  },
  {
    q: "Can I watch a whole build?",
    a: "Yes. Make one monitor for each part and put them in a folder, such as \"PC build\". Each shop you watch uses one monitor. The free plan holds 3 monitors, so it covers the graphics card, the memory and the SSD at one shop each. Paid plans hold more.",
  },
  {
    q: "Does PageAlert buy the part for me?",
    a: "No. PageAlert sends the alert with a link to the shop page. You decide and you buy. It is not a checkout bot.",
  },
];
