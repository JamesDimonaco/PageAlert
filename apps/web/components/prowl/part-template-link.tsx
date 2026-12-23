"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { authClient } from "@/lib/auth-client";
import { trackEvent } from "@/lib/posthog";
import { signUpHref, templateHref, type PartTemplate } from "@/lib/pc-parts";

/**
 * A "Watch this" link into the dashboard's create sheet, by way of sign-up for
 * a signed-out visitor. A client component only for the session and the click
 * event, so the PC parts page itself stays server-rendered.
 */
export function PartTemplateLink({
  template,
  placement,
  className,
  children,
}: {
  template: PartTemplate;
  placement: "hero" | "grid";
  className?: string;
  children: ReactNode;
}) {
  const session = authClient.useSession();
  const signedOut = !session.isPending && !session.data;
  const href = templateHref(template);
  return (
    <Link
      href={signedOut ? signUpHref(href) : href}
      onClick={() =>
        trackEvent("pc_parts_template_clicked", {
          template: template.id,
          category: template.category,
          kind: template.kind,
          placement,
        })
      }
      className={className}
    >
      {children}
    </Link>
  );
}
