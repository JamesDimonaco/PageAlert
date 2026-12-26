import type { Infer } from "convex/values";
import { Button } from "@/components/ui/button";
import type { badMatchReason } from "@/convex/schema";
import { BAD_MATCH_LABELS } from "@/convex/shared";
import { cn } from "@/lib/utils";

export type BadMatchReason = Infer<typeof badMatchReason>;

/** Asks why a match was bad. Only "Wrong item" hides it, so that one says so. */
export function BadMatchReasons({ onPick, className }: { onPick: (reason: BadMatchReason) => void; className?: string }) {
  return (
    <div role="group" aria-label="What was wrong?" className={cn("flex flex-wrap items-center gap-2", className)}>
      <span className="text-xs text-muted-foreground">What was wrong?</span>
      {(Object.keys(BAD_MATCH_LABELS) as BadMatchReason[]).map((reason) => (
        <Button key={reason} variant="outline" size="sm" className="text-xs" onClick={() => onPick(reason)}>
          {BAD_MATCH_LABELS[reason]}
          {reason === "wrong_item" && <span className="text-muted-foreground">· hide it</span>}
        </Button>
      ))}
    </div>
  );
}
