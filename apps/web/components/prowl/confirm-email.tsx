"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { Loader2, Mail } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import { authClient } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";

/** The signed-in user's address while they still have to confirm it. Null when confirmed, or while loading. */
export function useEmailToConfirm(): string | null {
  return useQuery(api.account.emailToConfirm) ?? null;
}

export function ResendConfirmButton({ email }: { email: string }) {
  const [sending, setSending] = useState(false);

  async function resend() {
    setSending(true);
    const { error } = await authClient.sendVerificationEmail({ email }).catch(() => ({ error: { message: undefined, code: undefined } }));
    setSending(false);
    if (!error) toast.success("Link sent", { description: `Check the inbox for ${email}` });
    else toast.error(error.code === "TOO_MANY_TRIES" && error.message ? error.message : "Couldn't send the link. Try again.");
  }

  return (
    <Button variant="outline" size="sm" className="shrink-0 gap-2" onClick={resend} disabled={sending}>
      {sending && <Loader2 className="h-4 w-4 animate-spin" />}
      Send it again
    </Button>
  );
}

/** Goes away by itself once the address is confirmed, on any device. */
export function ConfirmEmailBanner() {
  const email = useEmailToConfirm();
  if (!email) return null;
  return (
    <div className="mb-6 flex flex-col gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm sm:flex-row sm:items-center">
      <div className="flex flex-1 items-start gap-3">
        <Mail className="mt-0.5 h-4 w-4 shrink-0" />
        <p>
          <span className="font-medium">Confirm your email to get alerts.</span>{" "}
          <span className="text-muted-foreground">
            Open the link we sent to <span className="break-words">{email}</span>. Until then we can&apos;t email you.
          </span>
        </p>
      </div>
      <ResendConfirmButton email={email} />
    </div>
  );
}
