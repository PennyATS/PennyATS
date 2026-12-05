/**
 * Hire record rules (#268). Pure, so they are unit tested; `lib/hires.ts` does the database work.
 *
 * A hire holds logistics for someone whose application is `hired`: start date, manager,
 * department, location. It never holds SSNs, bank details, government ID numbers, document
 * images, or EEO answers, and the helpers here have no way to carry them.
 */
import { can, type Actor } from "./permissions";
import { isUuid } from "./validation";

export const HIRE_STATUSES = ["pending", "preboarding", "active", "completed", "cancelled", "no_show"] as const;
export type HireStatus = (typeof HIRE_STATUSES)[number];

export const HIRE_TYPES = ["full_time", "part_time", "contractor", "intern", "temporary", "other"] as const;
export type HireType = (typeof HIRE_TYPES)[number];

export const WORK_ARRANGEMENTS = ["onsite", "hybrid", "remote"] as const;
export type WorkArrangement = (typeof WORK_ARRANGEMENTS)[number];

export const HIRE_STATUS_LABELS: Record<HireStatus, string> = {
  pending: "Pending",
  preboarding: "Preboarding",
  active: "Active",
  completed: "Completed",
  cancelled: "Cancelled",
  no_show: "No show",
};

export const HIRE_TYPE_LABELS: Record<HireType, string> = {
  full_time: "Full-time",
  part_time: "Part-time",
  contractor: "Contractor",
  intern: "Intern",
  temporary: "Temporary",
  other: "Other",
};

export const WORK_ARRANGEMENT_LABELS: Record<WorkArrangement, string> = { onsite: "On-site", hybrid: "Hybrid", remote: "Remote" };

export function isHireStatus(value: unknown): value is HireStatus {
  return typeof value === "string" && (HIRE_STATUSES as readonly string[]).includes(value);
}

/**
 * Allowed status changes. `cancelled` and `no_show` can be reinstated to `pending` (a person
 * changes their mind, or a cancel was a mistake); `completed` is final.
 */
export const HIRE_TRANSITIONS: Record<HireStatus, readonly HireStatus[]> = {
  pending: ["preboarding", "active", "cancelled", "no_show"],
  preboarding: ["pending", "active", "cancelled", "no_show"],
  active: ["completed", "cancelled"],
  completed: [],
  cancelled: ["pending"],
  no_show: ["pending"],
};

export function canTransition(from: HireStatus, to: HireStatus): boolean {
  return HIRE_TRANSITIONS[from].includes(to);
}

/** Statuses that need a written reason. */
export function needsReason(to: HireStatus): boolean {
  return to === "cancelled";
}

export type HireDetails = {
  startDate: string | null;
  managerId: string | null;
  hireType: HireType | null;
  department: string | null;
  location: string | null;
  workArrangement: WorkArrangement | null;
};

export const HIRE_DETAIL_FIELDS = ["startDate", "managerId", "hireType", "department", "location", "workArrangement"] as const satisfies readonly (keyof HireDetails)[];

/** API names for the fields `missingHireFields` flags. */
const REQUIRED_FIELDS = [
  ["startDate", "start_date"],
  ["managerId", "manager_id"],
  ["hireType", "hire_type"],
  ["department", "department"],
  ["location", "location"],
] as const;

/** Details still to fill in, in API (snake_case) names. A hire with any of them is "incomplete". */
export function missingHireFields(hire: Pick<HireDetails, "startDate" | "managerId" | "hireType" | "department" | "location">): string[] {
  return REQUIRED_FIELDS.filter(([key]) => hire[key] === null || hire[key] === "").map(([, name]) => name);
}

/** Map a job's employment type onto a hire type. */
const EMPLOYMENT_TO_HIRE: Record<string, HireType> = {
  full_time: "full_time",
  part_time: "part_time",
  contract: "contractor",
  internship: "intern",
  temporary: "temporary",
};

