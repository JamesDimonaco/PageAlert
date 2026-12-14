import Link from "next/link";
import { LandingNav } from "@/components/prowl/landing-nav";

export default function CompareLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <LandingNav />

      {children}

      <footer className="border-t border-border/30 bg-card/20">
        <nav className="mx-auto flex max-w-5xl flex-wrap items-center gap-6 px-4 py-10 text-xs text-muted-foreground sm:px-6">
          <Link href="/" className="hover:text-foreground transition-colors">Home</Link>
          <Link href="/pricing" className="hover:text-foreground transition-colors">Pricing</Link>
          <Link href="/vs" className="hover:text-foreground transition-colors">Compare</Link>
          <Link href="/changelog" className="hover:text-foreground transition-colors">Changelog</Link>
          <Link href="/privacy" className="hover:text-foreground transition-colors">Privacy Policy</Link>
          <Link href="/terms" className="hover:text-foreground transition-colors">Terms of Service</Link>
        </nav>
      </footer>
    </div>
  );
}
