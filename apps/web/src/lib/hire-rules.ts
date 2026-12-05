/**
 * Hire record rules (#268). Pure, so they are unit tested; `lib/hires.ts` does the database work.
 *
 * A hire holds logistics for someone whose application is `hired`: start date, manager,
 * department, location. It never holds SSNs, bank details, government ID numbers, document
 * images, or EEO answers, and the helpers here have no way to carry them.
 */
import { EMPLOYMENT_TYPES } from "./job-fields";
import { can, type Actor } from "./permissions";
import { isUuid } from "./validation";

export const HIRE_STATUSES = ["pending", "preboarding", "active", "completed", "cancelled", "no_show"] as const;
export type HireStatus = (typeof HIRE_STATUSES)[number];

/** Same keys as the job form's employment type, so a job can prefill the hire (docs/onboarding/architecture.md). */
export const HIRE_TYPES = ["full_time", "part_time", "contract", "internship", "temporary"] as const;
export type HireType = (typeof HIRE_TYPES)[number];

export const WORK_ARRANGEMENTS = ["onsite", "hybrid", "remote"] as const;
export type WorkArrangement = (typeof WORK_ARRANGEMENTS)[number];

/** Why a hire was cancelled. A code only: the code goes in events, the note stays with staff. */
export const CANCEL_REASON_CODES = ["offer_declined", "offer_rescinded", "withdrew", "no_show", "other"] as const;
export type CancelReasonCode = (typeof CANCEL_REASON_CODES)[number];

export const CANCEL_REASON_LABELS: Record<CancelReasonCode, string> = {
  offer_declined: "Offer declined",
  offer_rescinded: "Offer rescinded",
  withdrew: "Candidate withdrew",
  no_show: "Did not show up",
  other: "Other",
};

export const HIRE_STATUS_LABELS: Record<HireStatus, string> = {
  pending: "Pending",
  preboarding: "Preboarding",
  active: "Active",
  completed: "Completed",
  cancelled: "Cancelled",
  no_show: "No show",
};

export const HIRE_TYPE_LABELS: Record<HireType, string> = { ...EMPLOYMENT_TYPES };

export const WORK_ARRANGEMENT_LABELS: Record<WorkArrangement, string> = { onsite: "On-site", hybrid: "Hybrid", remote: "Remote" };

export function isHireStatus(value: unknown): value is HireStatus {
  return typeof value === "string" && (HIRE_STATUSES as readonly string[]).includes(value);
}

/**
 * Allowed status changes (docs/onboarding/architecture.md). `preboarding` comes from starting a
 * plan (a later phase) and needs a start date. `cancelled` and `no_show` can be reopened to
 * `pending`; `completed` is final.
 */
export const HIRE_TRANSITIONS: Record<HireStatus, readonly HireStatus[]> = {
  pending: ["preboarding", "active", "cancelled", "no_show"],
  preboarding: ["active", "cancelled", "no_show"],
  active: ["completed"],
  completed: [],
  cancelled: ["pending"],
  no_show: ["pending"],
};

export function canTransition(from: HireStatus, to: HireStatus): boolean {
  return HIRE_TRANSITIONS[from].includes(to);
}

/** The hire states in which the application may be moved out of `hired`. */
export const UNHIRE_OK_STATUSES: readonly HireStatus[] = ["cancelled", "no_show"];

/** The message when someone tries to un-hire an application whose hire is still going. */
export const CANCEL_HIRE_FIRST = "This application has an open hire record. Cancel the hire first (Hires, then the person), then change the application.";

export type HireDetails = {
  startDate: string | null;
  managerUserId: string | null;
  hireType: HireType | null;
  department: string | null;
  location: string | null;
  workArrangement: WorkArrangement | null;
  preferredName: string | null;
  contactEmail: string | null;
  jobTitle: string;
  timeZone: string | null;
  workEmail: string | null;
  externalRef: string | null;
};

export const HIRE_DETAIL_FIELDS = [
  "startDate", "managerUserId", "hireType", "department", "location", "workArrangement",
  "preferredName", "contactEmail", "jobTitle", "timeZone", "workEmail", "externalRef",
] as const satisfies readonly (keyof HireDetails)[];

/** API names for the fields `missingHireFields` flags. */
const REQUIRED_FIELDS = [
  ["startDate", "start_date"],
  ["managerUserId", "manager_user_id"],
  ["hireType", "hire_type"],
  ["department", "department"],
  ["location", "location"],
] as const;

/** Details still to fill in, in API (snake_case) names. A hire with any of them is "incomplete". */
export function missingHireFields(hire: Pick<HireDetails, "startDate" | "managerUserId" | "hireType" | "department" | "location">): string[] {
  return REQUIRED_FIELDS.filter(([key]) => hire[key] === null || hire[key] === "").map(([, name]) => name);
}

