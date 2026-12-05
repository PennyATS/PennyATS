import { asc, eq } from "drizzle-orm";
import { jobs, users } from "@pennyats/db";
import { db } from "@/lib/db";
import { HIRE_TYPES, HIRE_TYPE_LABELS, WORK_ARRANGEMENTS, WORK_ARRANGEMENT_LABELS, hireDefaultsFromJob } from "@/lib/hire-rules";
import { hireApplicationAction } from "../actions";

/**
 * The "Hire details" step (#268) at the hired transition. Prefilled from the job, and always
 * skippable: "Mark hired without details" hires straight away, and the hire is created pending
 * with its missing fields flagged so it can be completed on the Hires page. Nothing is emailed.
 */
export async function HireStep({ applicationId, jobId }: { applicationId: string; jobId: string }) {
  const [job] = await db()
    .select({ department: jobs.department, location: jobs.location, employmentType: jobs.employmentType, workplaceType: jobs.workplaceType, hiringManagerId: jobs.hiringManagerId, targetStartDate: jobs.targetStartDate })
    .from(jobs)
    .where(eq(jobs.id, jobId));
  const d = job ? hireDefaultsFromJob(job) : null;
  const people = await db().select({ id: users.id, name: users.name }).from(users).where(eq(users.active, true)).orderBy(asc(users.name));
  const id = (n: string) => `hire-${n}-${applicationId}`;
  return (
    <details className="w-full">
      <summary className="btn btn-secondary inline-block cursor-pointer">Mark hired</summary>
      <form action={hireApplicationAction.bind(null, applicationId)} className="card mt-2 grid max-w-2xl gap-3 sm:grid-cols-2">
        <p className="muted text-xs sm:col-span-2">
          Hire details, prefilled from the job. You can skip them and fill them in later from the Hires page. Nobody is emailed.
        </p>
        <label htmlFor={id("start")} className="flex flex-col gap-1 text-sm">
          <span>Start date</span>
          <input id={id("start")} type="date" name="startDate" defaultValue={d?.startDate ?? ""} className="input" />
        </label>
        <label htmlFor={id("manager")} className="flex flex-col gap-1 text-sm">
          <span>Manager</span>
          <select id={id("manager")} name="managerUserId" defaultValue={d?.managerUserId ?? ""} className="input">
            <option value="">Not set</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </label>
        <label htmlFor={id("type")} className="flex flex-col gap-1 text-sm">
          <span>Hire type</span>
          <select id={id("type")} name="hireType" defaultValue={d?.hireType ?? ""} className="input">
            <option value="">Not set</option>
            {HIRE_TYPES.map((t) => (
              <option key={t} value={t}>{HIRE_TYPE_LABELS[t]}</option>
            ))}
          </select>
        </label>
        <label htmlFor={id("arrangement")} className="flex flex-col gap-1 text-sm">
          <span>Work arrangement</span>
          <select id={id("arrangement")} name="workArrangement" defaultValue={d?.workArrangement ?? ""} className="input">
            <option value="">Not set</option>
            {WORK_ARRANGEMENTS.map((w) => (
              <option key={w} value={w}>{WORK_ARRANGEMENT_LABELS[w]}</option>
            ))}
          </select>
        </label>
        <label htmlFor={id("department")} className="flex flex-col gap-1 text-sm">
          <span>Department</span>
          <input id={id("department")} name="department" defaultValue={d?.department ?? ""} maxLength={200} className="input" />
        </label>
        <label htmlFor={id("location")} className="flex flex-col gap-1 text-sm">
          <span>Location</span>
          <input id={id("location")} name="location" defaultValue={d?.location ?? ""} maxLength={200} className="input" />
        </label>
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <button type="submit" className="btn btn-primary">Mark hired with these details</button>
          <button type="submit" name="skipDetails" value="1" className="btn btn-secondary">Mark hired without details</button>
        </div>
      </form>
    </details>
  );
}
