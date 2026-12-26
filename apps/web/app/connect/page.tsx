import type { Metadata } from "next";
import Link from "next/link";
import { ConfirmEmailBanner } from "@/components/prowl/confirm-email";
import { ConnectSteps } from "@/components/prowl/connect-steps";
import { LandingNav } from "@/components/prowl/landing-nav";
import { SiteFooter } from "@/components/prowl/site-footer";

const URL = "https://pagealert.io/connect";
const TITLE = "Ask Claude to watch a page for you | PageAlert";
const DESCRIPTION =
  "Connect PageAlert to Claude, ChatGPT, Claude Code or Cursor. Ask for a price or stock alert in your chat, and PageAlert keeps checking the page.";

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  alternates: { canonical: URL },
  openGraph: { title: TITLE, description: DESCRIPTION, url: URL, siteName: "PageAlert", type: "website", locale: "en_US" },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, site: "@pagealert", creator: "@pagealert" },
};

const PROMPTS = [
  "Watch this page and tell me when it drops under £1,500.",
  "Tell me when this is back in stock.",
  "Find shops in the UK that sell the Sony WH-1000XM5, and watch the price in the best three.",
  "What has PageAlert found since Monday?",
  "Pause my graphics card monitor.",
];

const link = "text-primary underline underline-offset-4";

export default function ConnectPage() {
  return (
    <div className="flex min-h-screen flex-col">
      <LandingNav />

      <main id="main" className="mx-auto w-full max-w-3xl flex-1 px-4 py-12 sm:px-6 sm:py-16">
        <h1 className="text-3xl font-bold tracking-tight text-balance sm:text-4xl">Ask Claude to watch it for you</h1>
        <p className="mt-4 text-lg leading-relaxed text-muted-foreground">
          Connect PageAlert once, then ask in the chat you already have open. PageAlert keeps checking the page after
          you close it, and alerts you by email, push or Telegram.
        </p>

        <div className="mt-10">
          <ConfirmEmailBanner />
        </div>

        <section className="rounded-xl border border-border bg-card p-5 sm:p-6">
          <h2 className="mb-4 text-lg font-semibold">Connect your AI app</h2>
          <ConnectSteps />
          <p className="mt-4 text-sm text-muted-foreground">
            You sign in with your PageAlert account.{" "}
            <Link href="/login?mode=signup&next=/connect" className={link}>
              Create one free
            </Link>
            , with no card.
          </p>
        </section>

        <section className="mt-12">
          <h2 className="text-xl font-semibold">What to ask</h2>
          <p className="mt-2 text-sm text-muted-foreground">To watch a page, paste its link with your message.</p>
          <ul className="mt-4 space-y-2">
            {PROMPTS.map((prompt) => (
              <li key={prompt} className="rounded-lg border border-border bg-card/50 px-4 py-3 text-sm">
                &ldquo;{prompt}&rdquo;
              </li>
            ))}
          </ul>
        </section>

        <section className="mt-12 space-y-3 text-sm leading-relaxed text-muted-foreground">
          <h2 className="text-xl font-semibold text-foreground">What it can do</h2>
          <ul className="list-disc space-y-2 pl-5">
            <li>
              <strong className="text-foreground">Read:</strong> your monitors and products, the items they matched, and
              your recent alerts.
            </li>
            <li>
              <strong className="text-foreground">Add:</strong> try a page before you watch it, create a monitor, find a
              product across shops, and make folders.
            </li>
            <li>
              <strong className="text-foreground">Change:</strong> edit, pause and resume monitors and products, and
              delete monitors. PageAlert marks these as changes, so your app can ask you first.
            </li>
          </ul>
        </section>

        <section className="mt-12 space-y-3 text-sm leading-relaxed text-muted-foreground">
          <h2 className="text-xl font-semibold text-foreground">Limits</h2>
          <p>
            The same as on the website. Free covers 3 monitors, checked every 6 hours, and each shop counts as one. Paid
            plans have more monitors and faster checks: see <Link href="/pricing" className={link}>pricing</Link>.
          </p>
          <p>
            PageAlert can&apos;t read a page behind a login, and some sites with strong bot protection block it. For
            one page, the first scan tells you straight away. For a product in several shops, ask how it went after a
            minute.
          </p>
        </section>

        <section className="mt-12 space-y-3 text-sm leading-relaxed text-muted-foreground">
          <h2 className="text-xl font-semibold text-foreground">Your data</h2>
          <p>
            Your AI app never sees your password. To cut it off, go to Settings, then Connect AI, and select the bin
            beside its name. It stops working straight away. The{" "}
            <Link href="/privacy" className={link}>
              privacy policy
            </Link>{" "}
            has the detail.
          </p>
        </section>

        <section className="mt-12 space-y-3 text-sm leading-relaxed text-muted-foreground">
          <h2 className="text-xl font-semibold text-foreground">Help</h2>
          <p>
            If it won&apos;t connect, remove PageAlert from your app, add it again and sign in. Still stuck? Email{" "}
            <a href="mailto:dimonaco.james@gmail.com" className={link}>
              dimonaco.james@gmail.com
            </a>
            .
          </p>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
