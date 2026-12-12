/**
 * Merging two candidate profiles that are the same person (#311). Always a person's decision: this
 * is called from the merge screen, the API, and the MCP tool, never from the integrity engine,
 * importers, or any automatic path (`candidate-merge.guard.test.ts` enforces that).
 *
 * What a merge does, in one transaction:
 * - the surviving profile gets the chosen contact details and the union of tags;
 * - every application, note, email, scheduling message, hire, and privacy request of the merged
 *   profile moves to the survivor;
 * - when both profiles applied to the same job, the application that stays receives the other's
 *   interviews, scorecards, notes, emails, and history before the duplicate row is removed;
 * - the merged profile's id becomes an alias that keeps resolving, with a snapshot of what it held;
 * - the audit log, the candidate timeline, and a `candidate.merged` webhook record it.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  activity, agencyCandidateOwnership, agencySubmissions, applicationAnswers, applicationNotes, applications, auditLog, candidateAliases, candidateAvailabilityLinks,
  candidateAvailabilityWindows, candidateEeoResponses, candidates, emails, hires, interviews, notes,
  notifications, privacyRequests, schedulingDeliveries, scorecards,
} from "@pennyats/db";
import type { SessionUser } from "./auth";
import { mergeTags } from "./candidate-review";
import {
  MERGE_FIELDS, differingFields, planApplications, resolveFields, validateMergeRequest,
  type ApplicationPlan, type Contact, type FieldChoices, type MergeApplication, type Side,
} from "./candidate-merge-rules";
import { db } from "./db";
import { asSystem } from "./db-context";
import { openSensitiveField, sealSensitiveField, type SensitiveField } from "./field-encryption";
import { logActivity, visibleJobIds } from "./hiring";
import { can } from "./permissions";
import { scheduleIntegrityCheck } from "./integrity";
import { isUuid } from "./validation";
import { queueWebhookEvent } from "./webhooks";

export type MergeRequest = { keepId: string; mergeId: string; fields?: FieldChoices; winners?: Record<string, Side> };
export type MergeVia = { actorType: "user" | "api_key" | "agent"; apiKeyId?: string; keyLabel?: string };

export type MergeSide = {
  id: string;
  contact: Contact;
  tags: string[];
  hasResume: boolean;
  resumeName: string | null;
  createdAt: Date;
  applications: { id: string; jobId: string; jobTitle: string; stageName: string | null; status: string }[];
  counts: { notes: number; emails: number; interviews: number; scorecards: number };
};

export type MergePreview = {
  keep: MergeSide;
  merge: MergeSide;
  differing: ReturnType<typeof differingFields>;
  result: Contact;
  plan: ApplicationPlan;
};

export type MergeFailure = { ok: false; status: 400 | 403 | 404 | 409; error: string };

const DENIED = "You can't merge these profiles. Merging needs permission to edit and see every candidate, and to see every job either profile applied to.";

class MergeAbort extends Error {}

/** Both profiles must exist and be fully visible to the person merging (every application's job too). */
async function loadAccess(user: SessionUser, keepId: string, mergeId: string): Promise<MergeFailure | null> {
  const invalid = validateMergeRequest(keepId, mergeId);
  if (invalid) return { ok: false, status: 400, error: invalid };
  if (!isUuid(keepId) || !isUuid(mergeId)) return { ok: false, status: 404, error: "Candidate not found." };
  if (!can(user, "candidates.edit") || !can(user, "candidates.view_all")) return { ok: false, status: 403, error: DENIED };
  const found = await db().select({ id: candidates.id }).from(candidates).where(inArray(candidates.id, [keepId, mergeId]));
  if (found.length !== 2) return { ok: false, status: 404, error: "Candidate not found." };
  const visible = await visibleJobIds(user);
  if (visible !== null) {
    const jobIds = await db().select({ jobId: applications.jobId }).from(applications)
      .where(inArray(applications.candidateId, [keepId, mergeId]));
    const allowed = new Set(visible);
    if (jobIds.some((j) => !allowed.has(j.jobId))) return { ok: false, status: 403, error: DENIED };
  }
  return null;
}

