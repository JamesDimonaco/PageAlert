import Link from "next/link";

/** The footer for marketing pages other than the home page, which has its own. */
export function SiteFooter() {
  return (
    <footer className="border-t border-border/30 bg-card/20">
      <nav className="mx-auto flex max-w-5xl flex-wrap items-center gap-6 px-4 py-10 text-xs text-muted-foreground sm:px-6">
        <Link href="/" className="hover:text-foreground transition-colors">Home</Link>
        <Link href="/pricing" className="hover:text-foreground transition-colors">Pricing</Link>
        <Link href="/pc-parts" className="hover:text-foreground transition-colors">PC parts</Link>
        <Link href="/vs" className="hover:text-foreground transition-colors">Compare</Link>
        <Link href="/changelog" className="hover:text-foreground transition-colors">Changelog</Link>
        <Link href="/privacy" className="hover:text-foreground transition-colors">Privacy Policy</Link>
        <Link href="/terms" className="hover:text-foreground transition-colors">Terms of Service</Link>
      </nav>
    </footer>
  );
}
