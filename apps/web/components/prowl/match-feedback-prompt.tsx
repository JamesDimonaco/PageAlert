"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ThumbsUp, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { BadMatchReasons, type BadMatchReason } from "@/components/prowl/bad-match-reasons";
import { api } from "@/convex/_generated/api";

const ASK_FOR_MS = 7 * 24 * 60 * 60 * 1000;

type Ask = NonNullable<FunctionReturnType<typeof api.feedback.toAsk>>;

/** "Was it a good match?", for a match opened from an alert in the last week. */
export function MatchFeedbackPrompt() {
  const next = useQuery(api.feedback.toAsk);
  const submit = useMutation(api.feedback.submit);
  const dismiss = useMutation(api.feedback.dismissAsk);
  const [openedAt] = useState(() => Date.now());
  // A "No" is saved at once, which takes the match out of `next`. Held here so
  // the card stays to ask why.
  const [askingWhy, setAskingWhy] = useState<Ask | null>(null);

  const ask = askingWhy ?? next;
  if (!ask || openedAt - ask.clickedAt > ASK_FOR_MS) return null;

  async function vote(asked: Ask, verdict: "good" | "bad", reason?: BadMatchReason) {
    const { monitorId, itemKey, itemTitle, matchScore } = asked;
    setAskingWhy(verdict === "bad" && !reason ? asked : null);
    try {
      await submit({ monitorId, itemKey, itemTitle, matchScore, verdict, reason });
      if (reason === "wrong_item") toast.success("Hidden — it won't alert you again");
      else if (verdict === "good" || reason) toast.success("Thanks, that helps");
    } catch {
      setAskingWhy(null);
      toast.error("Could not save that");
    }
  }

  return (
    <Card className="ring-primary/20 bg-primary/5">
      <CardContent className="flex items-start gap-3">
        <ThumbsUp className="h-5 w-5 text-primary mt-0.5 shrink-0" />
        <div className="flex-1 min-w-0 space-y-3">
          <div>
            <p className="text-sm font-semibold">Was it a good match?</p>
            <p className="text-sm text-muted-foreground mt-0.5 break-words">
              {ask.itemTitle}, found by {ask.monitorName}
            </p>
          </div>
          {askingWhy ? (
            <BadMatchReasons onPick={(reason) => vote(askingWhy, "bad", reason)} />
          ) : (
            <div className="flex gap-2">
              <Button size="sm" onClick={() => vote(ask, "good")}>Yes</Button>
              <Button size="sm" variant="outline" onClick={() => vote(ask, "bad")}>No</Button>
            </div>
          )}
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0"
          aria-label="Close"
          onClick={() => {
            setAskingWhy(null);
            if (!askingWhy) void dismiss({ alertId: ask.alertId }).catch(() => toast.error("Could not close that"));
          }}
        >
          <X className="h-4 w-4" />
        </Button>
      </CardContent>
    </Card>
  );
}
