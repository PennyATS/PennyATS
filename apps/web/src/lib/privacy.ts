import { asc, count, eq, inArray, lt, sql } from "drizzle-orm";
import {
  activity,
  applicationNotes,
  applicationAnswers,
  applications,
  auditLog,
  candidates,
  candidateAliases,
  candidateAvailabilityWindows,
  candidateEeoResponses,
  emails,
  hires,
  onboardingEvents,
  interviewInterviewers,
  interviews,
  jobs,
  notes,
  schedulingDeliveries,
  workflowRuns,
  workflowSteps,
  scorecards,
  settings,
  stages,
  users,
} from "@pennyats/db";
import { db } from "./db";
import { asSystem } from "./db-context";
import { readPrivacySettings, retentionCutoff, type PrivacySettings } from "./privacy-rules";
import { openSchedulingBody } from "./scheduling-secrets";
import {
  buildSettingsAuditData,
  readAuditSettings,
  redactAuditValue,
  settingsChangedEqual,
  type AuditAction,
  type AuditRetentionSettings,
} from "./audit";
import { openSensitiveField } from "./field-encryption";
import { exportIntegrity } from "./integrity/export";
import { storage } from "./storage";

// No Next.js imports in this file: the scheduled purge script (scripts/privacy-purge.mts) uses it too.

const SETTINGS_KEY = "privacy";
const AUDIT_SETTINGS_KEY = "audit";

export type { AuditAction, AuditRetentionSettings };

/** Writes a workspace setting and records a redacted before/after snapshot in `audit_log`. */
export async function saveAuditedSetting(
  key: string,
  value: unknown,
  actorId: string | null,
): Promise<void> {
  await db().transaction(async (tx) => {
    const [existing] = await tx.select().from(settings).where(eq(settings.key, key));
    const before = existing?.value ?? null;
    await tx
      .insert(settings)
      .values({ key, value })
      .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
    if (!settingsChangedEqual(before, value)) {
      await tx.insert(auditLog).values({
        action: "settings_changed",
        actorId,
        actorType: actorId ? "user" : "system",
        data: buildSettingsAuditData(key, before, value),
      });
    }
  });
}

export async function getPrivacySettings(): Promise<PrivacySettings> {
  const [row] = await db().select().from(settings).where(eq(settings.key, SETTINGS_KEY));
  return readPrivacySettings(row?.value);
}

export async function savePrivacySettings(value: PrivacySettings, actorId: string): Promise<void> {
  await saveAuditedSetting(SETTINGS_KEY, value, actorId);
}

export async function getAuditSettings(): Promise<AuditRetentionSettings> {
  const [row] = await db().select().from(settings).where(eq(settings.key, AUDIT_SETTINGS_KEY));
  return readAuditSettings(row?.value);
}

export async function saveAuditSettings(value: AuditRetentionSettings, actorId: string): Promise<void> {
  await saveAuditedSetting(AUDIT_SETTINGS_KEY, value, actorId);
}

export async function expiredAuditEntryCount(months: number, now: Date = new Date()): Promise<number> {
  const cutoff = retentionCutoff(months, now);
  const [{ total }] = await db()
    .select({ total: count() })
    .from(auditLog)
    .where(lt(auditLog.createdAt, cutoff));
  return total;
}

export async function purgeExpiredAuditEntries(
  months: number,
  actorId: string | null,
  now: Date = new Date(),
): Promise<number> {
  const cutoff = retentionCutoff(months, now);
  return db().transaction(async (tx) => {
    const removed = await tx
      .delete(auditLog)
      .where(lt(auditLog.createdAt, cutoff))
      .returning({ id: auditLog.id });
    if (removed.length > 0) {
      await tx.insert(auditLog).values({
        action: "audit_retention_purge",
        actorId,
        actorType: actorId ? "user" : "system",
        data: { count: removed.length, retentionMonths: months },
      });
    }
    return removed.length;
  });
}

/**
 * Permanently delete candidates and everything attached to them: applications, stage
 * history, scorecards, notes, emails, and resume files. Writes one audit entry with the
 * count and reason only, never the person's details. Returns how many were deleted.
 */
