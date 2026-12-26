import type { Metadata } from "next";
import { VerifyEmail } from "@/components/prowl/verify-email";

export const metadata: Metadata = { title: "Confirm your email", robots: { index: false, follow: false } };

export default function Page() {
  return <VerifyEmail />;
}
