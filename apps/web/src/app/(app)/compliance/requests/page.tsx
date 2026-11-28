import Link from "next/link";
import { asc } from "drizzle-orm";
import { privacyRequests } from "@pennyats/db";
import { ActionForm, SubmitButton } from "@/components/form";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { can } from "@/lib/permissions";
import { createPrivacyRequestAction, resolvePrivacyRequestAction } from "./actions";

export default async function PrivacyRequestsPage() {
  const user = await requireUser("privacy.export");
  const rows = await db().select().from(privacyRequests).orderBy(asc(privacyRequests.dueAt));
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Candidate data requests</h1>
      <p className="muted mt-2 max-w-2xl text-sm">Track access and deletion requests, their due dates, and disposition. Verify the person and calculate the legal deadline outside PennyATS. This ledger does not send responses automatically.</p>
      <ActionForm action={createPrivacyRequestAction} className="card mt-6 max-w-2xl space-y-4">
        <h2 className="card-title">Record a request</h2>
        <div><label className="label" htmlFor="candidateId">Candidate ID</label><input className="input" id="candidateId" name="candidateId" required /></div>
        <div><label className="label" htmlFor="kind">Type</label><select className="input" id="kind" name="kind"><option value="access">Access</option>{can(user, "privacy.delete") && <option value="deletion">Deletion</option>}</select></div>
        <div><label className="label" htmlFor="dueDate">Due date (UTC)</label><input className="input" id="dueDate" name="dueDate" type="date" required /></div>
        <SubmitButton>Record request</SubmitButton>
      </ActionForm>
      <h2 className="mt-8 text-lg font-semibold">Requests</h2>
      {rows.length === 0 ? <p className="muted mt-2 text-sm">No requests recorded.</p> : (
        <div className="mt-3 overflow-x-auto"><table className="table"><thead><tr><th>Type</th><th>Candidate</th><th>Received</th><th>Due (UTC)</th><th>Status</th><th>Action</th></tr></thead><tbody>
          {rows.map((row) => <tr key={row.id} data-request-id={row.id}>
            <td>{row.kind}</td>
            <td>{row.candidateId ? <Link className="link" href={`/candidates/${row.candidateId}`}>{row.candidateId.slice(0, 8)}…</Link> : "Record deleted"}</td>
            <td>{row.receivedAt.toLocaleDateString()}</td><td>{row.dueAt.toISOString().slice(0, 10)}</td><td>{row.status}</td>
            <td>{row.status === "open" && (row.kind !== "deletion" || can(user, "privacy.delete")) ? <ActionForm action={resolvePrivacyRequestAction} className="flex items-center gap-2"><input type="hidden" name="requestId" value={row.id} /><select name="status" aria-label={`Disposition for ${row.id}`} className="input"><option value="completed">Completed</option><option value="denied">Denied</option></select><SubmitButton variant="secondary">Save</SubmitButton></ActionForm> : null}</td>
          </tr>)}
        </tbody></table></div>
      )}
      <p className="muted mt-4 text-sm">For an access request, use the candidate export on the candidate page. For a deletion request, delete the candidate there before marking the request complete.</p>
    </>
  );
}
