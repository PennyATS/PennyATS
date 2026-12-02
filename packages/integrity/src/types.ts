/**
 * Core types for the integrity engine. This package is pure: no database, no Next.js,
 * no AI. The host application supplies data through `IntegrityLookup`.
 *
 * Findings are observations that need human review. Nothing here rejects a candidate,
 * and there is deliberately no score, probability, or ranking field anywhere.
 */

/** `info` is context. `needs_review` asks a person to look. There is no higher level. */
export type Severity = "info" | "needs_review";

export interface RuleMeta {
  id: string;
  version: number;
  title: string;
  defaultSeverity: Severity;
  /** Plain language: what a finding from this rule does show. Published in docs. */
  canEstablish: string;
  /** Plain language: what a finding from this rule does not show. Published in docs. */
  cannotEstablish: string;
}

/** A normalized snapshot of one candidate (and optionally one application). */
export interface IntegritySubject {
  candidateId: string;
  applicationId?: string | null;
  fullName: string;
  email: string | null;
  phone: string | null;
  /** Professional profile URL as entered, for example a LinkedIn address. */
  profileUrl: string | null;
}

/** What the engine knows about another record in the same workspace. */
export interface RelatedCandidate {
  candidateId: string;
  fullName: string;
}

/**
 * Ports the host implements. Every method returns only records in the same workspace
 * that the host is willing to expose to the check. Visibility for display is decided
 * again by the host when findings are shown.
 */
export interface IntegrityLookup {
  /** Other candidates whose normalized phone key equals `phoneKey`. */
  findByPhoneKey(phoneKey: string, excludeCandidateId: string): Promise<RelatedCandidate[]>;
  /** Other candidates whose canonical profile URL key equals `urlKey`. */
  findByProfileUrlKey(urlKey: string, excludeCandidateId: string): Promise<RelatedCandidate[]>;
}

export interface Evidence {
  /** Which field matched, for example "phone" or "profile_url". */
  field: string;
  /** Short hash of the normalized value. The raw value is not duplicated into evidence. */
  valueHash: string;
  relatedCandidateIds: string[];
}

export interface Finding {
  /** Stable key: the same observation always has the same key, so reruns are idempotent. */
  key: string;
  ruleId: string;
  ruleVersion: number;
  severity: Severity;
  subjectCandidateId: string;
  title: string;
  /** Plain-language explanation that never accuses the candidate. */
  explanation: string;
  evidence: Evidence[];
}

export interface Rule {
  meta: RuleMeta;
  evaluate(subject: IntegritySubject, lookup: IntegrityLookup): Promise<Finding[]>;
}

export interface RuleConfig {
  enabled?: boolean;
  /** Never report above this severity. Lets an organization turn a rule down to `info`. */
  severityCeiling?: Severity;
}

/** Organization-level configuration, keyed by rule id. Unknown ids are ignored. */
export type EngineConfig = Record<string, RuleConfig>;

export interface RuleError {
  ruleId: string;
  /** Short code only. Raw error text is never kept, so it cannot leak candidate data. */
  code: "rule_failed";
}

export interface EngineResult {
  findings: Finding[];
  /** A rule that fails is reported here. It is never treated as "no findings". */
  errors: RuleError[];
  ranRuleIds: string[];
}
