import { listAgencyJobs } from "@pennyats/db";
import { recordAgencyAudit } from "@/lib/agency-audit";
import { agencyApiHandler } from "@/lib/api/agency-handler";
import { db } from "@/lib/db";

export const GET = agencyApiHandler("agency.jobs.list", async (ctx) => {
  const rows = await listAgencyJobs(db(), ctx.recruiter.id);
  const data = rows.map((r) => ({ id: r.id, title: r.title }));
  await recordAgencyAudit({
    actor: ctx.auditActor,
    action: "agency_jobs_listed",
    operation: "agency.jobs.list",
    outcome: "allowed",
    agencyId: ctx.recruiter.agencyId,
    recruiterId: ctx.recruiter.id,
    resourceType: "agency_jobs",
    meta: { count: data.length },
  });
  return { data };
});
