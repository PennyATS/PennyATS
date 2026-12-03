/**
 * Candidate integrity adapter (#214, #215). Connects the pure `@pennyats/integrity` rules to
 * PennyATS: builds the subject, answers lookups, saves runs and findings, and applies permission
 * and visibility checks. See docs/integrity/architecture.md.
 *
 * Not a "use server" file on purpose: exports from one would be callable as public endpoints.
 * Nothing in this folder may change an application's status, stage, or rejection, or send email.
 */
export { getIntegrityConfig, readIntegrityConfig, saveIntegrityConfig, INTEGRITY_SETTINGS_KEY } from "./config";
export { runIntegrityCheck, scheduleIntegrityCheck, scheduleIntegrityChecks } from "./run";
export type { IntegrityRunResult, RunOptions } from "./run";
export { scheduleIntegrityChecksForImport } from "./import-hook";
export type { IntegrityTrigger } from "./persist";
export { loadCandidateIntegrity, recheckIntegrity, reviewFinding } from "./access";
export type { CandidateIntegrity, FindingView, RelatedRecord, ReviewAction, RunView } from "./access";
export { exportIntegrity } from "./export";
export { recordResumeFingerprint } from "./fingerprint";
export { hashClientIp, recordSubmissionEvent } from "./events";
export { purgeExpiredSubmissionEvents, SUBMISSION_EVENT_RETENTION_DAYS } from "./retention";
export { listFindingsForReview, openFindingCount, REVIEW_PAGE_SIZE } from "./review-list";
export type { ReviewRow } from "./review-list";
export { refreshTextFingerprints } from "./text-fingerprints";