export async function deleteCandidates(
  ids: string[],
  opts: {
    actorId: string | null;
    reason: string | null;
    action: "candidate_deleted" | "retention_purge";
    /** Set when the deletion came through the API. */
    via?: { actorType: "api_key" | "agent"; apiKeyId: string; keyLabel: string };
  },
): Promise<number> {
  if (ids.length === 0) return 0;

  // Collect attached file keys with system scope so confidential-job attachments are never orphaned
  // when a user with privacy.delete (but not jobs.view_confidential) deletes a candidate; we only
  // delete keys belonging to candidates actually removed by the RLS-scoped delete below.
  const [aliasFiles, answerFiles] = await asSystem(() => Promise.all([
    db().select({ candidateId: candidateAliases.candidateId, resumeKey: candidateAliases.resumeKey })
      .from(candidateAliases).where(inArray(candidateAliases.candidateId, ids)),
    db().select({ candidateId: applications.candidateId, resumeKey: applicationAnswers.fileKey })
      .from(applicationAnswers)
      .innerJoin(applications, eq(applications.id, applicationAnswers.applicationId))
      .where(inArray(applications.candidateId, ids)),
  ]));

  const deleted = await db().transaction(async (tx) => {
    // Related rows go with the candidate through ON DELETE CASCADE foreign keys.
    const rows = await tx
      .delete(candidates)
      .where(inArray(candidates.id, ids))
      .returning({ id: candidates.id, resumeKey: candidates.resumeKey });
    if (rows.length > 0) {
      await tx.insert(auditLog).values({
        action: opts.action,
        actorId: opts.actorId,
        actorType: opts.via?.actorType ?? (opts.actorId ? "user" : "system"),
        apiKeyId: opts.via?.apiKeyId ?? null,
        data: { count: rows.length, ...(opts.reason ? { reason: opts.reason } : {}), ...(opts.via ? { key: opts.via.keyLabel } : {}) },
      });
    }
    const deletedIds = new Set(rows.map((r) => r.id));
    return {
      count: rows.length,
      keys: [
        ...rows.map((r) => r.resumeKey),
        ...aliasFiles.filter((r) => deletedIds.has(r.candidateId)).map((r) => r.resumeKey),
        ...answerFiles.filter((r) => deletedIds.has(r.candidateId)).map((r) => r.resumeKey),
      ],
    };
  });

  // Files are removed after the database commit. If this fails, the files are orphaned
  // (nothing points to them) and a retry of the folder cleanup is safe.
  for (const key of deleted.keys) {
    if (key) await storage.delete(key).catch(() => {});
  }
  return deleted.count;
}

/**
 * Candidates past the retention period: no active or hired application, and nothing has
 * happened on their record (applied, moved, noted, scored) since the cutoff.
 */
export async function expiredCandidateIds(months: number, now: Date = new Date()): Promise<string[]> {
  const cutoff = retentionCutoff(months, now);
  const rows = await db().execute<{ id: string }>(sql`
    select c.id from candidates c
    where not exists (
      select 1 from applications a
      where a.candidate_id = c.id and a.status in ('active', 'hired')
    )
    and greatest(
      c.created_at,
      (select max(greatest(a.applied_at, a.stage_changed_at)) from applications a where a.candidate_id = c.id),
      (select max(ac.created_at) from activity ac join applications a on a.id = ac.application_id where a.candidate_id = c.id),
      (select max(n.created_at) from notes n where n.candidate_id = c.id),
      (select max(s.updated_at) from scorecards s join applications a on a.id = s.application_id where a.candidate_id = c.id)
    ) < ${cutoff.toISOString()}::timestamptz
  `);
  // Raw sql params don't serialize Date objects with postgres-js, hence the ISO string and cast.
  return Array.from(rows, (r) => r.id);
}

/** Everything stored about one candidate, for a data access request. Null if not found. */
// user_onboarding (#146) stores only user_id and timestamps — no candidate data — so it is
// not part of exportCandidate. Confirmed in packages/schema/src/coverage.ts (NOT_IN_V1).

