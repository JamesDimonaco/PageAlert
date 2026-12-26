"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AlertCircle, Loader2 } from "lucide-react";
import { authClient } from "@/lib/auth-client";
import { AuthCard } from "@/components/prowl/auth-card";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function ResetPasswordForm() {
  const tokenRef = useRef("");
  const [password, setPassword] = useState("");
  const [state, setState] = useState<"idle" | "saving" | "done" | "bad-link">("idle");
  const [formError, setFormError] = useState<string | null>(null);

  // Out of the address bar at once, because PostHog records the URL with each
  // click. React runs this twice in development, and the second finds nothing.
  useEffect(() => {
    if (!window.location.hash) return;
    tokenRef.current = window.location.hash.slice(1);
    window.history.replaceState(window.history.state, "", window.location.pathname);
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setState("saving");
    const { error } = await authClient
      .resetPassword({ newPassword: password, token: tokenRef.current })
      .catch(() => ({ error: { message: undefined, code: undefined } }));
    if (!error) {
      setState("done");
      return;
    }
    if (error.code === "INVALID_TOKEN") {
      setState("bad-link");
      return;
    }
    setState("idle");
    setFormError(
      error.code === "TOO_MANY_TRIES" && error.message
        ? error.message
        : error.code === "PASSWORD_TOO_SHORT"
          ? "Use a password of at least 8 characters."
          : "We couldn't save your password. Try again."
    );
  }

  if (state === "done") {
    return (
      <AuthCard title="Password changed" description="We've signed you out everywhere. Sign in with your new password.">
        <Link href="/login" className={buttonVariants({ className: "w-full" })}>Sign in</Link>
      </AuthCard>
    );
  }

  if (state === "bad-link") {
    return (
      <AuthCard title="This link has stopped working" description="A link works once, for 1 hour. Ask for a new one.">
        <Link href="/forgot-password" className={buttonVariants({ className: "w-full" })}>Get a new link</Link>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Choose a new password" description="This signs you out everywhere else.">
      <form onSubmit={handleSubmit} className="space-y-5">
        <div className="space-y-2">
          <Label htmlFor="password" className="text-sm font-medium">New password</Label>
          <Input
            id="password"
            type="password"
            autoComplete="new-password"
            minLength={8}
            placeholder="At least 8 characters"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </div>
        {formError && (
          <p role="alert" className="flex items-center gap-1.5 text-sm text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {formError}
          </p>
        )}
        <Button type="submit" className="w-full gap-2" disabled={state === "saving"}>
          {state === "saving" && <Loader2 className="h-4 w-4 animate-spin" />}
          Save password
        </Button>
      </form>
    </AuthCard>
  );
}
