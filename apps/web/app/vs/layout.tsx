import { LandingNav } from "@/components/prowl/landing-nav";
import { SiteFooter } from "@/components/prowl/site-footer";

export default function CompareLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <LandingNav />

      {children}

      <SiteFooter />
    </div>
  );
}
