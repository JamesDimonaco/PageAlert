"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { trackEvent } from "@/lib/posthog";
import { templateHref, type PartTemplate } from "@/lib/pc-parts";

/**
 * A "Watch this" link into the dashboard's create sheet. A client component
 * only for the click event, so the PC parts page itself stays server-rendered.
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
  return (
    <Link
      href={templateHref(template)}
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