async function loadSide(id: string): Promise<MergeSide> {
  const [c] = await db().select().from(candidates).where(eq(candidates.id, id));
  const apps = await db().execute<{ id: string; job_id: string; job_title: string; stage_name: string | null; status: string }>(
    sql`select a.id, a.job_id, j.title as job_title, s.name as stage_name, a.status
      from applications a join jobs j on j.id = a.job_id left join stages s on s.id = a.stage_id
      where a.candidate_id = ${id} order by a.applied_at`);
  const appIds = apps.map((a) => a.id);
  const [noteRows, emailRows, interviewRows, scorecardRows] = await Promise.all([
    db().select({ id: notes.id }).from(notes).where(eq(notes.candidateId, id)),
    db().select({ id: emails.id }).from(emails).where(eq(emails.candidateId, id)),
    appIds.length ? db().select({ id: interviews.id }).from(interviews).where(inArray(interviews.applicationId, appIds)) : [],
    appIds.length ? db().select({ id: scorecards.id }).from(scorecards).where(inArray(scorecards.applicationId, appIds)) : [],
  ]);
  return {
    id, createdAt: c.createdAt, tags: c.tags, hasResume: Boolean(c.resumeKey), resumeName: c.resumeName,
    contact: { fullName: c.fullName, email: c.email, phone: c.phone, linkedinUrl: c.linkedinUrl, location: c.location, source: c.source },
    applications: [...apps].map((a) => ({ id: a.id, jobId: a.job_id, jobTitle: a.job_title, stageName: a.stage_name, status: a.status })),
    counts: { notes: noteRows.length, emails: emailRows.length, interviews: interviewRows.length, scorecards: scorecardRows.length },
  };
}

async function loadMergeApplications(sideApps: MergeSide["applications"]): Promise<MergeApplication[]> {
  if (sideApps.length === 0) return [];
  const ids = sideApps.map((a) => a.id);
  const rows = await db().select({ id: applications.id, jobId: applications.jobId, status: applications.status, stageChangedAt: applications.stageChangedAt })
    .from(applications).where(inArray(applications.id, ids));
  const hireRows = await db().select({ applicationId: hires.applicationId }).from(hires).where(inArray(hires.applicationId, ids));
  const hired = new Set(hireRows.map((h) => h.applicationId));
  return rows.map((r) => ({ ...r, hasHire: hired.has(r.id) }));
}

/** What a merge would do, for the review screen, the API dry run, and the MCP preview. Changes nothing. */
export async function previewMerge(user: SessionUser, req: MergeRequest): Promise<({ ok: true } & MergePreview) | MergeFailure> {
  const denied = await loadAccess(user, req.keepId, req.mergeId);
  if (denied) return denied;
  const [keep, merge] = await Promise.all([loadSide(req.keepId), loadSide(req.mergeId)]);
  const plan = planApplications(await loadMergeApplications(keep.applications), await loadMergeApplications(merge.applications), req.winners);
  return {
    ok: true, keep, merge, plan,
    differing: differingFields(keep.contact, merge.contact),
    result: resolveFields(keep.contact, merge.contact, req.fields),
  };
}

export type MergeResult = {
  ok: true;
  survivorId: string;
  mergedId: string;
  movedApplications: number;
  combinedApplications: number;
};

