import { asc, eq } from "drizzle-orm";
import { users, roles } from "@pennyats/db";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { defaultsToRecruiterOnNewJob } from "@/lib/permissions";
import { createJobAction } from "../actions";
import { JobForm } from "../job-form";

export default async function NewJobPage() {
  const user = await requireUser("jobs.create");
  const people = await db()
    .select({ id: users.id, name: users.name, role: roles.name })
    .from(users).innerJoin(roles, eq(roles.id, users.roleId))
    .where(eq(users.active, true))
    .orderBy(asc(users.name));
  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="mb-6 text-2xl font-semibold tracking-tight">New job</h1>
      <JobForm action={createJobAction} people={people} job={{ title: "", department: null, team: null, location: null, region: null, headcount: null, description: null, status: "draft", recruiterId: defaultsToRecruiterOnNewJob(user) ? user.id : null }} submitLabel="Create job" />
      <p className="muted mt-3 text-sm">
        New jobs start with the default stages. You can change them after creating the job.
      </p>
    </div>
  );
}
