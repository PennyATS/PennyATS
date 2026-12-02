import { shortHash } from "./normalize";
import type { Evidence, Finding, IntegritySubject, RuleConfig, RuleMeta, Severity } from "./types";

/** Stable per observation: same rule, same subject, same related records, same value. */
export function findingKey(meta: Pick<RuleMeta, "id" | "version">, subjectId: string, relatedIds: string[], valueHash: string) {
  const related = [...relatedIds].sort().join(",");
  return shortHash(`${meta.id}|${meta.version}|${subjectId}|${related}|${valueHash}`) + shortHash(`${valueHash}|${related}|${subjectId}`);
}

export function buildFinding(
  meta: RuleMeta,
  subject: IntegritySubject,
  field: string,
  valueHash: string,
  relatedIds: string[],
  explanation: string,
  severity: Severity = meta.defaultSeverity,
): Finding {
  const evidence: Evidence = { field, valueHash, relatedCandidateIds: [...relatedIds].sort() };
  return {
    key: findingKey(meta, subject.candidateId, relatedIds, valueHash),
    ruleId: meta.id,
    ruleVersion: meta.version,
    severity,
    subjectCandidateId: subject.candidateId,
    title: meta.title,
    explanation,
    evidence: [evidence],
  };
}

/** A configurable number for a rule: the organization's value if valid, else the default, always inside the allowed range. */
export function paramOf(meta: RuleMeta, config: RuleConfig | undefined, name: string): number {
  const spec = meta.params?.[name];
  if (!spec) throw new Error(`unknown parameter ${name} for ${meta.id}`);
  const raw = config?.params?.[name];
  const value = typeof raw === "number" && Number.isFinite(raw) ? Math.round(raw) : spec.default;
  return Math.min(spec.max, Math.max(spec.min, value));
}

/** "another candidate record" or "3 other candidate records". */
export function recordsPhrase(count: number): string {
  return count === 1 ? "another candidate record" : `${count} other candidate records`;
}
