import { MAX_RETENTION_MONTHS } from "./privacy-rules";
import { isUuid } from "./validation";

export const AUDIT_ACTION_LABELS = {
  workflow_rule_changed: "Saved a workflow rule",
  workflow_rule_deleted: "Deleted a workflow rule",
  candidate_deleted: "Deleted a candidate",
  candidate_exported: "Exported a candidate's data",
  retention_purge: "Retention purge",
  privacy_settings_changed: "Changed privacy settings",
  api_key_created: "Created an API key",
  api_key_revoked: "Revoked an API key",
  webhook_created: "Added a webhook",
  webhook_changed: "Turned a webhook on or off",
  webhook_deleted: "Deleted a webhook",
  webhook_tested: "Sent a test webhook event",
  api_write: "Change through the API",
  workspace_exported: "Exported all hiring data",
  workspace_imported: "Imported hiring data",
  team_role_changed: "Changed a hiring team role",
  workspace_setup: "Created initial admin account",
  auth_sign_in: "Signed in",
  auth_sign_in_failed: "Failed sign-in attempt",
  user_invited: "Sent a user invite",
  user_invite_revoked: "Revoked a user invite",
  user_invite_accepted: "Accepted a user invite",
  password_reset_issued: "Issued a password reset link",
  password_reset_completed: "Completed a password reset",
  user_role_changed: "Changed a user's role",
  user_deactivated: "Deactivated a user",
  user_reactivated: "Reactivated a user",
  role_permissions_changed: "Updated role permissions",
  role_created: "Created a role",
  role_deleted: "Deleted a role",
  settings_changed: "Changed workspace settings",
  job_confidentiality_changed: "Changed job confidentiality",
  audit_retention_purge: "Audit log retention purge",
  session_revoked: "Signed out a session",
  user_sessions_revoked: "Signed out user sessions",
  mfa_enrolled: "Enabled two-factor sign-in",
  mfa_disabled: "Turned off two-factor sign-in",
  mfa_recovery_code_used: "Used a two-factor recovery code",
  mfa_recovery_codes_regenerated: "Regenerated two-factor recovery codes",
  resume_scan_quarantined: "Quarantined a resume after malware scan",
  resume_scan_failed: "Resume malware scan failed",
  resume_download_denied: "Denied a resume download",
  integrity_check_run: "Ran an integrity check",
  integrity_finding_reviewed: "Reviewed an integrity observation",
  integrity_config_changed: "Changed integrity rule settings",
  integrity_events_purged: "Purged expired integrity submission events",
  hire_created: "Created a hire record",
  hire_updated: "Updated a hire's details",
  hire_status_changed: "Changed a hire's status",
  hire_cancelled: "Cancelled a hire",
  hires_backfilled: "Created hire records for earlier hires",
  agency_created: "Created a recruiting agency",
  agency_updated: "Updated a recruiting agency",
  agency_status_changed: "Activated or disabled a recruiting agency",
  agency_fee_terms_changed: "Updated agency fee terms",
  agency_job_assigned: "Assigned a job to an agency",
  agency_job_revoked: "Revoked a job from an agency",
  agency_recruiter_invited: "Invited an agency recruiter",
  agency_recruiter_invite_revoked: "Revoked an agency recruiter invite",
  agency_recruiter_invite_accepted: "Agency recruiter accepted an invite",
  agency_recruiter_status_changed: "Activated or deactivated an agency recruiter",
  agency_api_key_created: "Created an agency API key",
  agency_api_key_revoked: "Revoked an agency API key",
  agency_settings_changed: "Changed agency portal settings",
  agency_auth_sign_in: "Agency recruiter signed in",
  agency_auth_sign_in_failed: "Failed agency recruiter sign-in",
  agency_auth_sign_out: "Agency recruiter signed out",
  agency_jobs_listed: "Agency listed assigned jobs",
  agency_access_denied: "Denied an agency access attempt",
  agency_candidate_submitted: "Agency submitted a candidate",
  agency_submission_conflict: "Agency candidate submission conflicted",
  agency_submission_validation_failed: "Agency candidate submission failed validation",
} as const;

export type AuditAction = keyof typeof AUDIT_ACTION_LABELS;

export const AUDIT_ACTIONS = Object.keys(AUDIT_ACTION_LABELS) as AuditAction[];

const SECRET_KEY_PATTERN =
  /secret|password|passphrase|token|api[_-]?key|private[_-]?key|credential|encrypted|authorization/i;
