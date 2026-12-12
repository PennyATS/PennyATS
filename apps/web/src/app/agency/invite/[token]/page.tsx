import { lookupAgencyInvite } from "@/lib/agency-auth";
import { AgencyAcceptInviteForm } from "./accept-form";

export const dynamic = "force-dynamic";

export default async function AgencyInvitePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const invite = await lookupAgencyInvite(token);

  if (!invite) {
    return (
      <div className="mx-auto max-w-md rounded-lg border border-zinc-200 bg-white p-6 space-y-2">
        <h1 className="text-lg font-semibold text-zinc-900">Invite unavailable</h1>
        <p className="text-sm text-zinc-600">
          This agency invite link is invalid, expired, revoked, or has already been used. Ask the workspace administrator for a new invite.
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-md rounded-lg border border-zinc-200 bg-white p-6 space-y-4">
      <div>
        <h1 className="text-lg font-semibold text-zinc-900">Accept agency invite</h1>
        <p className="mt-1 text-sm text-zinc-600">
          You have been invited to join <strong>{invite.agencyName}</strong> as <span>{invite.email}</span>.
        </p>
      </div>
      <AgencyAcceptInviteForm token={token} defaultName={invite.name} />
    </div>
  );
}
