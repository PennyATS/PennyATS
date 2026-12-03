import type { Metadata } from "next";
import { ActionForm, SubmitButton } from "@/components/form";
import { confirmEmailAction } from "./actions";

// The token is in the path: keep it out of referrers and search indexes.
export const metadata: Metadata = {
  title: "Confirm your email address",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

/**
 * Opening the link does nothing by itself; the person presses Confirm. Mail scanners that
 * fetch every link therefore cannot use up the token (#215).
 */
export default async function VerifyEmailPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return (
    <section className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">Confirm your email address</h1>
      <p className="muted">
        Press the button to confirm that this email address belongs to you. This only confirms the address. It does not change your application.
      </p>
      <ActionForm action={confirmEmailAction}>
        <input type="hidden" name="token" value={token} />
        <SubmitButton>Confirm my email address</SubmitButton>
      </ActionForm>
    </section>
  );
}