export async function exportCandidate(candidateId: string) {
  const [candidate] = await db().select().from(candidates).where(eq(candidates.id, candidateId));
  if (!candidate) return null;

  const apps = await db()
    .select({
      id: applications.id,
      job: jobs.title,
      stage: stages.name,
      status: applications.status,
      rejectionReason: applications.rejectionReason,
      appliedAt: applications.appliedAt,
      stageChangedAt: applications.stageChangedAt,
    })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .leftJoin(stages, eq(stages.id, applications.stageId))
    .where(eq(applications.candidateId, candidateId))
    .orderBy(asc(applications.appliedAt));
  const appIds = apps.map((a) => a.id);
  const answers = appIds.length
    ? await db().select().from(applicationAnswers).where(inArray(applicationAnswers.applicationId, appIds))
      .orderBy(asc(applicationAnswers.position), asc(applicationAnswers.createdAt), asc(applicationAnswers.id))
    : [];
  // The EEO table is system-only under RLS. This one read is used only after the
  // caller has checked privacy.export; hiring views and API serializers never join it.
  const [eeo] = await asSystem(() => db().select().from(candidateEeoResponses).where(eq(candidateEeoResponses.candidateId, candidateId)));

  const loop = appIds.length
    ? await db()
        .select({
          id: interviews.id,
          applicationId: interviews.applicationId,
          name: interviews.name,
          stage: interviews.stageName,
          durationMinutes: interviews.durationMinutes,
          scheduledAt: interviews.scheduledAt,
          scheduledTimeZone: interviews.scheduledTimeZone,
          meetingLocation: interviews.meetingLocation,
          googleEventId: interviews.googleEventId,
          googleSyncError: interviews.googleSyncError,
          googleRsvps: interviews.googleRsvps,
          googleLastSyncedAt: interviews.googleLastSyncedAt,
          completedAt: interviews.completedAt,
          cancelledAt: interviews.cancelledAt,
        })
        .from(interviews)
        .where(inArray(interviews.applicationId, appIds))
        .orderBy(asc(interviews.createdAt))
    : [];
  const loopPeople = loop.length
    ? await db()
        .select({ interviewId: interviewInterviewers.interviewId, name: users.name })
        .from(interviewInterviewers)
        .innerJoin(users, eq(users.id, interviewInterviewers.userId))
        .where(inArray(interviewInterviewers.interviewId, loop.map((i) => i.id)))
    : [];

  const mergedProfiles = await db().select({ mergedAt: candidateAliases.mergedAt, snapshot: candidateAliases.snapshot, resumeKey: candidateAliases.resumeKey })
    .from(candidateAliases).where(eq(candidateAliases.candidateId, candidateId));
  const [candidateNotes, cards, history, sent, availability, schedulingMail, appNotes] = await Promise.all([
    db()
      .select({ author: users.name, body: notes.body, createdAt: notes.createdAt })
      .from(notes)
      .innerJoin(users, eq(users.id, notes.authorId))
      .where(eq(notes.candidateId, candidateId))
      .orderBy(asc(notes.createdAt)),
    appIds.length
      ? db()
          .select({
            applicationId: scorecards.applicationId,
            author: users.name,
            stage: scorecards.stageName,
            recommendation: scorecards.recommendation,
            ratings: scorecards.ratings,
            summary: scorecards.summary,
            updatedAt: scorecards.updatedAt,
          })
          .from(scorecards)
          .innerJoin(users, eq(users.id, scorecards.authorId))
          .where(inArray(scorecards.applicationId, appIds))
      : [],
    appIds.length
      ? db()
          .select({ applicationId: activity.applicationId, type: activity.type, data: activity.data, createdAt: activity.createdAt })
          .from(activity)
          .where(inArray(activity.applicationId, appIds))
          .orderBy(asc(activity.createdAt))
      : [],
    db().select().from(emails).where(eq(emails.candidateId, candidateId)),
    appIds.length ? db().select({ applicationId: candidateAvailabilityWindows.applicationId,
      startsAt: candidateAvailabilityWindows.startsAt, endsAt: candidateAvailabilityWindows.endsAt,
      timeZone: candidateAvailabilityWindows.timeZone, source: candidateAvailabilityWindows.source })
      .from(candidateAvailabilityWindows)
      .where(inArray(candidateAvailabilityWindows.applicationId, appIds)) : [],
    appIds.length ? db().select({ applicationId: schedulingDeliveries.applicationId,
      kind: schedulingDeliveries.kind, recipientEmail: schedulingDeliveries.recipientEmail,
      subject: schedulingDeliveries.subject, bodyEncrypted: schedulingDeliveries.bodyEncrypted,
      status: schedulingDeliveries.status, scheduledFor: schedulingDeliveries.scheduledFor,
      sentAt: schedulingDeliveries.sentAt })
      .from(schedulingDeliveries).where(inArray(schedulingDeliveries.applicationId, appIds)) : [],
    appIds.length ? db().select({ applicationId: applicationNotes.applicationId, kind: applicationNotes.kind,
      body: applicationNotes.body, createdAt: applicationNotes.createdAt, updatedAt: applicationNotes.updatedAt })
      .from(applicationNotes).where(inArray(applicationNotes.applicationId, appIds)) : [],
  ]);

  // Hires (#268): the record's own details and its timeline (event types and dates only), no manager identity
  // and no staff notes. EEO answers are never read.
  const hireRows = await asSystem(async () => {
    const rows = await db().select({ id: hires.id, applicationId: hires.applicationId, status: hires.status, startDate: hires.startDate,
      hireType: hires.hireType, fullName: hires.fullName, preferredName: hires.preferredName, contactEmail: hires.contactEmail, jobTitle: hires.jobTitle,
      department: hires.department, location: hires.location, workArrangement: hires.workArrangement, timeZone: hires.timeZone,
      cancelReasonCode: hires.cancelReasonCode, createdAt: hires.createdAt })
      .from(hires).where(eq(hires.candidateId, candidateId));
    const events = rows.length
      ? await db().select({ hireId: onboardingEvents.hireId, type: onboardingEvents.type, createdAt: onboardingEvents.createdAt })
          .from(onboardingEvents).where(inArray(onboardingEvents.hireId, rows.map((r) => r.id)))
      : [];
    return rows.map(({ id, ...row }) => ({ ...row, events: events.filter((e) => e.hireId === id).map((e) => ({ type: e.type, createdAt: e.createdAt })) }));
  });

  const { resumeKey, searchVector: _searchVector, ...profile } = candidate;
  return {
    exportedAt: new Date().toISOString(),
    profile: { ...profile, resumeOnFile: Boolean(resumeKey) },
    workflowHistory: appIds.length ? await db().select({ applicationId: workflowRuns.applicationId,
      trigger: workflowRuns.trigger, at: workflowRuns.createdAt, position: workflowSteps.position,
      action: sql<string>`${workflowSteps.action}->>'type'`, status: workflowSteps.status })
      .from(workflowRuns).innerJoin(workflowSteps, eq(workflowSteps.runId, workflowRuns.id))
      .where(inArray(workflowRuns.applicationId, appIds)).orderBy(workflowRuns.createdAt, workflowSteps.position) : [],
    voluntaryEeo: eeo ? {
      ...eeo,
      gender: eeo.gender
        ? openSensitiveField(eeo.gender, { candidateId, field: "eeo.gender" }) : null,
      raceEthnicity: eeo.raceEthnicity
        ? openSensitiveField(eeo.raceEthnicity, { candidateId, field: "eeo.raceEthnicity" }) : null,
    } : null,
    applications: apps.map(({ id, ...a }) => ({
      ...a,
      answers: answers.filter((r) => r.applicationId === id).map((r) => ({ question: r.question, values: r.values, fileName: r.fileName, fileOnFile: Boolean(r.fileKey), createdAt: r.createdAt })),
      hire: hireRows.filter((h) => h.applicationId === id).map(({ applicationId, ...h }) => h)[0] ?? null,
      scorecards: cards.filter((c) => c.applicationId === id).map(({ applicationId, ...c }) => c),
      history: history.filter((h) => h.applicationId === id).map(({ applicationId, ...h }) => h),
      notes: appNotes.filter((n) => n.applicationId === id).map(({ applicationId, ...n }) => n),
      availability: availability.filter((window) => window.applicationId === id)
        .map(({ applicationId, ...window }) => window),
      schedulingMail: schedulingMail.filter((message) => message.applicationId === id)
        .map(({ applicationId, bodyEncrypted, ...message }) => ({ ...message,
          body: openSchedulingBody(bodyEncrypted) })),
      interviews: loop
        .filter((i) => i.applicationId === id)
        .map(({ id: interviewId, applicationId, ...i }) => ({
          ...i,
          interviewers: loopPeople.filter((p) => p.interviewId === interviewId).map((p) => p.name),
        })),
    })),
    mergedProfiles: mergedProfiles.map((a) => ({ mergedAt: a.mergedAt, snapshot: a.snapshot, resumeOnFile: Boolean(a.resumeKey) })),
    notes: candidateNotes,
    emails: sent.map(({ candidateId: _, sentBy: __, ...e }) => e),
    // Candidate integrity (#215, #217): observations, reviews, document and text fingerprints, submission events.
    integrity: await exportIntegrity(candidateId),
  };
}

export async function logAudit(
  action: AuditAction,
  actorId: string | null,
  data: Record<string, unknown> = {},
  via: { actorType?: "user" | "api_key" | "agent" | "system"; apiKeyId?: string | null } = {},
) {
  const safeData = redactAuditValue(data) as Record<string, unknown>;
  await db().insert(auditLog).values({
    action,
    actorId,
    data: safeData,
    actorType: via.actorType ?? (actorId ? "user" : "system"),
    apiKeyId: via.apiKeyId ?? null,
  });
}
