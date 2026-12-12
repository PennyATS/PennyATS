import { listAgencyJobs } from "@pennyats/db";
import { recordAgencyAudit } from "@/lib/agency-audit";
import { requireAgencyRecruiter } from "@/lib/agency-auth";
import { db } from "@/lib/db";
import { agencyLogoutAction } from "./actions";
import { AgencySubmitForm } from "./submit-form";

export const dynamic = "force-dynamic";

export default async function AgencyPortalHomePage() {
  const recruiter = await requireAgencyRecruiter("agency.jobs.list");
  const jobs = await listAgencyJobs(db(), recruiter.id);

  await recordAgencyAudit({
    actor: { actorId: null, actorType: "agency_recruiter", channel: "ui" },
    action: "agency_jobs_listed",
    operation: "agency.jobs.list",
    outcome: "allowed",
    agencyId: recruiter.agencyId,
    recruiterId: recruiter.id,
    resourceType: "agency_jobs",
    meta: { count: jobs.length },
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-zinc-200 bg-white p-5">
        <div>
          <h1 className="text-xl font-semibold text-zinc-900">Assigned jobs</h1>
          <p className="mt-1 text-sm text-zinc-600">
            Signed in as {recruiter.name || recruiter.email} ({recruiter.agencyName})
          </p>
        </div>
        <form action={agencyLogoutAction}>
          <button type="submit" className="rounded border border-zinc-300 px-3 py-1.5 text-sm font-medium text-zinc-700 hover:bg-zinc-50">
            Sign out
          </button>
        </form>
      </div>

      <section className="rounded-lg border border-zinc-200 bg-white">
        {jobs.length === 0 ? (
          <p className="p-6 text-sm text-zinc-600">No jobs are currently assigned to your agency.</p>
        ) : (
          <ul className="divide-y divide-zinc-200" data-testid="agency-assigned-jobs">
            {jobs.map((job) => (
              <li key={job.id} className="flex items-center justify-between px-5 py-3.5" data-job-id={job.id}>
                <span className="font-medium text-zinc-900">{job.title}</span>
                <code className="text-xs text-zinc-500">{job.id}</code>
              </li>
            ))}
          </ul>
        )}
      </section>

      {jobs.length > 0 && <AgencySubmitForm jobs={jobs} />}
    </div>
  );
}
