import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { auditLog, integrityCheckRuns, integrityFindingEvidence, integrityFindings } from "@pennyats/db";
import type { EngineResult, IntegritySubject } from "@pennyats/integrity";
import { db } from "../db";

export type IntegrityTrigger = "apply" | "add" | "import" | "manual";

export type PersistedRun = {
  runId: string;
  status: "completed" | "partial" | "failed";
  errorCode: string | null;
  findings: number;
  newFindings: number;
  /** Other records named in this run's evidence, so their own checks can be refreshed. */
  relatedCandidateIds: string[];
};

/** "phone.shared@1,profile_url.shared@1": which rules, at which versions, produced a run. */
export function ruleSetLabel(ranRules: { id: string; version: number }[]): string {
  return ranRules.map((r) => `${r.id}@${r.version}`).join(",");
}

/**
 * Write one run and its findings in one transaction. Idempotent: a finding's key is stable, so a
 * second run with the same observations updates `last_seen_at` and adds nothing. A finding a
 * later run no longer observes is marked `not_observed` (only while still open, so a person's
 * review is never overwritten) rather than deleted. A rule that errored leaves its findings
 * alone: not knowing is not the same as not observing.
 *
 * Call inside `asSystem`. Nothing here touches applications, stages, status, or email.
 */
export async function persistRun(input: {
  subject: IntegritySubject;
  trigger: IntegrityTrigger;
  result: EngineResult;
  ranRules: { id: string; version: number }[];
  startedAt: Date;
  actorId: string | null;
}): Promise<PersistedRun> {
  const { subject, trigger, result } = input;
  const finishedAt = new Date();

  return db().transaction(async (tx) => {
    let newFindings = 0;
    const related = new Set<string>();

    for (const finding of result.findings) {
      const [row] = await tx
        .insert(integrityFindings)
        .values({
          key: finding.key,
          ruleId: finding.ruleId,
          ruleVersion: finding.ruleVersion,
          candidateId: subject.candidateId,
          applicationId: subject.applicationId ?? null,
          severity: finding.severity,
          title: finding.title,
          explanation: finding.explanation,
        })
        .onConflictDoUpdate({
          target: integrityFindings.key,
          set: {
            lastSeenAt: finishedAt,
            // Counts in an explanation (for example submission volume) stay current on the same finding.
            explanation: finding.explanation,
            // A configuration change can lower the ceiling; keep the stored severity in step.
            severity: finding.severity,
            // Seen again after a gap: back to open. Any human decision is kept as it is.
            status: sql`case when ${integrityFindings.status} = 'not_observed' then 'open' else ${integrityFindings.status} end`,
          },
        })
        .returning({ id: integrityFindings.id, inserted: sql<boolean>`(xmax = 0)` });
      if (row.inserted) newFindings++;

      for (const evidence of finding.evidence) {
        for (const relatedId of evidence.relatedCandidateIds) {
          related.add(relatedId);
          await tx
            .insert(integrityFindingEvidence)
            .values({
              findingId: row.id,
              kind: evidence.field,
              valueHash: evidence.valueHash,
              relatedCandidateId: relatedId,
            })
            .onConflictDoNothing();
        }
      }
    }

    // Also refresh anyone whose finding points at this record, or that this record's earlier
    // findings pointed at, so a match that has gone away is cleared on both sides, not just here.
    const [pointedAtBy, pointedTo] = await Promise.all([
      tx
        .selectDistinct({ id: integrityFindings.candidateId })
        .from(integrityFindingEvidence)
        .innerJoin(integrityFindings, eq(integrityFindings.id, integrityFindingEvidence.findingId))
        .where(eq(integrityFindingEvidence.relatedCandidateId, subject.candidateId)),
      tx
        .selectDistinct({ id: integrityFindingEvidence.relatedCandidateId })
        .from(integrityFindingEvidence)
        .innerJoin(integrityFindings, eq(integrityFindings.id, integrityFindingEvidence.findingId))
        .where(eq(integrityFindings.candidateId, subject.candidateId)),
    ]);
    for (const row of [...pointedAtBy, ...pointedTo]) if (row.id) related.add(row.id);
    related.delete(subject.candidateId);

    const erroredRules = new Set(result.errors.map((e) => e.ruleId));
    const completeRules = result.ranRuleIds.filter((id) => !erroredRules.has(id));
    if (completeRules.length) {
      const observedKeys = result.findings.map((f) => f.key);
      await tx
        .update(integrityFindings)
        .set({ status: "not_observed" })
        .where(
          and(
            eq(integrityFindings.candidateId, subject.candidateId),
            eq(integrityFindings.status, "open"),
            inArray(integrityFindings.ruleId, completeRules),
            observedKeys.length ? notInArray(integrityFindings.key, observedKeys) : undefined,
          ),
        );
    }

    const allFailed = result.ranRuleIds.length > 0 && erroredRules.size === result.ranRuleIds.length;
    const status = result.errors.length === 0 ? "completed" : allFailed ? "failed" : "partial";
    const errorCode = result.errors.length ? "rule_failed" : null;

    const [run] = await tx
      .insert(integrityCheckRuns)
      .values({
        candidateId: subject.candidateId,
        applicationId: subject.applicationId ?? null,
        trigger,
        ruleSet: ruleSetLabel(input.ranRules),
        status,
        errorCode,
        findingsObserved: result.findings.length,
        startedAt: input.startedAt,
        finishedAt,
      })
      .returning({ id: integrityCheckRuns.id });

    // Every manual check and every run that failed or opened something new is audited. A routine
    // run that finds nothing new is not, so the log stays readable. Ids only: no names, contact
    // details, matched values, or notes.
    if (trigger === "manual" || status !== "completed" || newFindings > 0) {
      await tx.insert(auditLog).values({
        action: "integrity_check_run",
        actorId: input.actorId,
        actorType: input.actorId ? "user" : "system",
        data: {
          candidateId: subject.candidateId,
          trigger,
          status,
          findings: result.findings.length,
          newFindings,
          ...(errorCode ? { errorCode } : {}),
        },
      });
    }

    return {
      runId: run.id,
      status,
      errorCode,
      findings: result.findings.length,
      newFindings,
      relatedCandidateIds: [...related],
    };
  });
}

/** Record that a check could not run. Best effort: a failure here must not surface either. */
export async function recordFailedRun(input: {
  candidateId: string;
  applicationId?: string | null;
  trigger: IntegrityTrigger;
  ruleSet: string;
  startedAt: Date;
  actorId: string | null;
}): Promise<void> {
  try {
    await db().transaction(async (tx) => {
      await tx.insert(integrityCheckRuns).values({
        candidateId: input.candidateId,
        applicationId: input.applicationId ?? null,
        trigger: input.trigger,
        ruleSet: input.ruleSet,
        status: "failed",
        errorCode: "run_failed",
        findingsObserved: 0,
        startedAt: input.startedAt,
        finishedAt: new Date(),
      });
      await tx.insert(auditLog).values({
        action: "integrity_check_run",
        actorId: input.actorId,
        actorType: input.actorId ? "user" : "system",
        data: { candidateId: input.candidateId, trigger: input.trigger, status: "failed", errorCode: "run_failed" },
      });
    });
  } catch {
    // Nothing more can be done; the caller never sees an error from integrity checks.
  }
}
