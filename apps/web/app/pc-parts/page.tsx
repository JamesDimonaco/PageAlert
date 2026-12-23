import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Bell, PackageCheck, TrendingDown } from "lucide-react";
import { buttonVariants } from "@/components/ui/button-variants";
import { LandingNav } from "@/components/prowl/landing-nav";
import { PartTemplateLink } from "@/components/prowl/part-template-link";
import { SiteFooter } from "@/components/prowl/site-footer";
import { buildFaqJsonLd } from "@/lib/faq";
import { formatDay, formatPrice } from "@/lib/format";
import {
  CATEGORY_LABELS,
  PART_TEMPLATES,
  PC_PARTS_DESCRIPTION,
  PC_PARTS_FAQ,
  PC_PARTS_TITLE,
  PC_PARTS_URL,
  PRICE_FACTS,
  SCAN_BOARD,
  SCAN_EXAMPLES,
  type BoardRow,
  type PartTemplate,
} from "@/lib/pc-parts";

export const metadata: Metadata = {
  title: { absolute: PC_PARTS_TITLE },
  description: PC_PARTS_DESCRIPTION,
  alternates: { canonical: PC_PARTS_URL },
  openGraph: { title: PC_PARTS_TITLE, description: PC_PARTS_DESCRIPTION, url: PC_PARTS_URL, siteName: "PageAlert", type: "website", locale: "en_US" },
  twitter: { card: "summary_large_image", title: PC_PARTS_TITLE, description: PC_PARTS_DESCRIPTION, site: "@pagealert", creator: "@pagealert" },
};

const jsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebPage",
      "@id": PC_PARTS_URL,
      url: PC_PARTS_URL,
      name: PC_PARTS_TITLE,
      description: PC_PARTS_DESCRIPTION,
      dateModified: PRICE_FACTS.checked,
      breadcrumb: { "@id": `${PC_PARTS_URL}#breadcrumb` },
      about: { "@id": "https://pagealert.io/#app" },
    },
    {
      "@type": "BreadcrumbList",
      "@id": `${PC_PARTS_URL}#breadcrumb`,
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Home", item: "https://pagealert.io" },
        { "@type": "ListItem", position: 2, name: "PC parts", item: PC_PARTS_URL },
      ],
    },
    { "@type": "FAQPage", "@id": `${PC_PARTS_URL}#faq`, mainEntity: buildFaqJsonLd(PC_PARTS_FAQ) },
  ],
};

function template(id: string): PartTemplate {
  const found = PART_TEMPLATES.find((t) => t.id === id);
  if (!found) throw new Error(`No template ${id}`);
  return found;
}

const pounds = (pence: number) => formatPrice(pence / 100, "GBP");

const STATUS_STYLE: Record<BoardRow["status"], string> = {
  "In stock": "text-success",
  "Pre-order": "text-warning",
  "Notify me": "text-muted-foreground",
};

const ALERT_BADGES = {
  price: { label: "Price alert", icon: TrendingDown },
  stock: { label: "Stock alert", icon: PackageCheck },
};

const STEPS = [
  {
    title: "Pick a template, or paste a shop link",
    body: "A template fills in the shop page and the prompt. Change the price to the one you would pay.",
  },
  {
    title: "PageAlert scans the page straight away",
    body: "You see every item it read, with prices and stock. If a shop blocks the scan, you find out now and not weeks later.",
  },
  {
    title: "It checks again on a schedule and alerts you",
    body: "Alerts go by email, push or Telegram, and by text message on paid plans. Each one links to the item in the shop.",
  },
];

/** The first scan of one template, drawn as the shop's price list with the target as a line. */
function ScanBoard() {
  const watched = template(SCAN_BOARD.templateId);
  return (
    <div className="min-w-0 rounded-2xl border border-border bg-card shadow-xl shadow-black/5">
      <div className="border-b border-border px-5 py-4">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 className="font-semibold">{watched.name}</h2>
          <p className="text-xs text-muted-foreground">First scan, {formatDay(SCAN_BOARD.scanned)}</p>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">&ldquo;{watched.prompt}&rdquo;</p>
      </div>

      <div className="px-5 py-3">
        <div className="flex items-center gap-3 py-1.5 text-xs font-medium text-primary">
          <span className="shrink-0">Your target</span>
          <span aria-hidden className="h-px flex-1 border-t border-dashed border-primary/60" />
          <span className="shrink-0 font-mono tabular-nums">under {pounds(SCAN_BOARD.target)}</span>
        </div>
        <ul>
          {SCAN_BOARD.rows.map((row) => (
            <li key={row.title} className="flex items-center gap-3 border-t border-border/60 py-2.5 text-sm">
              <span className="min-w-0 flex-1">
                <span className="block truncate">{row.title}</span>
                <span className={`block text-xs ${STATUS_STYLE[row.status]}`}>{row.status}</span>
              </span>
              <span className="w-20 shrink-0 text-right font-mono text-sm tabular-nums">
                {row.price === null ? <span className="text-muted-foreground">no price</span> : pounds(row.price)}
              </span>
            </li>
          ))}
        </ul>
      </div>

      <p className="border-t border-border px-5 py-4 text-sm text-muted-foreground">
        <span className="font-medium text-foreground">
          {SCAN_BOARD.cardsRead} cards read, {SCAN_BOARD.inStock} in stock, 0 matches.
        </span>{" "}
        Every price is above the line. The alert comes when one in stock goes under it.
      </p>
    </div>
  );
}

