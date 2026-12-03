/**
 * Core types for the integrity engine. This package is pure: no database, no Next.js,
 * no AI. The host application supplies data through `IntegrityLookup`.
 *
 * Findings are observations that need human review. Nothing here rejects a candidate,
 * and there is deliberately no score, probability, or ranking field anywhere.
 */

/** `info` is context. `needs_review` asks a person to look. There is no higher level. */
export type Severity = "info" | "needs_review";

/** A number an organization may tune for a rule. The engine always clamps it into [min, max]. */
export interface RuleParam {
  label: string;
  default: number;
  min: number;
  max: number;
}

export interface RuleMeta {
  id: string;
  version: number;
  title: string;
  defaultSeverity: Severity;
  /** Tunable thresholds, keyed by name. Absent for rules with nothing to tune. */
  params?: Record<string, RuleParam>;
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
  /** SHA-256 (hex) of each resume file this candidate has uploaded. Never the file. */
  documentHashes?: string[];
  /** Resume text as stored (plain-text uploads and pasted text). Compared locally, never sent anywhere. */
  resumeText?: string | null;
}

/** Another record found by its resume text, with that text so the engine can compare it. */
export interface RelatedText extends RelatedCandidate {
  resumeText: string;
}

/** Application submissions seen in a window. Counts only, so nothing identifying leaves the host. */
export interface SubmissionCounts {
  /** Submissions by this same candidate (one email address). */
  byCandidate: number;
  /** Submissions from the same network address hash as this candidate's, across everyone. */
  byNetwork: number;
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
  /** Other candidates who uploaded a file with this SHA-256. */
  findByDocumentHash(sha256: string, excludeCandidateId: string): Promise<RelatedCandidate[]>;
  /** Other candidates whose normalized name (see `normalizeName`) equals `nameKey`. */
  findByNameKey(nameKey: string, excludeCandidateId: string): Promise<RelatedCandidate[]>;
  /** Other candidates whose email alias key (see `emailAliasKey`) equals `aliasKey`. */
  findByEmailAliasKey(aliasKey: string, excludeCandidateId: string): Promise<RelatedCandidate[]>;
  /** Submission counts for this candidate over the last `windowHours`. */
  countSubmissions(candidateId: string, windowHours: number): Promise<SubmissionCounts>;
  /*
   * Resume text lookups (#217). Optional so a host without stored text fingerprints still works;
   * the text rules then observe nothing.
   */
  /** Other candidates whose normalized resume text has this hash (see `textHash`). */
  findByTextHash?(hash: string, excludeCandidateId: string): Promise<RelatedCandidate[]>;
  /** Other candidates sharing any of these MinHash bands, with their text. The host may cap how many. */
  findByTextBands?(bands: string[], excludeCandidateId: string): Promise<RelatedText[]>;
  /** Other candidates with any of these passage hashes, and which passages matched. */
  findByPassageHashes?(hashes: string[], excludeCandidateId: string): Promise<(RelatedCandidate & { passageHash: string })[]>;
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
  evaluate(subject: IntegritySubject, lookup: IntegrityLookup, config?: RuleConfig): Promise<Finding[]>;
}

export interface RuleConfig {
  enabled?: boolean;
  /** Never report above this severity. Lets an organization turn a rule down to `info`. */
  severityCeiling?: Severity;
  /** Thresholds for rules that declare `params`. Unknown names are ignored; values are clamped. */
  params?: Record<string, number>;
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