/** Merge `mergeId` into `keepId`. Everything or nothing: any failure rolls the whole merge back. */
export async function mergeCandidates(
  user: SessionUser,
  req: MergeRequest,
  via: MergeVia = { actorType: "user" },
): Promise<MergeResult | MergeFailure> {
  const denied = await loadAccess(user, req.keepId, req.mergeId);
  if (denied) return denied;

  try {
    const result = await asSystem(() => db().transaction(async (tx) => {
      const [keepRow] = await tx.select().from(candidates).where(eq(candidates.id, req.keepId));
      const [mergeRow] = await tx.select().from(candidates).where(eq(candidates.id, req.mergeId));
      if (!keepRow || !mergeRow) throw new MergeAbort("Candidate not found.");

      const keepApps = await tx.select().from(applications).where(eq(applications.candidateId, req.keepId));
      const mergeApps = await tx.select().from(applications).where(eq(applications.candidateId, req.mergeId));
      const hireRows = await tx.select({ applicationId: hires.applicationId }).from(hires)
        .where(inArray(hires.applicationId, [...keepApps, ...mergeApps].map((a) => a.id).concat("00000000-0000-0000-0000-000000000000")));
      const hired = new Set(hireRows.map((h) => h.applicationId));
      const toRule = (a: (typeof keepApps)[number]): MergeApplication => ({
        id: a.id, jobId: a.jobId, status: a.status, stageChangedAt: a.stageChangedAt, hasHire: hired.has(a.id),
      });
      const plan = planApplications(keepApps.map(toRule), mergeApps.map(toRule), req.winners);
      if (plan.blockers.length) throw new MergeAbort(plan.blockers[0]);

      // 1. Duplicate applications to the same job: history moves onto the one that stays.
      for (const c of plan.conflicts) {
        await combineApplications(tx, c.winnerId, c.loserId);
      }
      // 2. Applications to jobs the survivor never applied to just change owner. When the survivor's own
      //    application lost a conflict it was removed above, and the winner is one of the merged profile's;
      //    it moves over with the rest.
      const remaining = await tx.select({ id: applications.id }).from(applications).where(eq(applications.candidateId, req.mergeId));
      if (remaining.length) {
        await tx.update(applications).set({ candidateId: req.keepId }).where(eq(applications.candidateId, req.mergeId));
      }

      // 3. Candidate-level records.
      await tx.update(notes).set({ candidateId: req.keepId }).where(eq(notes.candidateId, req.mergeId));
      await tx.update(emails).set({ candidateId: req.keepId }).where(eq(emails.candidateId, req.mergeId));
      await tx.update(schedulingDeliveries).set({ candidateId: req.keepId }).where(eq(schedulingDeliveries.candidateId, req.mergeId));
      await tx.update(hires).set({ candidateId: req.keepId }).where(eq(hires.candidateId, req.mergeId));
      await tx.update(privacyRequests).set({ candidateId: req.keepId }).where(eq(privacyRequests.candidateId, req.mergeId));
      await tx.update(agencyCandidateOwnership).set({ candidateId: req.keepId }).where(eq(agencyCandidateOwnership.candidateId, req.mergeId));
      await tx.update(agencySubmissions).set({ candidateId: req.keepId }).where(eq(agencySubmissions.candidateId, req.mergeId));

      // Voluntary EEO answers are sealed to their candidate id, so move them by re-sealing, and only when the
      // survivor has none of its own.
      const [keepEeo] = await tx.select().from(candidateEeoResponses).where(eq(candidateEeoResponses.candidateId, req.keepId));
      const [mergeEeo] = await tx.select().from(candidateEeoResponses).where(eq(candidateEeoResponses.candidateId, req.mergeId));
      if (!keepEeo && mergeEeo) {
        const reseal = (value: string | null, field: SensitiveField) => value
          ? sealSensitiveField(openSensitiveField(value, { candidateId: req.mergeId, field }), { candidateId: req.keepId, field })
          : null;
        await tx.insert(candidateEeoResponses).values({
          candidateId: req.keepId, gender: reseal(mergeEeo.gender, "eeo.gender"),
          raceEthnicity: reseal(mergeEeo.raceEthnicity, "eeo.raceEthnicity"), submittedAt: mergeEeo.submittedAt,
        });
      }

      // 4. The surviving profile's fields. The unique email goes to the merged row's alias first.
      const values = resolveFields(
        { fullName: keepRow.fullName, email: keepRow.email, phone: keepRow.phone, linkedinUrl: keepRow.linkedinUrl, location: keepRow.location, source: keepRow.source },
        { fullName: mergeRow.fullName, email: mergeRow.email, phone: mergeRow.phone, linkedinUrl: mergeRow.linkedinUrl, location: mergeRow.location, source: mergeRow.source },
        req.fields,
      );
      await tx.update(candidates).set({ email: null }).where(eq(candidates.id, req.mergeId));
      const takeResume = !keepRow.resumeKey && Boolean(mergeRow.resumeKey);
      await tx.update(candidates).set({
        fullName: values.fullName ?? keepRow.fullName, email: values.email, phone: values.phone,
        linkedinUrl: values.linkedinUrl, location: values.location, source: values.source,
        tags: mergeTags(keepRow.tags, mergeRow.tags),
        consentedAt: keepRow.consentedAt ?? mergeRow.consentedAt,
        ...(takeResume ? {
          resumeKey: mergeRow.resumeKey, resumeName: mergeRow.resumeName, resumeScanStatus: mergeRow.resumeScanStatus,
          resumeScannedAt: mergeRow.resumeScannedAt, resumeParseStatus: mergeRow.resumeParseStatus,
          resumeParseError: mergeRow.resumeParseError, resumeParsedAt: mergeRow.resumeParsedAt, resumeText: mergeRow.resumeText,
        } : {}),
      }).where(eq(candidates.id, req.keepId));

      // 5. Alias and records. If both profiles had a resume, the merged one's file is kept on the alias.
      const movedApplications = plan.moves.length;
      await tx.insert(candidateAliases).values({
        id: req.mergeId, candidateId: req.keepId, mergedBy: user.id,
        snapshot: {
          fullName: mergeRow.fullName, email: mergeRow.email, phone: mergeRow.phone, linkedinUrl: mergeRow.linkedinUrl,
          location: mergeRow.location, source: mergeRow.source, tags: mergeRow.tags, createdAt: mergeRow.createdAt.toISOString(),
          movedApplications, combinedApplications: plan.conflicts.length, resumeScanStatus: mergeRow.resumeScanStatus,
        },
        ...(!takeResume && mergeRow.resumeKey ? { resumeKey: mergeRow.resumeKey, resumeName: mergeRow.resumeName } : {}),
      });
      // Older aliases of the merged profile now point at the survivor too.
      await tx.update(candidateAliases).set({ candidateId: req.keepId }).where(eq(candidateAliases.candidateId, req.mergeId));
      // Whatever is left (integrity observations, fingerprints, submission logs) goes with the old record.
      await tx.delete(candidates).where(eq(candidates.id, req.mergeId));

      const [anchor] = await tx.select({ id: applications.id }).from(applications)
        .where(eq(applications.candidateId, req.keepId)).orderBy(applications.appliedAt).limit(1);
      if (anchor) {
        await logActivity(tx, { applicationId: anchor.id, actorId: user.id, type: "candidate_merged",
          data: { movedApplications, combinedApplications: plan.conflicts.length } });
      }
      await tx.insert(auditLog).values({
        action: "candidate_merged", actorId: user.id, actorType: via.actorType, apiKeyId: via.apiKeyId ?? null,
        data: { survivorId: req.keepId, mergedId: req.mergeId, movedApplications, combinedApplications: plan.conflicts.length,
          ...(via.keyLabel ? { key: via.keyLabel } : {}) },
      });
      await queueWebhookEvent(tx, "candidate.merged", { candidate_id: req.keepId, merged_candidate_id: req.mergeId }, req.keepId);
      return { movedApplications, combinedApplications: plan.conflicts.length };
    }));
    // Observations that pointed at the merged-away record are stale now; recheck the survivor (best effort).
    await scheduleIntegrityCheck(req.keepId, "add").catch(() => {});
    return { ok: true, survivorId: req.keepId, mergedId: req.mergeId, ...result };
  } catch (err) {
    if (err instanceof MergeAbort) return { ok: false, status: 409, error: err.message };
    throw err;
  }
}