function TemplateCard({ t }: { t: PartTemplate }) {
  return (
    <li className="flex">
      <PartTemplateLink
        template={t}
        placement="grid"
        className="group flex w-full flex-col rounded-xl border border-border/60 bg-card p-5 transition-colors hover:border-primary/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
          <span>{CATEGORY_LABELS[t.category]}</span>
          <span>{t.kind === "page" ? `${t.shop}, ${t.region}` : "Shops in your region"}</span>
        </div>
        <h3 className="mt-3 text-lg font-semibold tracking-tight">{t.name}</h3>
        <p className="mt-2 flex-1 text-sm leading-relaxed text-muted-foreground">&ldquo;{t.prompt}&rdquo;</p>
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
          <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {t.alerts.map((kind) => {
              const badge = ALERT_BADGES[kind];
              return (
                <li key={kind} className="flex items-center gap-1">
                  <badge.icon className="h-3.5 w-3.5" />
                  {badge.label}
                </li>
              );
            })}
          </ul>
          <span className="flex items-center gap-1 text-sm font-medium text-primary">
            Watch this
            <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
          </span>
        </div>
      </PartTemplateLink>
    </li>
  );
}

export default function PcPartsPage() {
  const checked = formatDay(PRICE_FACTS.checked);

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      <LandingNav />

      <main id="main" className="flex-1">
        <section className="mx-auto grid max-w-6xl gap-10 px-4 py-14 sm:px-6 sm:py-20 lg:grid-cols-[1fr_1.05fr] lg:items-center lg:gap-14">
          <div className="min-w-0">
            <h1 className="text-4xl font-bold leading-[1.08] tracking-tight sm:text-5xl">
              GPU and RAM prices are high, and they keep moving.
            </h1>
            <div className="mt-6 max-w-xl space-y-4 text-lg leading-relaxed text-muted-foreground">
              <p>
                Graphics cards sell far above launch price. DDR5 is at a record high. Wholesale memory prices have
                started to fall, and shops have not followed yet.
              </p>
              <p>
                PageAlert watches the shop page for you. It alerts you when a part hits your price or comes back in
                stock.
              </p>
            </div>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:items-center">
              <PartTemplateLink
                template={template(SCAN_BOARD.templateId)}
                placement="hero"
                className={buttonVariants({ size: "lg", className: "h-12 gap-2 px-6 text-base" })}
              >
                Watch RTX 5080 prices
                <ArrowRight className="h-4 w-4" />
              </PartTemplateLink>
              <a href="#templates" className={buttonVariants({ variant: "outline", size: "lg", className: "h-12 px-6 text-base" })}>
                See all {PART_TEMPLATES.length} templates
              </a>
            </div>
            <p className="mt-4 text-sm text-muted-foreground">
              Free for 3 monitors. No credit card.{" "}
              <a href="#prices" className="underline underline-offset-4 hover:text-foreground">
                Prices checked {checked}
              </a>
              .
            </p>
          </div>

          <ScanBoard />
        </section>

        <section className="mx-auto max-w-5xl px-4 pb-14 sm:px-6 sm:pb-20">
          <h2 className="text-2xl font-bold tracking-tight">See it work in 40 seconds</h2>
          <video
            className="mt-6 aspect-video w-full rounded-xl border border-border"
            src="/video/pagealert-promo.mp4"
            poster="/video/pagealert-promo.jpg"
            controls
            playsInline
            preload="none"
            aria-label="A PageAlert monitor on an example shop, from pasting the link to the price alert. It has no sound."
          />
        </section>

        <section id="templates" className="scroll-mt-20 border-t border-border/30 bg-card/20">
          <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20">
            <div className="max-w-2xl">
              <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Ready-made monitors</h2>
              <p className="mt-3 leading-relaxed text-muted-foreground">
                Pick a part. PageAlert opens a new monitor with the shop page and the prompt filled in. Change the
                price to the one you would pay, then start it.
              </p>
            </div>
            <ul className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {PART_TEMPLATES.map((t) => (
                <TemplateCard key={t.id} t={t} />
              ))}
            </ul>
            <p className="mt-8 text-sm text-muted-foreground">
              Your shop or your part is not here?{" "}
              <Link href="/dashboard?new=1" className="text-primary underline-offset-4 hover:underline">
                Paste any shop link
              </Link>{" "}
              and say what you want in plain English.
            </p>
          </div>
        </section>

        <section className="border-t border-border/30">
          <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20">
            <div className="max-w-2xl">
              <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">What the first scan finds</h2>
              <p className="mt-3 leading-relaxed text-muted-foreground">
                We ran three more templates on {formatDay(SCAN_EXAMPLES[0]!.scanned)}. These are the results PageAlert
                returned. Nothing matched that day. No graphics card or 32GB memory kit in stock was under its target. A
                monitor waits for the day one is.
              </p>
            </div>
            <div className="mt-10 grid gap-x-10 gap-y-10 md:grid-cols-3">
              {SCAN_EXAMPLES.map((example) => (
                <article key={example.templateId} className="border-t-2 border-primary/40 pt-5">
                  <h3 className="font-semibold">{template(example.templateId).name}</h3>
                  <p className="mt-1 text-sm text-muted-foreground">Read {example.read}</p>
                  <ul className="mt-4 space-y-2 text-sm leading-relaxed">
                    {example.findings.map((finding) => (
                      <li key={finding}>{finding}</li>
                    ))}
                  </ul>
                  <p className="mt-4 text-sm leading-relaxed text-muted-foreground">{example.outcome}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section id="prices" className="scroll-mt-20 border-t border-border/30 bg-card/20">
          <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20">
            <div className="max-w-2xl">
              <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">What prices are doing</h2>
              <p className="mt-3 leading-relaxed text-muted-foreground">
                Checked on {checked}. Each claim links to where it came from.
              </p>
            </div>
            <div className="mt-10 grid gap-x-10 gap-y-10 md:grid-cols-3">
              {PRICE_FACTS.facts.map((fact) => (
                <article key={fact.heading}>
                  <p className="text-sm text-muted-foreground">{fact.heading}</p>
                  <h3 className="mt-1 text-xl font-semibold tracking-tight">{fact.trend}</h3>
                  <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{fact.body}</p>
                  <ul className="mt-4 space-y-1.5 text-xs text-muted-foreground">
                    {fact.sources.map((source) => (
                      <li key={source.url}>
                        <a href={source.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 hover:text-foreground">
                          {source.label}
                        </a>
                        , {formatDay(source.date)}
                      </li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
            <p className="mt-10 max-w-2xl text-sm leading-relaxed text-muted-foreground">
              Nobody can name the week a shop cuts a price. A monitor tells you when it happens.
            </p>
          </div>
        </section>

        <section className="border-t border-border/30">
          <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20">
            <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">How it works</h2>
            <ol className="mt-10 grid gap-x-10 gap-y-8 md:grid-cols-3">
              {STEPS.map((step, i) => (
                <li key={step.title}>
                  <span className="font-mono text-sm text-primary">{i + 1}</span>
                  <h3 className="mt-2 font-semibold">{step.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{step.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="border-t border-border/30 bg-card/20">
          <div className="mx-auto max-w-3xl px-4 py-14 sm:px-6 sm:py-20">
            <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Questions from builders</h2>
            <div className="mt-8 space-y-4">
              {PC_PARTS_FAQ.map((faq) => (
                <details key={faq.q} className="group rounded-xl border border-border/60 bg-card">
                  <summary className="flex cursor-pointer items-center justify-between p-4 text-sm font-semibold sm:p-5 sm:text-base [&::-webkit-details-marker]:hidden">
                    {faq.q}
                    <span className="ml-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-45">+</span>
                  </summary>
                  <div className="px-4 pb-4 text-sm leading-relaxed text-muted-foreground sm:px-5 sm:pb-5">{faq.a}</div>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section className="border-t border-border/30">
          <div className="mx-auto flex max-w-6xl flex-col items-start gap-6 px-4 py-14 sm:px-6 sm:py-20 md:flex-row md:items-center md:justify-between">
            <div className="max-w-xl">
              <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Start with the three parts that move most</h2>
              <p className="mt-3 leading-relaxed text-muted-foreground">
                The free plan holds 3 monitors. That is one shop each for the graphics card, the memory and the SSD.
                No credit card.
              </p>
            </div>
            <div className="flex flex-col gap-3 sm:flex-row">
              <a href="#templates" className={buttonVariants({ size: "lg", className: "h-12 gap-2 px-6 text-base" })}>
                <Bell className="h-4 w-4" />
                Pick a template
              </a>
              <Link href="/pricing" className={buttonVariants({ variant: "outline", size: "lg", className: "h-12 px-6 text-base" })}>
                See the plans
              </Link>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