/** Prefill from the job so the "Hire details" step starts mostly done. */
export function hireDefaultsFromJob(job: {
  department: string | null;
  location: string | null;
  employmentType: string | null;
  workplaceType: string | null;
  hiringManagerId: string | null;
  targetStartDate: string | null;
}): HireDetails {
  const arrangement = job.workplaceType && (WORK_ARRANGEMENTS as readonly string[]).includes(job.workplaceType) ? (job.workplaceType as WorkArrangement) : null;
  return {
    startDate: job.targetStartDate,
    managerId: job.hiringManagerId,
    hireType: job.employmentType ? (EMPLOYMENT_TO_HIRE[job.employmentType] ?? null) : null,
    department: job.department,
    location: job.location,
    workArrangement: arrangement,
  };
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isIsoDate(value: string): boolean {
  const m = DATE.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

export type HireDetailsInput = Partial<{ [K in keyof HireDetails]: HireDetails[K] | undefined }>;
type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);

/**
 * Validate details from a form or the API. Only keys that are present are returned, so a PATCH
 * can change one field; an empty string or null clears a field.
 */
export function parseHireDetails(raw: Record<string, unknown>): Result<HireDetailsInput> {
  const out: HireDetailsInput = {};
  const blank = (v: unknown) => v === null || (typeof v === "string" && v.trim() === "");
  if ("startDate" in raw && raw.startDate !== undefined) {
    if (blank(raw.startDate)) out.startDate = null;
    else if (typeof raw.startDate === "string" && isIsoDate(raw.startDate.trim())) out.startDate = raw.startDate.trim();
    else return { ok: false, error: "Start date must be a real date written YYYY-MM-DD." };
  }
  if ("managerId" in raw && raw.managerId !== undefined) {
    if (blank(raw.managerId)) out.managerId = null;
    else if (typeof raw.managerId === "string" && isUuid(raw.managerId.trim())) out.managerId = raw.managerId.trim();
    else return { ok: false, error: "Manager must be a user id." };
  }
  if ("hireType" in raw && raw.hireType !== undefined) {
    if (blank(raw.hireType)) out.hireType = null;
    else if (oneOf(HIRE_TYPES, raw.hireType)) out.hireType = raw.hireType;
    else return { ok: false, error: `Hire type must be one of ${HIRE_TYPES.join(", ")}.` };
  }
  if ("workArrangement" in raw && raw.workArrangement !== undefined) {
    if (blank(raw.workArrangement)) out.workArrangement = null;
    else if (oneOf(WORK_ARRANGEMENTS, raw.workArrangement)) out.workArrangement = raw.workArrangement;
    else return { ok: false, error: `Work arrangement must be one of ${WORK_ARRANGEMENTS.join(", ")}.` };
  }
  for (const key of ["department", "location"] as const) {
    if (key in raw && raw[key] !== undefined) {
      if (blank(raw[key])) out[key] = null;
      else if (typeof raw[key] === "string" && (raw[key] as string).trim().length <= 200) out[key] = (raw[key] as string).trim();
      else return { ok: false, error: `${key === "department" ? "Department" : "Location"} must be text up to 200 characters.` };
    }
  }
  return { ok: true, value: out };
}

/** Parse the reason for a status change; cancelling needs one. */
export function parseStatusReason(to: HireStatus, raw: unknown): Result<string | null> {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text.length > 500) return { ok: false, error: "The reason must be 500 characters or fewer." };
  if (needsReason(to) && !text) return { ok: false, error: "Cancelling a hire needs a reason." };
  return { ok: true, value: text || null };
}

/** The names of fields whose values differ, for audit entries and `hire.updated` payloads. */
export function changedHireFields(before: HireDetails, patch: HireDetailsInput): (keyof HireDetails)[] {
  return HIRE_DETAIL_FIELDS.filter((k) => k in patch && patch[k] !== undefined && patch[k] !== before[k]);
}

/**
 * Job ids whose hires an actor may see, given the jobs they can see at all (`visibleJobIds`: null
 * means every job). Confidential jobs are already left out of `visible` for people who may not
 * see them, so a hire can never be seen on a job the actor cannot see. Keeps only jobs where the
 * actor holds `onboarding.view`: their role everywhere, or a hiring team role on that job.
 */
export function hireVisibleJobs(actor: Actor, visible: string[] | null): string[] | null {
  if (can(actor, "onboarding.view")) return visible;
  const granted = Object.entries(actor.jobPermissions ?? {})
    .filter(([, perms]) => perms.includes("onboarding.view"))
    .map(([jobId]) => jobId);
  return visible === null ? granted : granted.filter((id) => visible.includes(id));
}

export type HireEventRow = {
  id: string;
  applicationId: string;
  candidateId: string;
  jobId: string;
  status: HireStatus;
  startDate: string | null;
  managerId: string | null;
  hireType: HireType | null;
  department: string | null;
  location: string | null;
  workArrangement: WorkArrangement | null;
};

/**
 * Webhook payload for hire events: ids, status, start date, manager id, and which details are missing.
 * No names, contact details, department or location text, or cancellation reasons: a receiver
 * that needs them fetches the hire through the API with its own scoped key.
 */
export function hireEventPayload(hire: HireEventRow, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    hire_id: hire.id,
    application_id: hire.applicationId,
    candidate_id: hire.candidateId,
    job_id: hire.jobId,
    status: hire.status,
    start_date: hire.startDate,
    manager_id: hire.managerId,
    missing_fields: missingHireFields(hire),
    ...extra,
  };
}
