import type { Metadata } from "next";
import { ResetPasswordForm } from "@/components/prowl/reset-password-form";

export const metadata: Metadata = { title: "Choose a new password", robots: { index: false, follow: false } };

export default function Page() {
  return <ResetPasswordForm />;
}
