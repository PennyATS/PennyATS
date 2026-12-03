import { and, asc, desc, eq, inArray } from "drizzle-orm";
import {
  auditLog,
  candidateEmailVerifications,
  candidates,
  integrityCheckRuns,
  integrityFindingEvidence,
  integrityFindings,
  integrityReviews,
  users,
} from "@pennyats/db";
import type { Severity } from "@pennyats/integrity";
import { db } from "../db";
import { can } from "../permissions";
import type { SessionUser } from "../auth";
import { emailVerificationStatus, type EmailVerificationStatus } from "../email-verification-rules";
import { canSeeCandidate } from "../hiring";
import { runIntegrityCheck, type IntegrityRunResult } from "./run";

/*
 * Reading, reviewing, and re-running integrity observations for a signed-in person. Everything
 * here checks a named permission and the person's visibility of the candidate itself, on top of
 * the row-level policies. Findings are observations for a person to weigh; nothing here, or in
 * any integrity module, changes an application, stage, rejection, or sends a message.
 */

type Viewer = Pick<SessionUser, "id" | "role" | "permissions" | "jobPermissions">;

export type IntegrityDenied = { ok: false; reason: "forbidden" | "not_found" };

export type FindingStatus = "open" | "reviewed" | "dismissed" | "resolved" | "not_observed";
export type ReviewAction = "reviewed" | "dismissed" | "resolved" | "reopened";

export type RelatedRecord =
  | { visible: true; candidateId: string; name: string }
  /** The viewer cannot see that record, so it is counted but not identified. */
  | { visible: false };

export type FindingView = {
  id: string;
  ruleId: string;
  ruleVersion: number;
  severity: Severity;
  status: FindingStatus;
  title: string;
  explanation: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
  related: RelatedRecord[];
  reviews: { action: ReviewAction; note: string | null; reviewer: string | null; createdAt: Date }[];
};

export type RunView = {
  trigger: string;
  status: "completed" | "partial" | "failed";
  errorCode: string | null;
  findingsObserved: number;
  startedAt: Date;
};

export type CandidateIntegrity = {
  ok: true;
  findings: FindingView[];
  /** Newest first. A run that did not complete is never shown as clean. */
  runs: RunView[];
  /** True when the latest run did not complete: the check could not fully run. */
  lastRunIncomplete: boolean;
  /** True when no check has run for this candidate yet. */
  neverChecked: boolean;
  /** Whether the candidate confirmed their current address. A neutral status, never a finding. */
  emailVerification: EmailVerificationStatus;
};

const STATUS_FOR_ACTION: Record<ReviewAction, FindingStatus> = {
  reviewed: "reviewed",
  dismissed: "dismissed",
  resolved: "resolved",
  reopened: "open",
};

