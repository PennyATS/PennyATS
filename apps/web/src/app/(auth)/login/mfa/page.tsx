import { redirect } from "next/navigation";
import { ActionForm, Field, SubmitButton } from "@/components/form";
import { getCurrentUser } from "@/lib/auth";
import { getPendingMfaChallenge } from "@/lib/mfa-service";
import { cancelMfaLoginAction, verifyMfaLoginAction } from "../../actions";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

export default async function MfaLoginPage() {
  if (await getCurrentUser()) redirect("/");
  const challenge = await getPendingMfaChallenge();
  if (!challenge) redirect("/login");

  return (
    <>
      <h1 className="text-xl font-semibold">Two-factor verification</h1>
      <p className="muted mb-4 mt-1 text-sm">
        Enter the 6-digit code from your authenticator app or a single-use recovery code for{" "}
        <span className="font-medium text-[var(--text)]">{challenge.email}</span>.
      </p>
      <ActionForm action={verifyMfaLoginAction}>
        <Field
          label="Authentication or recovery code"
          name="code"
          autoComplete="one-time-code"
          placeholder="123456 or ABCDE-FGHJK"
          required
        />
        <SubmitButton>Verify and sign in</SubmitButton>
      </ActionForm>
      <form action={cancelMfaLoginAction} className="mt-3">
        <button type="submit" className="btn btn-secondary w-full">
          Use a different account
        </button>
      </form>
    </>
  );
}