const SECRET_VALUE_PATTERN = /^(pat[sa]_[A-Za-z0-9_-]+|sk-[A-Za-z0-9_-]{12,}|pae1\..+|pam1\..+|scrypt\$.+)$/;
const ACTION_KEY_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export const REDACTED = "[REDACTED]";

/**
 * Recursively strips credentials, tokens, hashes, and encrypted blobs from audit payloads
 * while preserving non-secret configuration keys and structure.
 */
export function redactAuditValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") {
    if (SECRET_VALUE_PATTERN.test(value.trim())) return REDACTED;
    return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  }
  if (depth >= 6) return "[Object]";
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactAuditValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
      if (raw === undefined) continue;
      if (SECRET_KEY_PATTERN.test(key)) {
        out[key] = raw === null || raw === "" ? raw : REDACTED;
      } else {
        out[key] = redactAuditValue(raw, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export function buildSettingsAuditData(
  key: string,
  before: unknown,
  after: unknown,
): { key: string; before: unknown; after: unknown } {
  return {
    key,
    before: redactAuditValue(before ?? null),
    after: redactAuditValue(after ?? null),
  };
}

export function settingsChangedEqual(before: unknown, after: unknown): boolean {
  return JSON.stringify(redactAuditValue(before ?? null)) === JSON.stringify(redactAuditValue(after ?? null));
}

export type AuditRetentionSettings = {
  retentionMonths: number | null;
};

export const DEFAULT_AUDIT_SETTINGS: AuditRetentionSettings = {
  retentionMonths: null,
};

export function readAuditSettings(value: unknown): AuditRetentionSettings {
  if (!value || typeof value !== "object") return { ...DEFAULT_AUDIT_SETTINGS };
  const months = (value as Record<string, unknown>).retentionMonths;
  return {
    retentionMonths:
      typeof months === "number" && Number.isInteger(months) && months >= 1 && months <= MAX_RETENTION_MONTHS
        ? months
        : null,
  };
}

export function parseAuditRetentionForm(
  form: FormData,
): { ok: true; value: AuditRetentionSettings } | { ok: false; error: string } {
  const raw = String(form.get("retentionMonths") ?? "").trim();
  if (!raw) return { ok: true, value: { retentionMonths: null } };
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_RETENTION_MONTHS) {
    return {
      ok: false,
      error: `Audit retention must be a whole number of months from 1 to ${MAX_RETENTION_MONTHS}, or blank.`,
    };
  }
  return { ok: true, value: { retentionMonths: n } };
}

export type AuditFilters = {
  actor: string;
  action: string;
  from: string;
  to: string;
  fromDate: Date | null;
  toDateExclusive: Date | null;
};

function parseUtcDay(raw: string): Date | null {
  const match = ISO_DATE_PATTERN.exec(raw);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

export function parseAuditFilters(params: {
  actor?: string | null;
  action?: string | null;
  from?: string | null;
  to?: string | null;
}): AuditFilters {
  const rawActor = (params.actor ?? "").trim();
  const actor = rawActor === "system" || isUuid(rawActor) ? rawActor : "all";

  const rawAction = (params.action ?? "").trim();
  const action = rawAction && ACTION_KEY_PATTERN.test(rawAction) && rawAction !== "all" ? rawAction : "all";

  const rawFrom = (params.from ?? "").trim();
  const fromDate = parseUtcDay(rawFrom);

  const rawTo = (params.to ?? "").trim();
  const toStart = parseUtcDay(rawTo);
  const toDateExclusive = toStart ? new Date(toStart.getTime() + 24 * 60 * 60 * 1000) : null;

  return {
    actor,
    action,
    from: fromDate ? rawFrom : "",
    to: toStart ? rawTo : "",
    fromDate,
    toDateExclusive,
  };
}

export function auditFilterQueryString(filters: Pick<AuditFilters, "actor" | "action" | "from" | "to">): string {
  const search = new URLSearchParams();
  if (filters.actor && filters.actor !== "all") search.set("actor", filters.actor);
  if (filters.action && filters.action !== "all") search.set("action", filters.action);
  if (filters.from) search.set("from", filters.from);
  if (filters.to) search.set("to", filters.to);
  return search.toString();
}

export type AuditEntryRow = {
  id: string;
  action: string;
  data: Record<string, unknown>;
  createdAt: Date;
  actor: string | null;
  actorId: string | null;
  actorType: string;
  keyName: string | null;
};

export function auditActionLabel(action: string): string {
  return (AUDIT_ACTION_LABELS as Record<string, string>)[action] ?? action;
}

export function formatAuditActor(entry: {
  action: string;
  actor: string | null;
  actorType: string;
  keyName: string | null;
  data: Record<string, unknown>;
}): string {
  const key = entry.keyName ?? (typeof entry.data.key === "string" ? entry.data.key : "an API key");
  if (entry.actorType === "agent") {
    return `Agent ${typeof entry.data.agent === "string" ? `"${entry.data.agent}" ` : ""}via ${key}, as ${entry.actor ?? "a removed user"}`;
  }
  if (entry.actorType === "system") {
    if (entry.action === "auth_sign_in_failed") return "Unauthenticated request";
    return entry.action.endsWith("retention_purge") ? "Scheduled job" : "System";
  }
  if (entry.actorType === "api_key") {
    return `${key}, as ${entry.actor ?? "a removed user"}`;
  }
  if (entry.actorType === "agency_recruiter") {
    return "External agency recruiter";
  }
  if (entry.actorType === "agency_api_key") {
    return "External agency API key";
  }
  if (entry.actorType === "agency_agent") {
    return `External agency agent${typeof entry.data.agent === "string" ? ` "${entry.data.agent}"` : ""}`;
  }
  return entry.actor ?? "Removed user";
}

export function formatAuditDetails(entry: { action: string; data: Record<string, unknown> }): string {
  const safe = redactAuditValue(entry.data) as Record<string, unknown>;
  const parts: string[] = [];

  if (
    (entry.action === "candidate_deleted" ||
      entry.action === "retention_purge" ||
      entry.action === "audit_retention_purge") &&
    typeof safe.count === "number"
  ) {
    parts.push(`${safe.count} deleted.`);
  }
  if (typeof safe.reason === "string") {
    parts.push(safe.reason);
  }
  if (entry.action === "api_write" && safe.method && safe.route) {
    parts.push(`${String(safe.method)} ${String(safe.route)}`);
  }
  if (typeof safe.name === "string" && entry.action.startsWith("api_key")) {
    parts.push(safe.name);
  }
  if (typeof safe.url === "string") {
    parts.push(safe.url);
  }
  if (entry.action === "webhook_tested" && typeof safe.event === "string") {
    parts.push(`event: ${safe.event}`);
  }
  if (typeof safe.email === "string") {
    parts.push(safe.email);
  }
  if (typeof safe.role === "string") {
    parts.push(`role: ${safe.role}`);
  }
  if (entry.action === "user_role_changed") {
    parts.push(`${String(safe.before ?? "?")} -> ${String(safe.after ?? "?")}`);
  }
  if (entry.action === "team_role_changed" && typeof safe.team_role === "string") {
    parts.push(`team role: ${safe.team_role}`);
  }
  if (entry.action === "job_confidentiality_changed") {
    parts.push(`confidential: ${String(safe.before)} -> ${String(safe.after)}`);
  }
  if (entry.action === "settings_changed" && typeof safe.key === "string") {
    parts.push(
      `setting "${safe.key}": ${JSON.stringify(safe.before)} -> ${JSON.stringify(safe.after)}`,
    );
  }
  if (entry.action === "workspace_exported" && typeof safe.candidates === "number") {
    parts.push(`${safe.candidates} candidates`);
  }
  if (entry.action === "workspace_imported" && safe.via === "csv") {
    if (typeof safe.preset === "string") parts.push(`preset: ${safe.preset}`);
    if (typeof safe.file_name === "string") parts.push(safe.file_name);
    if (typeof safe.batch_tag === "string") parts.push(`#${safe.batch_tag}`);
    if (typeof safe.created_candidates === "number") parts.push(`${safe.created_candidates} new candidates`);
    if (typeof safe.created_applications === "number") parts.push(`${safe.created_applications} applications`);
    if (typeof safe.skipped_applications === "number") parts.push(`${safe.skipped_applications} skipped`);
  }
  if (entry.action === "mfa_recovery_code_used" && typeof safe.remainingCodes === "number") {
    parts.push(`${safe.remainingCodes} recovery codes left`);
  }

  if (parts.length > 0) return parts.join(" · ");
  const keys = Object.keys(safe);
  return keys.length > 0 ? JSON.stringify(safe) : "";
}

export function auditCsvTable(entries: AuditEntryRow[]): {
  head: string[];
  rows: (string | number | null)[][];
} {
  return {
    head: ["When (UTC)", "Action", "Action key", "Actor", "Actor type", "Details"],
    rows: entries.map((entry) => [
      entry.createdAt.toISOString(),
      auditActionLabel(entry.action),
      entry.action,
      formatAuditActor(entry),
      entry.actorType,
      formatAuditDetails(entry),
    ]),
  };
}