export async function loadCandidateIntegrity(
  viewer: Viewer,
  candidateId: string,
): Promise<CandidateIntegrity | IntegrityDenied> {
  if (!can(viewer, "integrity.view")) return { ok: false, reason: "forbidden" };
  if (!(await canSeeCandidate(viewer as SessionUser, candidateId))) return { ok: false, reason: "not_found" };

  const [findings, runs, verifications, [candidate]] = await Promise.all([
    db()
      .select()
      .from(integrityFindings)
      .where(eq(integrityFindings.candidateId, candidateId))
      .orderBy(desc(integrityFindings.lastSeenAt)),
    db()
      .select()
      .from(integrityCheckRuns)
      .where(eq(integrityCheckRuns.candidateId, candidateId))
      .orderBy(desc(integrityCheckRuns.startedAt))
      .limit(10),
    db()
      .select({
        email: candidateEmailVerifications.email,
        createdAt: candidateEmailVerifications.createdAt,
        expiresAt: candidateEmailVerifications.expiresAt,
        verifiedAt: candidateEmailVerifications.verifiedAt,
      })
      .from(candidateEmailVerifications)
      .where(eq(candidateEmailVerifications.candidateId, candidateId))
      .orderBy(desc(candidateEmailVerifications.createdAt))
      .limit(20),
    db().select({ email: candidates.email }).from(candidates).where(eq(candidates.id, candidateId)),
  ]);

  const ids = findings.map((f) => f.id);
  const [evidence, reviews] = ids.length
    ? await Promise.all([
        db().select().from(integrityFindingEvidence).where(inArray(integrityFindingEvidence.findingId, ids)),
        db()
          .select({
            findingId: integrityReviews.findingId,
            action: integrityReviews.action,
            note: integrityReviews.note,
            reviewer: users.name,
            createdAt: integrityReviews.createdAt,
          })
          .from(integrityReviews)
          .leftJoin(users, eq(users.id, integrityReviews.reviewerId))
          .where(inArray(integrityReviews.findingId, ids))
          .orderBy(asc(integrityReviews.createdAt)),
      ])
    : [[], []];

  // A related record's identity is shown only to someone who may see that candidate.
  const relatedIds = [...new Set(evidence.map((e) => e.relatedCandidateId).filter((v): v is string => Boolean(v)))];
  const visible = new Map<string, string>();
  for (const id of relatedIds) {
    if (await canSeeCandidate(viewer as SessionUser, id)) {
      const [row] = await db().select({ name: candidates.fullName }).from(candidates).where(eq(candidates.id, id));
      if (row) visible.set(id, row.name);
    }
  }

  const views: FindingView[] = findings.map((f) => ({
    id: f.id,
    ruleId: f.ruleId,
    ruleVersion: f.ruleVersion,
    severity: f.severity as Severity,
    status: f.status as FindingStatus,
    title: f.title,
    explanation: f.explanation,
    firstSeenAt: f.firstSeenAt,
    lastSeenAt: f.lastSeenAt,
    related: evidence
      .filter((e) => e.findingId === f.id && e.relatedCandidateId)
      .map((e): RelatedRecord => {
        const name = visible.get(e.relatedCandidateId!);
        return name !== undefined ? { visible: true, candidateId: e.relatedCandidateId!, name } : { visible: false };
      }),
    reviews: reviews
      .filter((r) => r.findingId === f.id)
      .map((r) => ({ action: r.action as ReviewAction, note: r.note, reviewer: r.reviewer, createdAt: r.createdAt })),
  }));

  const runViews: RunView[] = runs.map((r) => ({
    trigger: r.trigger,
    status: r.status as RunView["status"],
    errorCode: r.errorCode,
    findingsObserved: r.findingsObserved,
    startedAt: r.startedAt,
  }));
  return {
    ok: true,
    findings: views,
    runs: runViews,
    lastRunIncomplete: runViews.length > 0 && runViews[0].status !== "completed",
    neverChecked: runViews.length === 0,
    emailVerification: emailVerificationStatus(verifications, candidate?.email ?? null),
  };
}

/** Run the check again for one candidate. Needs `integrity.review` and sight of the candidate. */
export async function recheckIntegrity(
  viewer: Viewer,
  candidateId: string,
): Promise<{ ok: true; result: IntegrityRunResult | null } | IntegrityDenied> {
  if (!can(viewer, "integrity.review")) return { ok: false, reason: "forbidden" };
  if (!(await canSeeCandidate(viewer as SessionUser, candidateId))) return { ok: false, reason: "not_found" };
  const result = await runIntegrityCheck(candidateId, "manual", { actorId: viewer.id });
  return { ok: true, result };
}

/**
 * Record a person's decision about a finding and move its status to match. The note stays in
 * `integrity_reviews` (and in the candidate's data export); the audit entry holds ids and the
 * action only.
 */
export async function reviewFinding(
  viewer: Viewer,
  findingId: string,
  input: { action: ReviewAction; note?: string | null; rememberPair?: boolean },
): Promise<{ ok: true } | IntegrityDenied | { ok: false; reason: "note_required" }> {
  if (!can(viewer, "integrity.review")) return { ok: false, reason: "forbidden" };
  if (!STATUS_FOR_ACTION[input.action]) return { ok: false, reason: "not_found" };
  // Dismissing says "this is not an issue", so the reason is kept for whoever looks next (#217).
  if (input.action === "dismissed" && !input.note?.trim()) return { ok: false, reason: "note_required" };
  const [finding] = await db().select().from(integrityFindings).where(eq(integrityFindings.id, findingId));
  if (!finding || !(await canSeeCandidate(viewer as SessionUser, finding.candidateId))) {
    return { ok: false, reason: "not_found" };
  }
  const note = input.note?.trim().slice(0, 2000) || null;
  await db().transaction(async (tx) => {
    await tx.insert(integrityReviews).values({
      findingId,
      reviewerId: viewer.id,
      action: input.action,
      note,
      rememberPair: input.action === "dismissed" && input.rememberPair === true,
    });
    await tx
      .update(integrityFindings)
      .set({ status: STATUS_FOR_ACTION[input.action] })
      .where(and(eq(integrityFindings.id, findingId)));
    await tx.insert(auditLog).values({
      action: "integrity_finding_reviewed",
      actorId: viewer.id,
      actorType: "user",
      data: { findingId, ruleId: finding.ruleId, action: input.action },
    });
  });
  return { ok: true };
}
