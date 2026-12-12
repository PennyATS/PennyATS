import { auditLog } from "@pennyats/db";
import { redactAuditValue, type AuditAction } from "./audit";
import { db } from "./db";
import { asSystem } from "./db-context";

export type AgencyAuditChannel = "ui" | "rest" | "mcp";

export type AgencyAuditOutcome = "allowed" | "denied" | "failed";

export type AgencyAuditActor = {
  actorId: string | null;
  actorType: "user" | "api_key" | "agent" | "agency_recruiter" | "agency_api_key" | "agency_agent" | "system";
  channel: AgencyAuditChannel;
  agent?: string | null;
};

export type AgencyAuditInput = {
  actor: AgencyAuditActor;
  action: AuditAction;
  operation: string;
  outcome: AgencyAuditOutcome;
  agencyId?: string | null;
  recruiterId?: string | null;
  resourceType?: string | null;
  resourceId?: string | null;
  /** Safe, non-PII, non-credential, non-terms metadata only. */
  meta?: Record<string, unknown>;
};

const FORBIDDEN_KEYS = new Set([
  "email",
  "name",
  "full_name",
  "fullName",
  "fee_terms",
  "feeTerms",
  "terms",
  "password",
  "passwordHash",
  "token",
  "tokenHash",
  "key",
  "keyHash",
]);

function stripSensitive(meta?: Record<string, unknown>): Record<string, unknown> {
  if (!meta) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (FORBIDDEN_KEYS.has(k) || v === undefined) continue;
    out[k] = v;
  }
  return out;
}

/**
 * Record an agency portal or admin action in `audit_log`.
 * Never stores credentials, candidate/recruiter PII, or fee terms text.
 */
export async function recordAgencyAudit(input: AgencyAuditInput): Promise<void> {
  const payload = redactAuditValue({
    channel: input.actor.channel,
    operation: input.operation,
    outcome: input.outcome,
    resource_type: input.resourceType ?? "agency",
    ...(input.resourceId ? { resource_id: input.resourceId } : {}),
    ...(input.agencyId ? { agency_id: input.agencyId } : {}),
    ...(input.recruiterId ? { recruiter_id: input.recruiterId } : {}),
    ...(input.actor.agent ? { agent: input.actor.agent } : {}),
    ...stripSensitive(input.meta),
  }) as Record<string, unknown>;

  await asSystem(() =>
    db().insert(auditLog).values({
      actorId: input.actor.actorId,
      actorType: input.actor.actorType,
      action: input.action,
      data: payload,
    }),
  );
}
