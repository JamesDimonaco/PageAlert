import type { Metadata } from "next";
import { ForgotPasswordForm } from "@/components/prowl/forgot-password-form";

export const metadata: Metadata = { title: "Forgot password", robots: { index: false, follow: false } };

export default function Page() {
  return <ForgotPasswordForm />;
}