type Tx = Parameters<Parameters<ReturnType<typeof db>["transaction"]>[0]>[0];

/** Move everything attached to `loserId` onto `winnerId` (same job, same person), then drop the loser. */
async function combineApplications(tx: Tx, winnerId: string, loserId: string): Promise<void> {
  // A stage-level scorecard (no interview) is unique per interviewer and stage. If both applications have one
  // from the same person for the same stage, nothing can be moved without losing one, so stop.
  const winnerCards = await tx.select({ authorId: scorecards.authorId, stageName: scorecards.stageName }).from(scorecards)
    .where(and(eq(scorecards.applicationId, winnerId), isNull(scorecards.interviewId)));
  const loserCards = await tx.select({ authorId: scorecards.authorId, stageName: scorecards.stageName }).from(scorecards)
    .where(and(eq(scorecards.applicationId, loserId), isNull(scorecards.interviewId)));
  if (loserCards.some((l) => winnerCards.some((w) => w.authorId === l.authorId && w.stageName === l.stageName))) {
    throw new MergeAbort("The same interviewer scored both applications for the same stage. Edit or remove one of those scorecards, then merge.");
  }

  // Planned interviews are unique per template. Keep both: the extra one loses its template link but keeps its details.
  const winnerInterviews = await tx.select({ templateId: interviews.templateId }).from(interviews).where(eq(interviews.applicationId, winnerId));
  const taken = winnerInterviews.map((i) => i.templateId).filter((t): t is string => Boolean(t));
  if (taken.length) {
    await tx.update(interviews).set({ templateId: null }).where(and(eq(interviews.applicationId, loserId), inArray(interviews.templateId, taken)));
  }
  await tx.update(interviews).set({ applicationId: winnerId }).where(eq(interviews.applicationId, loserId));
  await tx.update(scorecards).set({ applicationId: winnerId }).where(eq(scorecards.applicationId, loserId));

  // Preserve both submitted answer sets, including their original wording and attachments.
  await tx.update(applicationAnswers).set({ applicationId: winnerId }).where(eq(applicationAnswers.applicationId, loserId));

  // One note per kind: when both have one, the loser's text is appended rather than dropped.
  const winnerNotes = await tx.select().from(applicationNotes).where(eq(applicationNotes.applicationId, winnerId));
  const loserNotes = await tx.select().from(applicationNotes).where(eq(applicationNotes.applicationId, loserId));
  for (const note of loserNotes) {
    const existing = winnerNotes.find((n) => n.kind === note.kind);
    if (existing) {
      await tx.update(applicationNotes).set({ body: `${existing.body}\n\n(From the merged profile's application)\n${note.body}`, updatedAt: new Date() })
        .where(eq(applicationNotes.id, existing.id));
      await tx.delete(applicationNotes).where(eq(applicationNotes.id, note.id));
    } else {
      await tx.update(applicationNotes).set({ applicationId: winnerId }).where(eq(applicationNotes.id, note.id));
    }
  }

  // The availability link is one per application; keep the winner's, move the candidate's proposed windows.
  const [winnerLink] = await tx.select({ id: candidateAvailabilityLinks.applicationId }).from(candidateAvailabilityLinks)
    .where(eq(candidateAvailabilityLinks.applicationId, winnerId));
  if (winnerLink) await tx.delete(candidateAvailabilityLinks).where(eq(candidateAvailabilityLinks.applicationId, loserId));
  else await tx.update(candidateAvailabilityLinks).set({ applicationId: winnerId }).where(eq(candidateAvailabilityLinks.applicationId, loserId));
  await tx.update(candidateAvailabilityWindows).set({ applicationId: winnerId }).where(eq(candidateAvailabilityWindows.applicationId, loserId));

  await tx.update(emails).set({ applicationId: winnerId }).where(eq(emails.applicationId, loserId));
  await tx.update(schedulingDeliveries).set({ applicationId: winnerId }).where(eq(schedulingDeliveries.applicationId, loserId));
  await tx.update(notifications).set({ applicationId: winnerId }).where(eq(notifications.applicationId, loserId));
  await tx.update(activity).set({ applicationId: winnerId }).where(eq(activity.applicationId, loserId));
  await tx.update(hires).set({ applicationId: winnerId }).where(eq(hires.applicationId, loserId));
  await tx.update(agencyCandidateOwnership).set({ originApplicationId: winnerId }).where(eq(agencyCandidateOwnership.originApplicationId, loserId));
  const [winnerSubmission] = await tx
    .select({ id: agencySubmissions.id })
    .from(agencySubmissions)
    .where(eq(agencySubmissions.applicationId, winnerId))
    .limit(1);
  if (!winnerSubmission) {
    await tx.update(agencySubmissions).set({ applicationId: winnerId }).where(eq(agencySubmissions.applicationId, loserId));
  }

  // The winner may belong to the merged profile; the caller moves it to the survivor afterwards.
  await tx.delete(applications).where(eq(applications.id, loserId));
}

