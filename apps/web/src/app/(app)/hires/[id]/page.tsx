import Link from "next/link";
import { notFound } from "next/navigation";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { auditLog, users } from "@pennyats/db";
import { ActionForm, SubmitButton } from "@/components/form";
import { LocalTime } from "@/components/local-time";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  canTransition,
  HIRE_STATUSES,
  HIRE_STATUS_LABELS,
  HIRE_TYPES,
  HIRE_TYPE_LABELS,
  missingHireFields,
  WORK_ARRANGEMENTS,
  WORK_ARRANGEMENT_LABELS,
} from "@/lib/hire-rules";
import { getHire } from "@/lib/hires";
import { can } from "@/lib/permissions";
import { isUuid } from "@/lib/validation";
import { saveHireDetailsAction, setHireStatusAction } from "../actions";

const MISSING_LABELS: Record<string, string> = {
  start_date: "start date",
  manager_id: "manager",
  hire_type: "hire type",
  department: "department",
  location: "location",
};

/** One hire: details, status, activity, and a place for the onboarding plan (a later phase). */
export default async function HirePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("onboarding.view");
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const row = await getHire(user, id);
  if (!row) notFound();
  const { hire, candidateName, jobTitle, managerName } = row;
  const canManage = can(user, "onboarding.manage_hires", { jobId: hire.jobId });
  const missing = missingHireFields(hire);
  const people = canManage
    ? await db().select({ id: users.id, name: users.name }).from(users).where(eq(users.active, true)).orderBy(asc(users.name))
    : [];
  const activity = await db()
    .select({ action: auditLog.action, data: auditLog.data, createdAt: auditLog.createdAt, actor: users.name })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.actorId))
    .where(and(inArray(auditLog.action, ["hire_created", "hire_updated", "hire_status_changed", "hire_cancelled"]), sql`${auditLog.data}->>'hire_id' = ${hire.id}`))
    .orderBy(desc(auditLog.createdAt))
    .limit(50);
  const next = HIRE_STATUSES.filter((s) => canTransition(hire.status, s));

  return (
    <>
      <p className="text-sm"><Link href="/hires" className="text-[var(--accent)] hover:underline">All hires</Link></p>
      <h1 className="mt-1 text-2xl font-semibold tracking-tight">{candidateName}</h1>
      <p className="muted mt-1 text-sm">
        {jobTitle} · {HIRE_STATUS_LABELS[hire.status]}
        {hire.startDate ? ` · starts ${hire.startDate}` : ""}
        {managerName ? ` · manager ${managerName}` : ""}
      </p>
      {missing.length > 0 && (
        <p role="status" className="card mt-3 max-w-2xl !p-3 text-sm">
          Details still to fill in: {missing.map((m) => MISSING_LABELS[m] ?? m).join(", ")}.
        </p>
      )}
      {hire.status === "cancelled" && (
        <p className="card mt-3 max-w-2xl !p-3 text-sm">
          Cancelled{hire.cancelledReason ? `: ${hire.cancelledReason}` : ""}. The application is still marked hired; change it from the
          candidate&apos;s profile if that is not right.
        </p>
      )}

      <h2 className="mt-8 text-lg font-semibold">Details</h2>
      {canManage && hire.status !== "completed" ? (
        <ActionForm action={saveHireDetailsAction} resetKey={`${hire.updatedAt.toISOString()}`} className="card mt-3 grid max-w-2xl gap-3 sm:grid-cols-2">
          <input type="hidden" name="hireId" value={hire.id} />
          <label className="flex flex-col gap-1 text-sm">
            <span>Start date</span>
            <input type="date" name="startDate" defaultValue={hire.startDate ?? ""} className="input" />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span>Manager</span>
            <select name="managerId" defaultValue={hire.managerId ?? ""} className="input">
              <option value="">Not set</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span>Hire type</span>
            <select name="hireType" defaultValue={hire.hireType ?? ""} className="input">
              <option value="">Not set</option>
              {HIRE_TYPES.map((t) => (
                <option key={t} value={t}>{HIRE_TYPE_LABELS[t]}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span>Work arrangement</span>
            <select name="workArrangement" defaultValue={hire.workArrangement ?? ""} className="input">
              <option value="">Not set</option>
              {WORK_ARRANGEMENTS.map((w) => (
                <option key={w} value={w}>{WORK_ARRANGEMENT_LABELS[w]}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span>Department</span>
            <input name="department" defaultValue={hire.department ?? ""} maxLength={200} className="input" />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span>Location</span>
            <input name="location" defaultValue={hire.location ?? ""} maxLength={200} className="input" />
          </label>
          <div className="sm:col-span-2"><SubmitButton>Save details</SubmitButton></div>
        </ActionForm>
      ) : (
        <dl className="card mt-3 grid max-w-2xl gap-2 text-sm sm:grid-cols-2">
          <div><dt className="muted">Start date</dt><dd>{hire.startDate ?? "Not set"}</dd></div>
          <div><dt className="muted">Manager</dt><dd>{managerName ?? "Not set"}</dd></div>
          <div><dt className="muted">Hire type</dt><dd>{hire.hireType ? HIRE_TYPE_LABELS[hire.hireType] : "Not set"}</dd></div>
          <div><dt className="muted">Work arrangement</dt><dd>{hire.workArrangement ? WORK_ARRANGEMENT_LABELS[hire.workArrangement] : "Not set"}</dd></div>
          <div><dt className="muted">Department</dt><dd>{hire.department ?? "Not set"}</dd></div>
          <div><dt className="muted">Location</dt><dd>{hire.location ?? "Not set"}</dd></div>
        </dl>
      )}
      <p className="muted mt-2 max-w-2xl text-xs">
        Hire records hold logistics only. Do not enter Social Security numbers, bank details, or government ID numbers here.
        {hire.status === "completed" ? " A completed hire can no longer be edited." : ""}
      </p>
      <p className="muted mt-1 max-w-2xl text-xs">
        If the application is later reopened, rejected, or withdrawn, this hire record stays. Hiring the same application again does not
        create a new hire or send a new hire.created event; it keeps this one, whatever its status.
      </p>

      {canManage && next.length > 0 && (
        <>
          <h2 className="mt-8 text-lg font-semibold">Status</h2>
          <ActionForm action={setHireStatusAction} className="card mt-3 flex max-w-2xl flex-wrap items-end gap-3">
            <input type="hidden" name="hireId" value={hire.id} />
            <label className="flex flex-col gap-1 text-sm">
              <span>Move to</span>
              <select name="status" className="input" defaultValue={next[0]}>
                {next.map((s) => (
                  <option key={s} value={s}>{HIRE_STATUS_LABELS[s]}</option>
                ))}
              </select>
            </label>
            <label className="flex min-w-[16rem] flex-1 flex-col gap-1 text-sm">
              <span>Reason (needed to cancel)</span>
              <input name="reason" maxLength={500} className="input" />
            </label>
            <SubmitButton variant="secondary">Change status</SubmitButton>
          </ActionForm>
          <p className="muted mt-2 max-w-2xl text-xs">Changing a hire&apos;s status never changes the application, and nobody is emailed.</p>
        </>
      )}

      <h2 className="mt-8 text-lg font-semibold">Onboarding plan</h2>
      <p className="muted mt-1 max-w-2xl text-sm">Plans and tasks for this person will appear here in a later release.</p>

      <h2 className="mt-8 text-lg font-semibold">Activity</h2>
      {activity.length === 0 ? (
        <p className="muted mt-1 text-sm">No recorded changes yet.</p>
      ) : (
        <ul className="mt-2 max-w-2xl space-y-1 text-sm">
          {activity.map((a, i) => (
            <li key={i}>
              <LocalTime iso={a.createdAt.toISOString()} /> {a.actor ?? "System"}:{" "}
              {a.action === "hire_created" ? "created the hire" : a.action === "hire_updated" ? `updated ${(a.data.changed as string[] | undefined)?.join(", ") ?? "details"}` : a.action === "hire_cancelled" ? "cancelled the hire" : `changed status from ${String(a.data.from)} to ${String(a.data.to)}`}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
