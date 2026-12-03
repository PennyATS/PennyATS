import { DEFAULT_RULES, runRules } from "@pennyats/integrity";
import { asSystem } from "../db-context";
import { getIntegrityConfig } from "./config";
import { createLookup } from "./lookup";
import { persistRun, recordFailedRun, ruleSetLabel, type IntegrityTrigger, type PersistedRun } from "./persist";
import { loadSubject } from "./subject";
import { refreshTextFingerprints } from "./text-fingerprints";

export type IntegrityRunResult = Omit<PersistedRun, "relatedCandidateIds">;

export type RunOptions = {
  applicationId?: string | null;
  /** The signed-in person who started it, for the audit log. Null for the public apply form and unattended imports. */
  actorId?: string | null;
  /**
   * Re-check the other records this run's evidence names, one level deep, so a finding shows up on
   * both sides of a match. Off for those follow-up runs, so it can never chain.
   */
  refreshRelated?: boolean;
};

const ALL_RULES = DEFAULT_RULES.map((r) => ({ id: r.meta.id, version: r.meta.version }));

/**
 * Run the integrity rules for one candidate and save the outcome. This never throws, never blocks
 * an application, and never counts a failure as clean: if the check cannot run it is recorded as a
 * failed run with a short code. It reads and writes only integrity tables (plus the audit log); it
 * does not change an application's status, stage, or rejection, and sends no email.
 *
 * Returns null when the candidate no longer exists or the run could not be recorded.
 */
export async function runIntegrityCheck(
  candidateId: string,
  trigger: IntegrityTrigger,
  opts: RunOptions = {},
): Promise<IntegrityRunResult | null> {
  const startedAt = new Date();
  const actorId = opts.actorId ?? null;
  try {
    // Checks compare against every record and write on the workspace's behalf. Whoever triggered
    // them has already passed their own permission check (or is the public apply form).
    const persisted = await asSystem(async () => {
      const subject = await loadSubject(candidateId, opts.applicationId);
      if (!subject) return null;
      // Keep this record findable by its resume text before comparing it (#217).
      await refreshTextFingerprints(subject.candidateId, subject.resumeText);
      const config = await getIntegrityConfig();
      const result = await runRules(subject, createLookup(), config);
      const ran = ALL_RULES.filter((r) => result.ranRuleIds.includes(r.id));
      return persistRun({ subject, trigger, result, ranRules: ran, startedAt, actorId });
    });
    if (!persisted) return null;

    if (opts.refreshRelated !== false) {
      for (const relatedId of persisted.relatedCandidateIds) {
        await runIntegrityCheck(relatedId, trigger, { actorId, refreshRelated: false });
      }
    }
    const { relatedCandidateIds: _related, ...summary } = persisted;
    return summary;
  } catch {
    await asSystem(() =>
      recordFailedRun({ candidateId, applicationId: opts.applicationId, trigger, ruleSet: ruleSetLabel(ALL_RULES), startedAt, actorId }),
    ).catch(() => {});
    return null;
  }
}

/**
 * The hook the apply form, add-candidate, and import call after their own transaction has
 * committed. Same guarantees as `runIntegrityCheck`; named for what the callers mean by it.
 */
export async function scheduleIntegrityCheck(
  candidateId: string,
  trigger: Exclude<IntegrityTrigger, "manual">,
  opts: RunOptions = {},
): Promise<void> {
  await runIntegrityCheck(candidateId, trigger, opts);
}

/** Many candidates in a row (import). Sequential on purpose: each check is a handful of indexed reads. */
export async function scheduleIntegrityChecks(
  candidateIds: readonly string[],
  trigger: Exclude<IntegrityTrigger, "manual">,
  opts: RunOptions = {},
): Promise<void> {
  for (const id of new Set(candidateIds)) await runIntegrityCheck(id, trigger, opts);
}
