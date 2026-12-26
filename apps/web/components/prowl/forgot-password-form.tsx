"use client";

import { useState } from "react";
import Link from "next/link";
import { AlertCircle, Loader2 } from "lucide-react";
import { authClient } from "@/lib/auth-client";
import { AuthCard } from "@/components/prowl/auth-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function ForgotPasswordForm() {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [formError, setFormError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setState("sending");
    const { error } = await authClient.requestPasswordReset({ email }).catch(() => ({ error: { message: undefined, code: undefined } }));
    if (!error) {
      setState("sent");
      return;
    }
    setState("idle");
    setFormError(error.code === "TOO_MANY_TRIES" && error.message ? error.message : "We couldn't send the link. Try again.");
  }

  const back = (
    <p className="text-center text-sm">
      <Link href="/login" className="font-medium text-primary underline underline-offset-2">Back to sign in</Link>
    </p>
  );

  if (state === "sent") {
    return (
      <AuthCard
        title="Check your email"
        description={<>If <span className="break-words">{email}</span> has an account, we&apos;ve sent it a link. The link works for 1 hour. If you can&apos;t see it, check your spam folder.</>}
      >
        {back}
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Forgot your password?" description="We'll email you a link to choose a new one.">
      <form onSubmit={handleSubmit} className="space-y-5">
        <div className="space-y-2">
          <Label htmlFor="email" className="text-sm font-medium">Email</Label>
          <Input id="email" type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </div>
        {formError && (
          <p role="alert" className="flex items-center gap-1.5 text-sm text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {formError}
          </p>
        )}
        <Button type="submit" className="w-full gap-2" disabled={state === "sending"}>
          {state === "sending" && <Loader2 className="h-4 w-4 animate-spin" />}
          Send the link
        </Button>
      </form>
      {back}
    </AuthCard>
  );
}
