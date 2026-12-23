"use client";

import { applyMatchConditions } from "@prowl/shared";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import type { CSSProperties } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { trackEvent } from "@/lib/posthog";
import { EXAMPLES, matchesFirst } from "@/lib/story";
import { DemoItemCounts, DemoItemRow } from "./demo-item-row";

/** Each row lands on its own beat, as if the page were being read. */
function beat(row: number): CSSProperties & { "--beat": string } {
  return { "--beat": `${150 + row * 220}ms` };
}
const STREAM_IN =
  "animate-in fade-in slide-in-from-top-3 fill-mode-both [animation-delay:var(--beat)] motion-reduce:[animation-delay:0ms]";

export function ExamplePicker() {
  return (
    <section className="border-t border-border/30">
      <div className="mx-auto max-w-3xl px-4 sm:px-6 py-16 sm:py-28">
        <h2 className="text-2xl sm:text-3xl font-bold tracking-tight leading-tight">See what PageAlert finds</h2>
        <p className="mt-4 text-muted-foreground leading-relaxed">
          PageAlert works on more than PC parts. Pick an example to see what it keeps and what it rules out. We made these examples up.
          Building a PC? Start from a{" "}
          <Link
            href="/pc-parts"
            onClick={() => trackEvent("homepage_cta_clicked", { cta: "pc_parts" })}
            className="text-foreground underline underline-offset-4 hover:text-primary"
          >
            ready-made monitor
          </Link>
          .
        </p>

        <Tabs defaultValue={EXAMPLES[0].id} className="mt-8 gap-4">
          <TabsList className="w-full" aria-label="Examples">
            {EXAMPLES.map((example) => (
              <TabsTrigger key={example.id} value={example.id} className="px-1">
                {example.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <div className="overflow-hidden rounded-xl border bg-background">
            {EXAMPLES.map(({ id, page, prompt, conditions, items }) => (
              <TabsContent key={id} value={id} className="px-3 pt-5 sm:px-6">
                <p className="text-xs text-muted-foreground">{page}</p>
                <p className="mt-1 mb-4 truncate font-semibold sm:text-lg">&ldquo;{prompt}&rdquo;</p>
                <DemoItemCounts items={items.length} matches={applyMatchConditions(items, conditions).length} />
                <ul className="mt-3 space-y-1.5">
                  {matchesFirst(items, conditions).map((item, i) => (
                    <DemoItemRow key={String(item.title)} item={item} conditions={conditions} style={beat(i)} className={STREAM_IN} />
                  ))}
                </ul>
              </TabsContent>
            ))}
            <div className="px-3 py-4 sm:px-6">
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
