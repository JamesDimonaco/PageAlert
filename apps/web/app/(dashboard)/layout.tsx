"use client";

import { ImpersonationBanner } from "@/components/admin/impersonation";
import { ConfirmEmailBanner } from "@/components/prowl/confirm-email";
import { Navbar } from "@/components/prowl/navbar";
import { WhatsNewDialog } from "@/components/prowl/whats-new-dialog";
import { useAuth } from "@/hooks/use-auth";
import { CreateMonitorProvider } from "@/hooks/use-create-monitor";
import { useRouter, usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user, isAuthenticated, isLoading, signOut, impersonatedBy } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const touchLastSeen = useMutation(api.account.touchLastSeen);
  const lastTouchRef = useRef(0);
  const banStatus = useQuery(api.account.myBanStatus, isAuthenticated ? {} : "skip");
  // Latched for the life of the page. After Stop impersonating, the session
  // turns back into the admin's before the reload lands, while Convex still
  // holds the user's token, so the guards below must not lift with it.
  const wasImpersonatingRef = useRef(false);
  useEffect(() => {
    if (impersonatedBy) wasImpersonatingRef.current = true;
  }, [impersonatedBy]);

  useEffect(() => {
    if (!isLoading && !isAuthenticated) {
      // Preserve the current URL (path + query) so we can come back here
      // after login. This is what makes the email "Try this monitor"
      // deep-link work for logged-out users — the ?try= and ?prompt=
      // params survive the auth detour. See PROWL-038 Phase 4e.
      const qs = searchParams.toString();
      const next = qs ? `${pathname}?${qs}` : pathname;
      const loginUrl = next === "/dashboard" ? "/login" : `/login?next=${encodeURIComponent(next)}`;
      router.replace(loginUrl);
    }
  }, [isLoading, isAuthenticated, router, pathname, searchParams]);

  // Say we were here. The inactivity reaper pauses monitors on the strength of
  // this stamp, because Better Auth's session row is deleted on sign-out and
  // on the next load after it expires — see schema.ts userActivity. Fire and
  // forget: a failure here must never block the dashboard.
  //
  // Keyed off navigation rather than mount, because this layout survives every
  // route change inside the dashboard: someone working in a tab they opened
  // last month would otherwise carry a month-old stamp. Throttled to an hour
  // on this side too, so ordinary clicking around costs no round trips — the
  // mutation throttles again server-side for tabs this ref does not cover.
  // Not while an admin is impersonating: that is not the user coming back.
  useEffect(() => {
    if (!isAuthenticated || impersonatedBy || wasImpersonatingRef.current) return;
    const now = Date.now();
    if (now - lastTouchRef.current < 60 * 60 * 1000) return;
    lastTouchRef.current = now;
    void touchLastSeen({}).catch(() => {});
  }, [isAuthenticated, impersonatedBy, pathname, touchLastSeen]);

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!isAuthenticated) return null;

  const banner = impersonatedBy && user ? <ImpersonationBanner email={user.email} /> : null;

  // Deliberately not gated on banStatus resolving: that was a second round
  // trip in front of every dashboard render, to catch a case that almost
  // never applies. A banned account sees the shell for the moment the query
  // is in flight, then this screen. This was never a security boundary —
  // only monitors.create/update check isBanned,
  // and a banned account could always call the rest directly.
  if (banStatus?.banned) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 px-6 text-center">
        {banner}
        <h1 className="text-xl font-semibold">This account has been suspended</h1>
        {banStatus.reason && <p className="text-sm text-muted-foreground max-w-md">{banStatus.reason}</p>}
        <p className="text-sm text-muted-foreground">Contact support if you believe this is a mistake.</p>
        <Button variant="outline" onClick={signOut}>Sign out</Button>
      </div>
    );
  }

  return (
    <CreateMonitorProvider>
      <div className="flex min-h-screen flex-col">
        {banner}
        <Navbar />
        <WhatsNewDialog />
        <main id="main" className="flex-1">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 py-6 sm:py-10">
            <ConfirmEmailBanner />
            {children}
          </div>
        </main>
      </div>
    </CreateMonitorProvider>
  );
}