/** Prefill from the job so the "Hire details" step starts mostly done. */
export function hireDefaultsFromJob(job: {
  department: string | null;
  location: string | null;
  employmentType: string | null;
  workplaceType: string | null;
  hiringManagerId: string | null;
  targetStartDate: string | null;
}): Pick<HireDetails, "startDate" | "managerUserId" | "hireType" | "department" | "location" | "workArrangement"> {
  const arrangement = job.workplaceType && (WORK_ARRANGEMENTS as readonly string[]).includes(job.workplaceType) ? (job.workplaceType as WorkArrangement) : null;
  const hireType = job.employmentType && (HIRE_TYPES as readonly string[]).includes(job.employmentType) ? (job.employmentType as HireType) : null;
  return {
    startDate: job.targetStartDate,
    managerUserId: job.hiringManagerId,
    hireType,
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

export type HireDetailsInput = Partial<{ [K in keyof HireDetails]: HireDetails[K] | null | undefined }>;
type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);

const TEXT_FIELDS = [
  ["department", "Department"],
  ["location", "Location"],
  ["preferredName", "Preferred name"],
  ["timeZone", "Time zone"],
  ["externalRef", "External reference"],
] as const;
const EMAIL_FIELDS = [
  ["contactEmail", "Contact email"],
  ["workEmail", "Work email"],
] as const;

/**
 * Validate details from a form or the API. Only keys that are present are returned, so a PATCH
 * can change one field; an empty string or null clears a field (except the job title, which a hire always has).
 */
export function parseHireDetails(raw: Record<string, unknown>): Result<HireDetailsInput> {
  const out: HireDetailsInput = {};
  const blank = (v: unknown) => v === null || (typeof v === "string" && v.trim() === "");
  if ("startDate" in raw && raw.startDate !== undefined) {
    if (blank(raw.startDate)) out.startDate = null;
    else if (typeof raw.startDate === "string" && isIsoDate(raw.startDate.trim())) out.startDate = raw.startDate.trim();
    else return { ok: false, error: "Start date must be a real date written YYYY-MM-DD." };
  }
  if ("managerUserId" in raw && raw.managerUserId !== undefined) {
    if (blank(raw.managerUserId)) out.managerUserId = null;
    else if (typeof raw.managerUserId === "string" && isUuid(raw.managerUserId.trim())) out.managerUserId = raw.managerUserId.trim();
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
  for (const [key, label] of TEXT_FIELDS) {
    if (key in raw && raw[key] !== undefined) {
      if (blank(raw[key])) out[key] = null;
      else if (typeof raw[key] === "string" && (raw[key] as string).trim().length <= 200) out[key] = (raw[key] as string).trim();
      else return { ok: false, error: `${label} must be text up to 200 characters.` };
    }
  }
  for (const [key, label] of EMAIL_FIELDS) {
    if (key in raw && raw[key] !== undefined) {
      const v = typeof raw[key] === "string" ? (raw[key] as string).trim() : raw[key];
      if (blank(v)) out[key] = null;
      else if (typeof v === "string" && v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) out[key] = v;
      else return { ok: false, error: `${label} must be an email address.` };
    }
  }
  if ("jobTitle" in raw && raw.jobTitle !== undefined) {
    if (typeof raw.jobTitle === "string" && raw.jobTitle.trim() !== "" && raw.jobTitle.trim().length <= 200) out.jobTitle = raw.jobTitle.trim();
    else return { ok: false, error: "Job title must be text up to 200 characters, and cannot be empty." };
  }
  return { ok: true, value: out };
}

/** Parse the reason for cancelling: a code from the list, and an optional note for staff. */
export function parseCancelReason(rawCode: unknown, rawNote: unknown): Result<{ code: CancelReasonCode; note: string | null }> {
  if (!oneOf(CANCEL_REASON_CODES, rawCode)) return { ok: false, error: `The reason must be one of ${CANCEL_REASON_CODES.join(", ")}.` };
  const note = typeof rawNote === "string" ? rawNote.trim() : "";
  if (note.length > 500) return { ok: false, error: "The note must be 500 characters or fewer." };
  return { ok: true, value: { code: rawCode, note: note || null } };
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
  hireType: HireType | null;
  startDate: string | null;
  managerUserId: string | null;
  department: string | null;
  workArrangement: WorkArrangement | null;
};

/**
 * Payloads for hire events, exactly as docs/onboarding/architecture.md lists them. Ids, enums,
 * dates, and the short department label only: no names, contact details, notes, or free text. A
 * receiver that needs more fetches the hire through the API with its own scoped key.
 */
export const hireEventData = {
  created: (h: HireEventRow) => ({
    hire_id: h.id, application_id: h.applicationId, candidate_id: h.candidateId, job_id: h.jobId, status: h.status,
    hire_type: h.hireType, start_date: h.startDate, manager_user_id: h.managerUserId, department: h.department, work_arrangement: h.workArrangement,
  }),
  updated: (h: HireEventRow, changed: string[], previousStartDate?: string | null) => ({
    hire_id: h.id, changed, start_date: h.startDate, manager_user_id: h.managerUserId,
    ...(changed.includes("start_date") ? { previous_start_date: previousStartDate ?? null } : {}),
  }),
  started: (h: HireEventRow, startedAt: Date, via: "user" | "rule" | "api") => ({
    hire_id: h.id, application_id: h.applicationId, job_id: h.jobId, start_date: h.startDate, started_at: startedAt.toISOString(), via,
  }),
  completed: (h: HireEventRow, completedAt: Date) => ({ hire_id: h.id, application_id: h.applicationId, job_id: h.jobId, completed_at: completedAt.toISOString() }),
  noShow: (h: HireEventRow) => ({ hire_id: h.id, application_id: h.applicationId, job_id: h.jobId, start_date: h.startDate }),
  cancelled: (h: HireEventRow, reasonCode: CancelReasonCode) => ({
    hire_id: h.id, application_id: h.applicationId, candidate_id: h.candidateId, job_id: h.jobId, reason_code: reasonCode,
  }),
};
