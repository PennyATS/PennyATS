import { asc } from "drizzle-orm";
import { jobs } from "@pennyats/db";
import { getAgencyPortalSettings, listAgenciesAdmin } from "@/lib/agency-admin";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { AgencySettingsPanel } from "./agency-manager";

export const dynamic = "force-dynamic";

export default async function AgenciesSettingsPage() {
  await requireUser("settings.manage");
  const [settings, agencies, allJobs] = await Promise.all([
    getAgencyPortalSettings(),
    listAgenciesAdmin(),
    db()
      .select({ id: jobs.id, title: jobs.title, status: jobs.status, confidential: jobs.confidential })
      .from(jobs)
      .orderBy(asc(jobs.title), asc(jobs.id)),
  ]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-zinc-900">Recruiting agencies</h1>
        <p className="mt-1 text-sm text-zinc-600">
          Manage external recruiting agency partners, admin-only fee terms, job grants, and external recruiter credentials.
        </p>
      </div>
      <AgencySettingsPanel ownershipDays={settings.ownershipDays} agencies={agencies} allJobs={allJobs} />
    </div>
  );
}
