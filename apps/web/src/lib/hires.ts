/**
 * Hire records (#268): created when an application becomes `hired`, then read by everything
 * after the offer. Used by the UI, the API, and the MCP server, so all three run the same rules,
 * visibility, audit entries, onboarding events, and webhook events. The shape follows
 * docs/onboarding/architecture.md.
 *
 * Visibility reuses the job rules: a hire is visible only on a job the user can see
 * (`visibleJobIds`, so confidential jobs stay confidential) and only with `onboarding.view`
 * there (own role, or a hiring team role on that job). Nothing here emails or contacts anyone.
 */
import { and, desc, eq, inArray, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { applications, candidates, hires, jobs, onboardingEvents, users, type Db } from "@pennyats/db";
import type { SessionUser } from "./auth";
import { db } from "./db";
import { asSystem } from "./db-context";
import { visibleJobIds } from "./hiring";
import {
  canTransition,
  changedHireFields,
  hireDefaultsFromJob,
  hireEventData,
  hireVisibleJobs,
  missingHireFields,
  parseCancelReason,
  parseHireDetails,
  type CancelReasonCode,
  type HireDetails,
  type HireDetailsInput,
  type HireEventRow,
  type HireStatus,
} from "./hire-rules";
import { can } from "./permissions";
import { logAudit } from "./privacy";
import { isUuid } from "./validation";
import { deliverDueWebhooks, queueWebhookEvent } from "./webhooks";
import type { WebhookEvent } from "./webhook-events";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type HireRow = typeof hires.$inferSelect;
export type AuditVia = { actorType?: "user" | "api_key" | "agent" | "system"; apiKeyId?: string | null };

export type HireFailure = { ok: false; code: "not_found" | "forbidden" | "invalid" | "conflict"; message: string };
export type HireResult = { ok: true; hire: HireRow } | HireFailure;

const fail = (code: HireFailure["code"], message: string): HireFailure => ({ ok: false, code, message });

/** The webhook shape of a hire row. */
export const eventRow = (h: HireRow): HireEventRow => ({
  id: h.id, applicationId: h.applicationId, candidateId: h.candidateId, jobId: h.jobId, status: h.status, hireType: h.hireType,
  startDate: h.startDate, managerUserId: h.managerUserId, department: h.department, workArrangement: h.workArrangement,
});

export const detailsOf = (h: HireRow): HireDetails => ({
  startDate: h.startDate, managerUserId: h.managerUserId, hireType: h.hireType, department: h.department,
  location: h.location, workArrangement: h.workArrangement, preferredName: h.preferredName, contactEmail: h.contactEmail,
  jobTitle: h.jobTitle, timeZone: h.timeZone, workEmail: h.workEmail, externalRef: h.externalRef,
});

const snake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/* ---------- Timeline ---------- */

/**
 * Append to the hire's timeline (`onboarding_events`). The table is system-write-only, so this runs
 * after the caller has checked permission; `data` holds ids, enums, and dates only.
 */
async function recordEvent(hireId: string, type: string, data: Record<string, unknown>, actorId: string | null, via: AuditVia = {}): Promise<void> {
  try {
    await asSystem(() =>
      db().insert(onboardingEvents).values({
        hireId,
        type,
        actorType: via.actorType ?? (actorId ? "user" : "system"),
        actorUserId: actorId,
        apiKeyId: via.apiKeyId ?? null,
        data,
      }),
    );
  } catch (err) {
    console.error("Could not record the onboarding event", type, err instanceof Error ? err.message : err);
  }
}

export type HireEventListRow = { id: string; type: string; actorType: string; actorUserId: string | null; data: Record<string, unknown>; createdAt: Date };

/** A hire's timeline, newest first. The caller must already have checked the user may see the hire. */
export async function listHireEvents(user: SessionUser, hireId: string, limit = 100): Promise<HireEventListRow[] | null> {
  if (!(await getHire(user, hireId))) return null;
  return db()
    .select({ id: onboardingEvents.id, type: onboardingEvents.type, actorType: onboardingEvents.actorType, actorUserId: onboardingEvents.actorUserId, data: onboardingEvents.data, createdAt: onboardingEvents.createdAt })
    .from(onboardingEvents)
    .where(eq(onboardingEvents.hireId, hireId))
    .orderBy(desc(onboardingEvents.createdAt), desc(onboardingEvents.id))
    .limit(limit);
}

/* ---------- Visibility ---------- */

/**
 * Job ids whose hires the user may see, or null for every job. Starts from the jobs the user can
 * see at all, then keeps those where they hold `onboarding.view` (their role, or a team role).
 */
export async function hireJobIds(user: SessionUser): Promise<string[] | null> {
  return hireVisibleJobs(user, await visibleJobIds(user));
}

/* ---------- Creating a hire ---------- */

/**
 * Create the hire for an application that just became hired, inside the same transaction.
 * Idempotent: one hire per application (unique index), so hiring twice returns the existing
 * one with `created: false`. `details` override the job's prefilled values; skipping them
 * (null) leaves the hire pending with its missing fields flagged. Queues `hire.created` only
 * when a row was actually inserted. Callers record the audit entry and timeline event after commit.
 */
async function buildHireValues(tx: Tx, app: { id: string; candidateId: string; jobId: string }, actorId: string | null, details: HireDetailsInput | null) {
  const [job] = await tx
    .select({
      title: jobs.title, department: jobs.department, location: jobs.location, employmentType: jobs.employmentType,
      workplaceType: jobs.workplaceType, hiringManagerId: jobs.hiringManagerId, targetStartDate: jobs.targetStartDate,
    })
    .from(jobs)
    .where(eq(jobs.id, app.jobId));
  const [candidate] = await tx.select({ fullName: candidates.fullName, email: candidates.email }).from(candidates).where(eq(candidates.id, app.candidateId));
  const base = hireDefaultsFromJob(job ?? { department: null, location: null, employmentType: null, workplaceType: null, hiringManagerId: null, targetStartDate: null });
  const merged: Record<string, unknown> = { ...base, fullName: candidate?.fullName ?? "", contactEmail: candidate?.email ?? null, jobTitle: job?.title ?? "" };
  for (const key of Object.keys(details ?? {}) as (keyof HireDetails)[]) {
    const value = details?.[key];
    if (value !== undefined && !(key === "jobTitle" && value === null)) merged[key] = value;
  }
  // Hiring never blocks: a manager who is unknown or deactivated (from the form, the API, or the
  // job's own hiring manager) is dropped instead of failing the foreign key, and the hire is
  // created with the manager flagged as missing.
  if (typeof merged.managerUserId === "string") {
    const [manager] = await tx.select({ id: users.id }).from(users).where(and(eq(users.id, merged.managerUserId), eq(users.active, true)));
    if (!manager) merged.managerUserId = null;
  }
  return { applicationId: app.id, candidateId: app.candidateId, jobId: app.jobId, createdBy: actorId, ...merged } as typeof hires.$inferInsert;
}

export async function ensureHire(
  tx: Tx,
  app: { id: string; candidateId: string; jobId: string },
  actorId: string | null,
  details: HireDetailsInput | null = null,
): Promise<{ hire: HireRow | null; created: boolean }> {
  const [existing] = await tx.select().from(hires).where(eq(hires.applicationId, app.id));
  if (existing) return { hire: existing, created: false };
  const values = await buildHireValues(tx, app, actorId, details);
  const [row] = await tx.insert(hires).values(values).onConflictDoNothing({ target: hires.applicationId }).returning();
  if (!row) {
    // Lost a race with a concurrent hire: the other transaction's row is the one hire.
    const [winner] = await tx.select().from(hires).where(eq(hires.applicationId, app.id));
    return { hire: winner ?? null, created: false };
  }
  await queueWebhookEvent(tx, "hire.created", hireEventData.created(eventRow(row)), app.candidateId);
  return { hire: row, created: true };
}

/** After the surrounding transaction commits: the audit entry, timeline event, and webhook delivery for a new hire. */
export async function afterHireCreated(hire: HireRow, actorId: string | null, via: AuditVia = {}, source = "hired") {
  await logAudit("hire_created", actorId, { hire_id: hire.id, application_id: hire.applicationId, job_id: hire.jobId, missing_fields: missingHireFields(hire), source }, via);
  await recordEvent(hire.id, "hire.created", { ...hireEventData.created(eventRow(hire)), source }, actorId, via);
  void deliverDueWebhooks();
}

/* ---------- Reading ---------- */

export type HireListRow = {
  hire: HireRow;
  candidateName: string;
  jobTitle: string;
  managerName: string | null;
};

export type HireFilters = {
  jobId?: string;
  status?: HireStatus;
  /** Only hires missing details. */
  incomplete?: boolean;
  limit: number;
  /** Keyset cursor: createdAt (ISO, millisecond precision) and id of the last row of the previous page. */
  before?: { createdAt: string; id: string };
};

const rowCreated = sql`date_trunc('milliseconds', ${hires.createdAt})`;

export async function listHires(user: SessionUser, f: HireFilters): Promise<HireListRow[]> {
  if (!can(user, "onboarding.view") && Object.keys(user.jobPermissions).length === 0) return [];
  const ids = await hireJobIds(user);
  if (ids !== null && ids.length === 0) return [];
  const where: (SQL | undefined)[] = [
    ids === null ? undefined : inArray(hires.jobId, ids),
    f.jobId ? eq(hires.jobId, f.jobId) : undefined,
    f.status ? eq(hires.status, f.status) : undefined,
    f.incomplete
      ? or(
          sql`${hires.startDate} is null`, sql`${hires.managerUserId} is null`, sql`${hires.hireType} is null`,
          sql`${hires.department} is null`, sql`${hires.location} is null`,
        )
      : undefined,
    f.before
      ? or(
          lt(rowCreated, sql`${f.before.createdAt}::timestamptz`),
          and(sql`${rowCreated} = ${f.before.createdAt}::timestamptz`, lt(hires.id, f.before.id)),
        )
      : undefined,
  ];
  const rows = await db()
    .select({ hire: hires, candidateName: candidates.fullName, jobTitle: jobs.title, managerName: users.name })
    .from(hires)
    .innerJoin(candidates, eq(candidates.id, hires.candidateId))
    .innerJoin(jobs, eq(jobs.id, hires.jobId))
    .leftJoin(users, eq(users.id, hires.managerUserId))
    .where(and(...where))
    .orderBy(desc(rowCreated), desc(hires.id))
    .limit(f.limit);
  return rows;
}

/** One hire, or null when it does not exist or its job is outside the user's hire visibility. */
export async function getHire(user: SessionUser, id: string): Promise<HireListRow | null> {
  if (!isUuid(id)) return null;
  const ids = await hireJobIds(user);
  if (ids !== null && ids.length === 0) return null;
  const [row] = await db()
    .select({ hire: hires, candidateName: candidates.fullName, jobTitle: jobs.title, managerName: users.name })
    .from(hires)
    .innerJoin(candidates, eq(candidates.id, hires.candidateId))
    .innerJoin(jobs, eq(jobs.id, hires.jobId))
    .leftJoin(users, eq(users.id, hires.managerUserId))
    .where(and(eq(hires.id, id), ids === null ? undefined : inArray(hires.jobId, ids)));
  return row ?? null;
}

/** The hire for an application, when the user may see hires on its job. */
export async function getHireForApplication(user: SessionUser, applicationId: string): Promise<HireRow | null> {
  if (!isUuid(applicationId)) return null;
  const ids = await hireJobIds(user);
  if (ids !== null && ids.length === 0) return null;
  const [row] = await db()
    .select()
    .from(hires)
    .where(and(eq(hires.applicationId, applicationId), ids === null ? undefined : inArray(hires.jobId, ids)));
  return row ?? null;
}

/* ---------- Changing ---------- */

async function activeManager(id: string): Promise<boolean> {
  const [row] = await db().select({ id: users.id }).from(users).where(and(eq(users.id, id), eq(users.active, true)));
  return Boolean(row);
}

/** Fill in or correct details. Needs `onboarding.manage_hires` on the hire's job. */
export async function updateHireDetails(user: SessionUser, id: string, raw: Record<string, unknown>, via: AuditVia = {}): Promise<HireResult> {
  const current = await getHire(user, id);
  if (!current) return fail("not_found", "Hire not found.");
  if (!can(user, "onboarding.manage_hires", { jobId: current.hire.jobId })) return fail("forbidden", "You do not have permission to change hires on this job.");
  if (current.hire.status === "completed") return fail("conflict", "A completed hire can no longer be edited.");
  const parsed = parseHireDetails(raw);
  if (!parsed.ok) return fail("invalid", parsed.error);
  const patch = parsed.value;
  if (patch.managerUserId && !(await activeManager(patch.managerUserId))) return fail("invalid", "Manager must be an active user.");
  if (patch.startDate === null && current.hire.status === "preboarding") return fail("conflict", "A hire in preboarding needs a start date.");
  const changed = changedHireFields(detailsOf(current.hire), patch);
  if (changed.length === 0) return { ok: true, hire: current.hire };
  const names = changed.map(snake);
  const updated = await db().transaction(async (tx) => {
    const [row] = await tx.update(hires).set({ ...patch, jobTitle: patch.jobTitle ?? undefined, updatedAt: new Date() }).where(and(eq(hires.id, id), ne(hires.status, "completed"))).returning();
    if (!row) return null;
    await queueWebhookEvent(tx, "hire.updated", hireEventData.updated(eventRow(row), names, current.hire.startDate), row.candidateId);
    return row;
  });
  if (!updated) return fail("conflict", "The hire changed or was completed. Reload and try again.");
  await logAudit("hire_updated", user.id, { hire_id: id, job_id: updated.jobId, changed: names }, via);
  await recordEvent(id, "hire.updated", hireEventData.updated(eventRow(updated), names, current.hire.startDate), user.id, via);
  void deliverDueWebhooks();
  return { ok: true, hire: updated };
}

type Reason = { code: CancelReasonCode; note: string | null };

/**
 * Move a hire to another status along the allowed transitions. Cancelling needs a reason code
 * (and an optional staff note that never leaves PennyATS); starting records `started_at` and
 * queues `hire.started`; completing, no show, and cancelling queue their own events; anything
 * else, such as reopening to `pending`, queues `hire.updated`. Never touches the application:
 * a cancelled hire stays hired until someone changes the application on purpose.
 */
async function transition(user: SessionUser, id: string, to: HireStatus, reason: Reason | null, via: AuditVia): Promise<HireResult> {
  const current = await getHire(user, id);
  if (!current) return fail("not_found", "Hire not found.");
  const from = current.hire.status;
  if (!can(user, "onboarding.manage_hires", { jobId: current.hire.jobId })) return fail("forbidden", "You do not have permission to change hires on this job.");
  if (!canTransition(from, to)) return fail("conflict", `A hire cannot move from ${from} to ${to}.`);
  if (to === "preboarding" && !current.hire.startDate) return fail("conflict", "A hire needs a start date before preboarding.");
  const now = new Date();
  const set: Partial<typeof hires.$inferInsert> = { status: to, updatedAt: now };
  if (to === "active") set.startedAt = now;
  if (to === "completed") set.completedAt = now;
  if (to === "cancelled" && reason) Object.assign(set, { cancelledAt: now, cancelReasonCode: reason.code, cancelNote: reason.note });
  if (to === "pending" && (from === "cancelled" || from === "no_show")) Object.assign(set, { cancelledAt: null, cancelReasonCode: null, cancelNote: null });
  const apiVia = via.actorType === "api_key" || via.actorType === "agent" ? "api" : "user";
  const updated = await db().transaction(async (tx) => {
    const [row] = await tx.update(hires).set(set).where(and(eq(hires.id, id), eq(hires.status, from))).returning();
    if (!row) return null;
    const ev = eventRow(row);
    const [event, data]: [WebhookEvent, Record<string, unknown>] =
      to === "active" ? ["hire.started", hireEventData.started(ev, now, apiVia)]
      : to === "completed" ? ["hire.completed", hireEventData.completed(ev, now)]
      : to === "no_show" ? ["hire.no_show", hireEventData.noShow(ev)]
      : to === "cancelled" ? ["hire.cancelled", hireEventData.cancelled(ev, reason?.code ?? "other")]
      : ["hire.updated", hireEventData.updated(ev, ["status"])];
    await queueWebhookEvent(tx, event, data, row.candidateId);
    return { row, event, data };
  });
  if (!updated) return fail("conflict", "The hire changed. Reload and try again.");
  const { row, event, data } = updated;
  await logAudit(to === "cancelled" ? "hire_cancelled" : "hire_status_changed", user.id, { hire_id: id, job_id: row.jobId, from, to, ...(reason ? { reason_code: reason.code } : {}) }, via);
  await recordEvent(id, event, data, user.id, via);
  void deliverDueWebhooks();
  return { ok: true, hire: row };
}

/** Confirm Day 1: pending or preboarding becomes active, and `hire.started` is queued. */
export const startHire = (user: SessionUser, id: string, via: AuditVia = {}) => transition(user, id, "active", null, via);

/** Cancel a pending or preboarding hire with a reason code. The application stays hired. */
export async function cancelHire(user: SessionUser, id: string, rawCode: unknown, rawNote: unknown, via: AuditVia = {}): Promise<HireResult> {
  const reason = parseCancelReason(rawCode, rawNote);
  if (!reason.ok) return fail("invalid", reason.error);
  return transition(user, id, "cancelled", reason.value, via);
}

/** Other manual status changes: no show, completed, or reopening a cancelled or no-show hire to pending. */
export const setHireStatus = (user: SessionUser, id: string, to: Exclude<HireStatus, "cancelled" | "active">, via: AuditVia = {}) => transition(user, id, to, null, via);

/**
 * Create a hire by hand for an application that is already hired (API and MCP "create").
 * Not for applications that are not hired: that stays a separate, explicit pipeline action.
 */
export async function createHireForApplication(user: SessionUser, applicationId: string, raw: Record<string, unknown>, via: AuditVia = {}): Promise<HireResult & { created?: boolean }> {
  if (!isUuid(applicationId)) return fail("not_found", "Application not found.");
  const ids = await visibleJobIds(user);
  const [app] = await db().select().from(applications).where(and(eq(applications.id, applicationId), ids === null ? undefined : inArray(applications.jobId, ids)));
  if (!app) return fail("not_found", "Application not found.");
  if (!can(user, "onboarding.manage_hires", { jobId: app.jobId })) return fail("forbidden", "You do not have permission to create hires on this job.");
  if (app.status !== "hired") return fail("conflict", "Only an application that is hired can have a hire record.");
  const parsed = parseHireDetails(raw);
  if (!parsed.ok) return fail("invalid", parsed.error);
  if (parsed.value.managerUserId && !(await activeManager(parsed.value.managerUserId))) return fail("invalid", "Manager must be an active user.");
  const { hire, created } = await db().transaction((tx) => ensureHire(tx, app, user.id, parsed.value));
  if (!hire) return fail("conflict", "A hire record already exists for this application.");
  if (created) await afterHireCreated(hire, user.id, via, "manual");
  return { ok: true, hire, created };
}

/* ---------- Backfill ---------- */

/** Hired applications with no hire record, on jobs the user can see. */
async function unbackfilled(user: SessionUser) {
  const ids = await visibleJobIds(user);
  if (ids !== null && ids.length === 0) return [];
  return db()
    .select({ id: applications.id, candidateId: applications.candidateId, jobId: applications.jobId })
    .from(applications)
    .leftJoin(hires, eq(hires.applicationId, applications.id))
    .where(and(eq(applications.status, "hired"), sql`${hires.id} is null`, ids === null ? undefined : inArray(applications.jobId, ids)));
}

/** Backfill is an explicit admin action: needs both hire management and workspace settings. */
export const canBackfillHires = (user: SessionUser) => can(user, "onboarding.manage_hires") && can(user, "settings.manage");

/** How many hired applications would get a hire record. Changes nothing. */
export async function countBackfillCandidates(user: SessionUser): Promise<number> {
  if (!canBackfillHires(user)) return 0;
  return (await unbackfilled(user)).length;
}

/**
 * Create `pending` hire records for applications hired before hires existed. Runs only when an
 * admin asks for it, writes one audit entry with the count, and queues no webhook events, so
 * history never triggers downstream automation. Idempotent: running it again finds nothing.
 */
export async function backfillHires(user: SessionUser, via: AuditVia = {}): Promise<{ ok: true; created: number } | HireFailure> {
  if (!canBackfillHires(user)) return fail("forbidden", "Backfilling hire records needs the manage hires and workspace settings permissions.");
  const apps = await unbackfilled(user);
  let created = 0;
  await db().transaction(async (tx) => {
    for (const app of apps) {
      const values = await buildHireValues(tx, app, user.id, null);
      const rows = await tx.insert(hires).values(values).onConflictDoNothing({ target: hires.applicationId }).returning({ id: hires.id });
      created += rows.length;
    }
  });
  await logAudit("hires_backfilled", user.id, { created, considered: apps.length }, via);
  return { ok: true, created };
}
