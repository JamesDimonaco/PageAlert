import Link from "next/link";
import { Radar } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";

/** The frame round the pages an account email links to. Matches the login page. */
export function AuthCard({ title, description, children }: { title: string; description: React.ReactNode; children?: React.ReactNode }) {
  return (
    <main id="main" className="relative flex min-h-screen items-center justify-center overflow-hidden px-4">
      <div className="absolute inset-0 -z-10">
        <div className="absolute left-1/2 top-1/3 -translate-x-1/2 -translate-y-1/2 h-[600px] w-[600px] rounded-full bg-primary/5 blur-3xl" />
      </div>
      <div className="w-full max-w-sm">
        <div className="mb-10 text-center">
          <Link href="/" className="inline-flex items-center gap-2">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
              <Radar className="h-5 w-5 text-primary" />
            </div>
            <span className="text-2xl font-bold tracking-tight">PageAlert</span>
          </Link>
        </div>
        <Card className="border-border/30 bg-card/80 shadow-xl shadow-black/10 backdrop-blur">
          <CardHeader className="px-8 pb-2 pt-8 text-center">
            <h1 className="text-xl font-bold tracking-tight">{title}</h1>
            <CardDescription className="mt-1.5 text-sm">{description}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-5 px-8 pb-8 pt-4">{children}</CardContent>
        </Card>
      </div>
    </main>
  );
}
