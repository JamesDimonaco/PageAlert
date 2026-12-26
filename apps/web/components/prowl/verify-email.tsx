"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { authClient } from "@/lib/auth-client";
import { AuthCard } from "@/components/prowl/auth-card";
import { Button, buttonVariants } from "@/components/ui/button";

type Result = "working" | "confirmed" | "sign-in" | "bad-link" | "failed";

/** Holds the token while someone signs in: Google and GitHub sign-in refuse to come back to a URL with a "#". */
const TOKEN_KEY = "confirm-email-token";

async function confirm(): Promise<Result> {
  const token = window.location.hash.slice(1) || sessionStorage.getItem(TOKEN_KEY);
  if (!token) return "bad-link";
  const { error } = await authClient.verifyEmail({ query: { token } }).catch(() => ({ error: { code: undefined } }));
  if (!error) return "confirmed";
  if (error.code === "SIGN_IN_TO_CONFIRM") return "sign-in";
  if (error.code === "TOKEN_EXPIRED" || error.code === "INVALID_TOKEN" || error.code === "USER_NOT_FOUND") return "bad-link";
  return "failed";
}

/**
 * Where the confirm link lands. It runs from JavaScript, because mail scanners
 * open every link in an email. The token stays in the address bar: without a
 * session on the same account it does nothing.
 */
export function VerifyEmail() {
  const [result, setResult] = useState<Result>("working");

  useEffect(() => {
    void confirm().then(setResult);
  }, []);

  if (result === "working") {
    return <AuthCard title="Confirming your email" description={<Loader2 className="mx-auto h-5 w-5 animate-spin" />} />;
  }
  if (result === "confirmed") {
    return (
      <AuthCard title="Email confirmed" description="We'll send your alerts to this address.">
        <Link href="/dashboard" className={buttonVariants({ className: "w-full" })}>Open dashboard</Link>
      </AuthCard>
    );
  }
  if (result === "sign-in") {
    return (
      <AuthCard title="Sign in to confirm your email" description="Use the account you signed up with. If you didn't sign up, close this page.">
        <Button
          className="w-full"
          onClick={() => {
            if (window.location.hash) sessionStorage.setItem(TOKEN_KEY, window.location.hash.slice(1));
            window.location.assign("/login?next=/verify-email");
          }}
        >
          Sign in
        </Button>
      </AuthCard>
    );
  }
  if (result === "bad-link") {
    return (
      <AuthCard title="This link has stopped working" description="A link works for 24 hours. Open your dashboard and press Send it again.">
        <Link href="/dashboard" className={buttonVariants({ className: "w-full" })}>Open dashboard</Link>
      </AuthCard>
    );
  }
  return (
    <AuthCard title="Something went wrong" description="We couldn't confirm your email.">
      <Button className="w-full" onClick={() => window.location.reload()}>Try again</Button>
    </AuthCard>
  );
}
