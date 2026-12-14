import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight, Check } from "lucide-react";
import { buttonVariants } from "@/components/ui/button-variants";
import { buildFaqJsonLd } from "@/lib/faq";
import { COMPARE_URL, COMPARISONS, comparisonTable, freePlanSummary, type Comparison } from "@/lib/comparisons";

export const dynamicParams = false;

export function generateStaticParams() {
  return COMPARISONS.map((c) => ({ slug: c.slug }));
}

function find(slug: string): Comparison {
  const c = COMPARISONS.find((entry) => entry.slug === slug);
  if (!c) notFound();
  return c;
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const c = find((await params).slug);
  const url = `${COMPARE_URL}/${c.slug}`;
  return {
    title: { absolute: c.title },
    description: c.description,
    alternates: { canonical: url },
    openGraph: { title: c.title, description: c.description, url, siteName: "PageAlert", type: "article", locale: "en_US" },
    twitter: { card: "summary_large_image", title: c.title, description: c.description, site: "@pagealert", creator: "@pagealert" },
  };
}

function formatDay(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

export default async function ComparisonPage({ params }: { params: Promise<{ slug: string }> }) {
  const c = find((await params).slug);
  const url = `${COMPARE_URL}/${c.slug}`;
  const rows = comparisonTable(c);
  const sources = [...new Set(rows.map((r) => r.source))];
  const others = COMPARISONS.filter((other) => other.slug !== c.slug);

  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebPage",
        "@id": url,
        url,
        name: c.title,
        description: c.description,
        dateModified: c.checked,
        breadcrumb: { "@id": `${url}#breadcrumb` },
        about: { "@id": "https://pagealert.io/#app" },
      },
      {
        "@type": "BreadcrumbList",
        "@id": `${url}#breadcrumb`,
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: "https://pagealert.io" },
          { "@type": "ListItem", position: 2, name: "Compare", item: COMPARE_URL },
          { "@type": "ListItem", position: 3, name: `PageAlert vs ${c.name}`, item: url },
        ],
      },
      { "@type": "FAQPage", "@id": `${url}#faq`, mainEntity: buildFaqJsonLd(c.faq) },
    ],
  };

  return (
    <main id="main" className="mx-auto w-full max-w-3xl flex-1 px-4 py-12 sm:px-6 sm:py-16">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />

      <nav aria-label="Breadcrumb" className="mb-8 text-xs text-muted-foreground">
        <ol className="flex flex-wrap items-center gap-1.5">
          <li><Link href="/" className="hover:text-foreground">Home</Link></li>
          <li aria-hidden>/</li>
          <li><Link href="/vs" className="hover:text-foreground">Compare</Link></li>
          <li aria-hidden>/</li>
          <li aria-current="page" className="text-foreground">PageAlert vs {c.name}</li>
        </ol>
      </nav>

      <p className="text-sm font-medium text-primary">{c.name} alternative</p>
      <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">PageAlert vs {c.name}</h1>
      <div className="mt-6 space-y-4 leading-relaxed text-muted-foreground">
        {c.intro.map((p) => <p key={p}>{p}</p>)}
      </div>
      <Link href="/login?mode=signup" className={buttonVariants({ className: "mt-8 gap-2" })}>
        Try PageAlert free
        <ArrowRight className="h-4 w-4" />
      </Link>

      <section aria-labelledby="table" className="mt-16">
        <h2 id="table" className="text-2xl font-bold tracking-tight">Features and prices side by side</h2>
        <div className="mt-6 overflow-x-auto rounded-xl border border-border/40">
          <table className="w-full min-w-[36rem] text-left text-sm">
            <caption className="sr-only">PageAlert and {c.name} compared, {c.name} facts checked {formatDay(c.checked)}</caption>
            <thead className="bg-muted/40">
              <tr>
                <th scope="col" className="w-1/4 p-3 font-semibold"><span className="sr-only">Feature</span></th>
                <th scope="col" className="p-3 font-semibold">PageAlert</th>
                <th scope="col" className="p-3 font-semibold">{c.name}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/40">
              {rows.map((row) => (
                <tr key={row.label} className="align-top">
                  <th scope="row" className="p-3 font-medium">{row.label}</th>
                  <td className="p-3 text-muted-foreground">{row.pagealert}</td>
                  <td className="p-3 text-muted-foreground">{row.them}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          {c.name} facts come from its own site, checked on {formatDay(c.checked)}. Prices change, so check their
          pricing page before you buy. Sources:{" "}
          {sources.map((s, i) => (
            <span key={s}>
              {i > 0 && ", "}
              <a href={s} rel="nofollow noopener" className="underline underline-offset-2 hover:text-foreground">
                {new URL(s).hostname + new URL(s).pathname}
              </a>
            </span>
          ))}
          .
        </p>
      </section>

      <section aria-labelledby="suits" className="mt-16">
        <h2 id="suits" className="text-2xl font-bold tracking-tight">Which one suits you</h2>
        <div className="mt-6 grid gap-6 sm:grid-cols-2">
          {[
            { heading: `Choose ${c.name} if`, items: c.suitsThem },
            { heading: "Choose PageAlert if", items: c.suitsUs },
          ].map((col) => (
            <div key={col.heading} className="rounded-xl border border-border/30 bg-card/50 p-6">
              <h3 className="font-semibold">{col.heading}</h3>
              <ul className="mt-4 space-y-3 text-sm text-muted-foreground">
                {col.items.map((item) => (
                  <li key={item} className="flex gap-2.5">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary/70" />
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      <section aria-labelledby="better" className="mt-16">
        <h2 id="better" className="text-2xl font-bold tracking-tight">Where {c.name} is stronger</h2>
        <ul className="mt-6 list-disc space-y-3 pl-5 leading-relaxed text-muted-foreground">
          {c.theyDoBetter.map((item) => <li key={item}>{item}</li>)}
        </ul>
      </section>

      <section aria-labelledby="faq" className="mt-16">
        <h2 id="faq" className="text-2xl font-bold tracking-tight">Questions</h2>
        <div className="mt-6 space-y-4">
          {c.faq.map((entry) => (
            <details key={entry.q} className="group rounded-xl border border-border/30 bg-card/50">
              <summary className="flex cursor-pointer items-center justify-between p-4 font-semibold sm:p-5 [&::-webkit-details-marker]:hidden">
                <h3 className="text-sm sm:text-base">{entry.q}</h3>
                <span aria-hidden className="ml-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-45">+</span>
              </summary>
              <p className="px-4 pb-4 text-sm leading-relaxed text-muted-foreground sm:px-5 sm:pb-5">{entry.a}</p>
            </details>
          ))}
        </div>
      </section>

      <section aria-labelledby="cta" className="mt-16 rounded-xl border border-primary/30 bg-primary/5 p-6 sm:p-8">
        <h2 id="cta" className="text-2xl font-bold tracking-tight">Try PageAlert on a page you watch</h2>
        <p className="mt-3 leading-relaxed text-muted-foreground">
          Paste a link and say what you are waiting for. The first scan shows what PageAlert found, so you know it
          can read the page. The free plan gives you {freePlanSummary()}, with no credit card.
        </p>
        <Link href="/login?mode=signup" className={buttonVariants({ className: "mt-6 gap-2" })}>
          Start free
          <ArrowRight className="h-4 w-4" />
        </Link>
      </section>

      <section aria-labelledby="more" className="mt-16">
        <h2 id="more" className="text-lg font-semibold">More comparisons</h2>
        <ul className="mt-4 flex flex-wrap gap-3 text-sm">
          {others.map((other) => (
            <li key={other.slug}>
              <Link href={`/vs/${other.slug}`} className="text-primary underline-offset-4 hover:underline">
                PageAlert vs {other.name}
              </Link>
            </li>
          ))}
          <li>
            <Link href="/pricing" className="text-primary underline-offset-4 hover:underline">PageAlert pricing</Link>
          </li>
        </ul>
      </section>
    </main>
  );
}
