"use client";

import { ArrowRight, Check } from "lucide-react";
import Link from "next/link";
import type { CSSProperties } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { trackEvent } from "@/lib/posthog";
import { EXAMPLES } from "@/lib/story";
import { cn } from "@/lib/utils";

/** Each row lands on its own beat, as if the page were being read. */
function beat(row: number): CSSProperties & { "--beat": string } {
  return { "--beat": `${150 + row * 220}ms` };
}
const STREAM_IN =
  "animate-in fade-in fill-mode-both [animation-delay:var(--beat)] motion-reduce:[animation-delay:0ms]";

export function ExamplePicker() {
  return (
    <section className="border-t border-border/30">
      <div className="mx-auto max-w-3xl px-4 sm:px-6 py-16 sm:py-28">
        <h2 className="text-2xl sm:text-3xl font-bold tracking-tight leading-tight">See what PageAlert finds</h2>
        {/* COPY: example picker intro */}
        <p className="mt-4 text-muted-foreground leading-relaxed">
          It isn&apos;t only for PC parts. Pick something to watch and see what it keeps and what it rules out. These are made-up examples.
        </p>

        <Tabs defaultValue={EXAMPLES[0].id} className="mt-8 gap-4">
          {/* COPY: label for screen readers */}
          <TabsList className="w-full" aria-label="Examples">
            {EXAMPLES.map((example) => (
              <TabsTrigger key={example.id} value={example.id} className="px-1">
                {example.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <div className="overflow-hidden rounded-xl border bg-card">
            {EXAMPLES.map((example) => (
              <TabsContent key={example.id} value={example.id}>
                <div className="px-4 pt-5 pb-4 sm:px-6">
                  <p className="text-xs text-muted-foreground">{example.page}</p>
                  <p className="mt-1 truncate font-semibold sm:text-lg">&ldquo;{example.prompt}&rdquo;</p>
                </div>
                <ul className="border-t">
                  {example.results.map((result, i) => (
                    <li
                      key={result.title}
                      style={beat(i)}
                      className={cn(
                        "flex h-14 items-center gap-3 border-b px-4 sm:h-12 sm:px-6",
                        STREAM_IN,
                        result.ruledOut === null && "bg-emerald-500/10",
                      )}
                    >
                      <div className="min-w-0 flex-1 sm:flex sm:items-center sm:justify-between sm:gap-3">
                        <p className={cn("truncate", result.ruledOut === null ? "font-medium" : "text-muted-foreground")}>
                          {result.title}
                        </p>
                        {result.ruledOut === null ? (
                          <p className="flex shrink-0 items-center gap-1 text-xs font-medium text-success">
                            <Check className="size-3.5" />
                            {/* COPY: tag on a matching example */}
                            Match
                          </p>
                        ) : (
                          <p className="shrink-0 text-xs text-muted-foreground">{result.ruledOut}</p>
                        )}
                      </div>
                      <span className={cn("w-18 shrink-0 text-right font-semibold tabular-nums", result.ruledOut !== null && "text-muted-foreground")}>
                        {result.value}
                      </span>
                    </li>
                  ))}
                </ul>
              </TabsContent>
            ))}
            <div className="px-4 py-4 sm:px-6">
              <Link
                href="/try/example"
                onClick={() => trackEvent("homepage_cta_clicked", { cta: "example_link_card" })}
                className={buttonVariants({ size: "lg", variant: "outline", className: "w-full gap-2" })}
              >
                See the full example
                <ArrowRight className="h-4 w-4" />
              </Link>
              <p className="mt-2 text-center text-xs text-muted-foreground">A sample monitor. No sign-up needed to look.</p>
            </div>
          </div>
        </Tabs>
      </div>
    </section>
  );
}
