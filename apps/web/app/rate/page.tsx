"use client";

/**
 * The "Good match? Yes / No" links in a match email. No sign-in, as with the
 * restart link: see app/resume/page.tsx for why the token is in the fragment
 * and why nothing is saved from the server.
 */

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery } from "convex/react";
import { Loader2, ThumbsUp } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { BadMatchReasons, type BadMatchReason } from "@/components/prowl/bad-match-reasons";
import { api } from "@/convex/_generated/api";
import { BAD_MATCH_LABELS } from "@/convex/shared";

/**
 * Some mail scanners run the page as the email lands. Inside this window the
 * link shows the buttons but does not answer for anyone.
 */
const SCAN_MS = 60_000;

type Verdict = "good" | "bad";

export default function RatePage() {
  // Null until the fragment is read, which only the browser can do.
  const [link, setLink] = useState<{ token: string; verdict?: Verdict; openedAt: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const alert = useQuery(api.feedback.forAlert, link ? { token: link.token } : "skip");
  const submit = useMutation(api.feedback.submitForAlert);
  const answeredRef = useRef(false);

  const readRef = useRef(false);

  useEffect(() => {
    // Once only: React's development double effect would read an empty fragment.
    if (readRef.current) return;
    readRef.current = true;
    const [token = "", verdict] = window.location.hash.slice(1).split(".");
    // PostHog records the address of the page on every click.
    window.history.replaceState(null, "", window.location.pathname);
    setLink({ token, verdict: verdict === "good" || verdict === "bad" ? verdict : undefined, openedAt: Date.now() });
  }, []);

  async function vote(item: number, verdict: Verdict, reason?: BadMatchReason) {
    if (!link) return;
    setFailed(false);
    try {
      await submit({ token: link.token, item, verdict, reason });
    } catch {
      setFailed(true);
    }
  }

  // The link already says yes or no, so with one match there is nothing left to press.
  useEffect(() => {
    if (!alert || !link?.verdict || answeredRef.current) return;
    if (alert.items.length !== 1 || link.openedAt - alert.sentAt < SCAN_MS) return;
    answeredRef.current = true;
    submit({ token: link.token, item: 0, verdict: link.verdict }).catch(() => setFailed(true));
  }, [alert, link, submit]);

  return (
    <main id="main" className="flex min-h-screen items-center justify-center px-4 py-12">
      <div className="w-full max-w-md">
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-primary/5 mx-auto mb-6">
          {alert === undefined ? (
            <Loader2 className="h-7 w-7 animate-spin text-primary/60" />
          ) : (
            <ThumbsUp className="h-7 w-7 text-primary/60" />
          )}
        </div>

        {alert === null && (
          <div className="text-center">
            <h1 className="text-2xl font-bold tracking-tight mb-2">{link?.token ? "This link isn't valid any more" : "We lost the link"}</h1>
            <p className="text-muted-foreground mb-8">
              {link?.token ? "The monitor it was about may have been deleted." : "Open it from your email again."}
            </p>
          </div>
        )}

        {alert && (
          <>
            <h1 className="text-2xl font-bold tracking-tight mb-2 text-center">Was it a good match?</h1>
            <p className="text-muted-foreground mb-8 text-center">Found by {alert.monitorName}</p>
            <ul className="space-y-6 mb-8">
              {alert.items.map((item, i) => (
                <li key={i} className="space-y-3">
                  <p className="font-medium break-words">{item.title}</p>
                  <div className="flex gap-2">
                    {(["good", "bad"] as const).map((v) => (
                      <Button
                        key={v}
                        size="sm"
                        variant={item.verdict === v ? "default" : "outline"}
                        aria-pressed={item.verdict === v}
                        onClick={() => vote(i, v)}
                      >
                        {v === "good" ? "Yes" : "No"}
                      </Button>
                    ))}
                  </div>
                  <div aria-live="polite" className="text-sm text-muted-foreground">
                    {item.verdict === "good" && "Thanks, that helps."}
                    {item.verdict === "bad" && !item.reason && <BadMatchReasons onPick={(reason) => vote(i, "bad", reason)} />}
                    {item.reason === "wrong_item" && "Thanks. We've hidden it, so it won't alert you again."}
                    {item.reason && item.reason !== "wrong_item" && `Thanks. Noted: ${BAD_MATCH_LABELS[item.reason].toLowerCase()}.`}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}

        {failed && <p role="alert" className="text-sm text-destructive mb-4 text-center">Could not save that. Please try again.</p>}
        {alert !== undefined && (
          <div className="text-center">
            <Link href="/dashboard" className={buttonVariants({ variant: "outline" })}>Open PageAlert</Link>
          </div>
        )}
      </div>
    </main>
  );
}
