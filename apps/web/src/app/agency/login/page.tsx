import { redirect } from "next/navigation";
import { getCurrentAgencyRecruiter } from "@/lib/agency-auth";
import { AgencyLoginForm } from "./login-form";

export const dynamic = "force-dynamic";

export default async function AgencyLoginPage() {
  const current = await getCurrentAgencyRecruiter();
  if (current) redirect("/agency");

  return (
    <div className="mx-auto max-w-sm rounded-lg border border-zinc-200 bg-white p-6 space-y-4">
      <div>
        <h1 className="text-lg font-semibold text-zinc-900">Agency recruiter sign in</h1>
        <p className="mt-1 text-sm text-zinc-600">Sign in with your external agency partner credentials.</p>
      </div>
      <AgencyLoginForm />
    </div>
  );
}