/** Resolve an id that may belong to a merged-away profile to the surviving candidate's id. */
export async function resolveCandidateId(id: string): Promise<string> {
  if (!isUuid(id)) return id;
  const [row] = await db().select({ candidateId: candidateAliases.candidateId }).from(candidateAliases).where(eq(candidateAliases.id, id));
  return row?.candidateId ?? id;
}

export { MERGE_FIELDS };

export type MergeSuggestion = { id: string; fullName: string; email: string | null; why: string };

/**
 * Profiles that might be the same person, for the merge screen: same name, phone, or LinkedIn, or
 * whatever matches a typed search. A convenience list only: nothing is merged until a person confirms.
 */
export async function findMergeSuggestions(user: SessionUser, candidateId: string, q?: string): Promise<MergeSuggestion[]> {
  // Same bar as merging: edit and see every candidate, so the search can't reveal anyone the viewer may not see.
  if (!isUuid(candidateId) || !can(user, "candidates.edit") || !can(user, "candidates.view_all")) return [];
  if ((await visibleJobIds(user)) !== null) return [];
  const [me] = await db().select().from(candidates).where(eq(candidates.id, candidateId));
  if (!me) return [];
  const term = q?.trim().slice(0, 100);
  if (term) {
    const like = `%${term.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    const rows = await db().select({ id: candidates.id, fullName: candidates.fullName, email: candidates.email })
      .from(candidates).where(sql`${candidates.id} <> ${candidateId} and (${candidates.fullName} ilike ${like} or ${candidates.email} ilike ${like})`)
      .orderBy(candidates.fullName).limit(10);
    return rows.map((r) => ({ ...r, why: "Matches your search" }));
  }
  const rows = await db().select({ id: candidates.id, fullName: candidates.fullName, email: candidates.email, phone: candidates.phone, linkedinUrl: candidates.linkedinUrl })
    .from(candidates)
    .where(sql`${candidates.id} <> ${candidateId} and (lower(${candidates.fullName}) = lower(${me.fullName})
      or (${me.phone}::text is not null and ${candidates.phone} = ${me.phone})
      or (${me.linkedinUrl}::text is not null and lower(${candidates.linkedinUrl}) = lower(${me.linkedinUrl})))`)
    .limit(10);
  return rows.map((r) => ({
    id: r.id, fullName: r.fullName, email: r.email,
    why: [r.fullName.toLowerCase() === me.fullName.toLowerCase() ? "same name" : null, me.phone && r.phone === me.phone ? "same phone" : null,
      me.linkedinUrl && r.linkedinUrl?.toLowerCase() === me.linkedinUrl.toLowerCase() ? "same LinkedIn" : null].filter(Boolean).join(", "),
  }));
}
