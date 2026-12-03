import { ActionForm, SubmitButton } from "@/components/form";
import { requireUser } from "@/lib/auth";
import { confirmAccountEmailAction } from "@/app/(app)/settings/profile/actions";

export const metadata = { robots: { index: false, follow: false } };
export default async function ConfirmAccountEmailPage({ params }: { params: Promise<{ token: string }> }) {
  await requireUser();
  const { token } = await params;
  return <main className="mx-auto mt-20 max-w-md card space-y-4"><h1 className="text-xl font-semibold">Confirm account email</h1><p>Confirm this email change for your signed-in account.</p><ActionForm action={confirmAccountEmailAction.bind(null, token)}><SubmitButton>Confirm email</SubmitButton></ActionForm></main>;
}
