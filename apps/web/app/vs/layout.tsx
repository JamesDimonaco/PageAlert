import Link from "next/link";
import { ArrowRight, Radar } from "lucide-react";
import { buttonVariants } from "@/components/ui/button-variants";

export default function CompareLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <header className="sticky top-0 z-50 border-b border-border/40 bg-background/80 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between px-4 sm:px-6">
          <Link href="/" className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10">
              <Radar className="h-5 w-5 text-primary" />
            </div>
            <span className="text-xl font-bold tracking-tight">PageAlert</span>
          </Link>
          <div className="flex items-center gap-2 sm:gap-3">
            <Link href="/login" className={buttonVariants({ variant: "ghost", size: "sm" })}>
              Sign in
            </Link>
            <Link href="/login?mode=signup" className={buttonVariants({ size: "sm", className: "gap-2" })}>
              Get started
              <ArrowRight className="hidden h-4 w-4 sm:inline" />
            </Link>
          </div>
        </div>
      </header>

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
