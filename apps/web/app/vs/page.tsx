import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { buttonVariants } from "@/components/ui/button-variants";
import { COMPARE_URL, COMPARISONS } from "@/lib/comparisons";

const TITLE = "Website change monitor alternatives: PageAlert compared";
const DESCRIPTION =
  "PageAlert compared with Visualping, Distill.io, changedetection.io and PageCrawl: prices, check speed, alerts, and where each tool is stronger.";

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  alternates: { canonical: COMPARE_URL },
  openGraph: { title: TITLE, description: DESCRIPTION, url: COMPARE_URL, siteName: "PageAlert", type: "website", locale: "en_US" },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, site: "@pagealert", creator: "@pagealert" },
};

const jsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "CollectionPage",
      "@id": COMPARE_URL,
      url: COMPARE_URL,
      name: TITLE,
      description: DESCRIPTION,
      breadcrumb: { "@id": `${COMPARE_URL}#breadcrumb` },
      hasPart: COMPARISONS.map((c) => ({ "@id": `${COMPARE_URL}/${c.slug}` })),
    },
    {
      "@type": "BreadcrumbList",
      "@id": `${COMPARE_URL}#breadcrumb`,
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Home", item: "https://pagealert.io" },
        { "@type": "ListItem", position: 2, name: "Compare", item: COMPARE_URL },
      ],
    },
  ],
};

export default function CompareIndexPage() {
  return (
    <main id="main" className="mx-auto w-full max-w-3xl flex-1 px-4 py-12 sm:px-6 sm:py-16">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />

      <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">PageAlert compared with other website monitors</h1>
      <div className="mt-6 space-y-4 leading-relaxed text-muted-foreground">
        <p>
          Most website monitors ask you to pick part of a page, then tell you when it changes. PageAlert works the
          other way. You describe what you are waiting for in plain English, and AI reads the page for it.
        </p>
        <p>
          That suits shop pages: stock, prices and new listings. It suits some jobs less well. Each page below says
          where the other tool is the better choice. Their facts come from their own sites, with the date we
          checked.
        </p>
      </div>

      <ul className="mt-10 space-y-4">
        {COMPARISONS.map((c) => (
          <li key={c.slug}>
            <Link
              href={`/vs/${c.slug}`}
              className="group block rounded-xl border border-border/30 bg-card/50 p-6 transition-colors hover:border-primary/40"
            >
              <h2 className="flex items-center justify-between text-lg font-semibold">
                PageAlert vs {c.name}
                <ArrowRight className="h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{c.summary}</p>
            </Link>
          </li>
        ))}
      </ul>

      <Link href="/login?mode=signup" className={buttonVariants({ className: "mt-10 gap-2" })}>
        Try PageAlert free
        <ArrowRight className="h-4 w-4" />
      </Link>
    </main>
  );
}
