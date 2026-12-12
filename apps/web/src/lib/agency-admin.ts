import { and, asc, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import {
  agencies,
  agencyApiKeys,
  agencyInvites,
  agencyJobAssignments,
  agencyRecruiters,
  agencySessions,
  hashPassword,
  jobs,
  settings,
} from "@pennyats/db";
import { hashToken, newToken } from "./auth";
import {
  agencyKeyLabel,
  generateAgencyApiKey,
  parseAgencyPortalSettings,
  validateAgencyFee,
  validateOwnershipDays,
  type AgencyFeeInput,
} from "./agency-rules";
import { recordAgencyAudit, type AgencyAuditActor } from "./agency-audit";
import { db } from "./db";
import { asSystem } from "./db-context";
import { isUuid, normalizeEmail } from "./validation";

const SETTINGS_KEY = "agency_portal";
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export class AgencyAdminError extends Error {
  constructor(
    public code: "invalid_request" | "not_found" | "conflict",
    message: string,
  ) {
    super(message);
  }
}

export type AgencyAdminDetail = {
  id: string;
  name: string;
  active: boolean;
  fee_basis: "percentage" | "flat" | null;
  fee_rate: number | null;
  fee_currency: string | null;
  fee_effective_date: string | null;
  fee_terms: string | null;
  created_at: string;
  updated_at: string;
  assigned_jobs: { id: string; title: string; status: string; confidential: boolean; assigned_at: string }[];
  recruiters: {
    id: string;
    email: string;
    name: string | null;
    active: boolean;
    has_password: boolean;
    created_at: string;
    keys: {
      id: string;
      name: string;
      prefix: string;
      expires_at: string | null;
      revoked_at: string | null;
      last_used_at: string | null;
      created_at: string;
    }[];
  }[];
  pending_invites: {
    id: string;
    email: string;
    name: string | null;
    expires_at: string;
    created_at: string;
  }[];
};

export async function getAgencyPortalSettings(): Promise<{ ownershipDays: number }> {
  const [row] = await asSystem(() => db().select({ value: settings.value }).from(settings).where(eq(settings.key, SETTINGS_KEY)));
  return parseAgencyPortalSettings(row?.value);
}

export async function updateAgencyPortalSettings(
  ownershipDays: unknown,
  actor: AgencyAuditActor,
): Promise<{ ownershipDays: number }> {
  const parsed = validateOwnershipDays(ownershipDays);
  if (!parsed.ok) throw new AgencyAdminError("invalid_request", parsed.error);

  const before = await getAgencyPortalSettings();
  const value = { ownershipDays: parsed.days };
  await asSystem(() =>
    db()
      .insert(settings)
      .values({ key: SETTINGS_KEY, value, updatedAt: new Date() })
      .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } }),
  );

  await recordAgencyAudit({
    actor,
    action: "agency_settings_changed",
    operation: "agency.settings.update",
    outcome: "allowed",
    resourceType: "agency_portal_settings",
    meta: { before_ownership_days: before.ownershipDays, after_ownership_days: parsed.days },
  });

  return value;
}

export async function listAgenciesAdmin(): Promise<AgencyAdminDetail[]> {
  const now = new Date();
  const [agencyRows, rawAssignRows, recruiterRows, keyRows, inviteRows] = await asSystem(() =>
    Promise.all([
      db().select().from(agencies).orderBy(asc(agencies.name), asc(agencies.id)),
      db().select().from(agencyJobAssignments).orderBy(asc(agencyJobAssignments.createdAt)),
      db().select().from(agencyRecruiters).orderBy(asc(agencyRecruiters.email)),
      db().select().from(agencyApiKeys).orderBy(desc(agencyApiKeys.createdAt)),
      db()
        .select()
        .from(agencyInvites)
        .where(and(isNull(agencyInvites.acceptedAt), isNull(agencyInvites.revokedAt), gt(agencyInvites.expiresAt, now)))
        .orderBy(desc(agencyInvites.createdAt)),
    ]),
  );

  // Query jobs under the acting admin's RLS context so confidential jobs stay hidden from
  // custom roles that hold settings.manage without jobs.view_confidential.
  const assignedJobIds = [...new Set(rawAssignRows.map((r) => r.jobId))];
  const visibleJobs = assignedJobIds.length
    ? await db()
        .select({ id: jobs.id, title: jobs.title, status: jobs.status, confidential: jobs.confidential })
        .from(jobs)
        .where(inArray(jobs.id, assignedJobIds))
        .orderBy(asc(jobs.title), asc(jobs.id))
    : [];
  const jobById = new Map(visibleJobs.map((j) => [j.id, j]));
  const assignRows = rawAssignRows
    .map((r) => {
      const job = jobById.get(r.jobId);
      if (!job) return null;
      return {
        agencyId: r.agencyId,
        jobId: job.id,
        title: job.title,
        status: job.status,
        confidential: job.confidential,
        createdAt: r.createdAt,
      };
    })
    .filter((r): r is NonNullable<typeof r> => r !== null)
    .sort((a, b) => a.title.localeCompare(b.title) || a.jobId.localeCompare(b.jobId));

  const keysByRecruiter = new Map<string, AgencyAdminDetail["recruiters"][number]["keys"]>();
  for (const k of keyRows) {
    const list = keysByRecruiter.get(k.recruiterId) ?? [];
    list.push({
      id: k.id,
      name: k.name,
      prefix: k.prefix,
      expires_at: k.expiresAt ? k.expiresAt.toISOString() : null,
      revoked_at: k.revokedAt ? k.revokedAt.toISOString() : null,
      last_used_at: k.lastUsedAt ? k.lastUsedAt.toISOString() : null,
      created_at: k.createdAt.toISOString(),
    });
    keysByRecruiter.set(k.recruiterId, list);
  }

  return agencyRows.map((a) => ({
    id: a.id,
    name: a.name,
    active: a.active,
    fee_basis: (a.feeBasis as "percentage" | "flat" | null) ?? null,
    fee_rate: a.feeRate !== null ? Number(a.feeRate) : null,
    fee_currency: a.feeCurrency ?? null,
    fee_effective_date: a.feeEffectiveDate ?? null,
    fee_terms: a.feeTerms ?? null,
    created_at: a.createdAt.toISOString(),
    updated_at: a.updatedAt.toISOString(),
    assigned_jobs: assignRows
      .filter((r) => r.agencyId === a.id)
      .map((r) => ({
        id: r.jobId,
        title: r.title,
        status: r.status,
        confidential: r.confidential,
        assigned_at: r.createdAt.toISOString(),
      })),
    recruiters: recruiterRows
      .filter((r) => r.agencyId === a.id)
      .map((r) => ({
        id: r.id,
        email: r.email,
        name: r.name,
        active: r.active,
        has_password: Boolean(r.passwordHash),
        created_at: r.createdAt.toISOString(),
        keys: keysByRecruiter.get(r.id) ?? [],
      })),
    pending_invites: inviteRows
      .filter((i) => i.agencyId === a.id)
      .map((i) => ({
        id: i.id,
        email: i.email,
        name: i.name,
        expires_at: i.expiresAt.toISOString(),
        created_at: i.createdAt.toISOString(),
      })),
  }));
}

export async function getAgencyAdmin(agencyId: string): Promise<AgencyAdminDetail | null> {
  if (!isUuid(agencyId)) return null;
  const all = await listAgenciesAdmin();
  return all.find((a) => a.id === agencyId) ?? null;
}

export async function createAgencyAdmin(
  input: { name: string } & AgencyFeeInput,
  actor: AgencyAuditActor,
): Promise<AgencyAdminDetail> {
  const name = input.name?.trim() ?? "";
  if (!name || name.length > 160) {
    throw new AgencyAdminError("invalid_request", "Agency name is required (1–160 characters).");
  }
  const fee = validateAgencyFee(input);
  if (!fee.ok) throw new AgencyAdminError("invalid_request", fee.error);

  const [created] = await asSystem(() =>
    db()
      .insert(agencies)
      .values({
        name,
        active: true,
        feeBasis: fee.value.feeBasis,
        feeRate: fee.value.feeRate,
        feeCurrency: fee.value.feeCurrency,
        feeEffectiveDate: fee.value.feeEffectiveDate,
        feeTerms: fee.value.feeTerms,
      })
      .returning({ id: agencies.id }),
  );

  await recordAgencyAudit({
    actor,
    action: "agency_created",
    operation: "agency.create",
    outcome: "allowed",
    agencyId: created.id,
    resourceType: "agency",
    resourceId: created.id,
    meta: {
      fee_basis: fee.value.feeBasis,
      fee_currency: fee.value.feeCurrency,
      has_fee_terms: Boolean(fee.value.feeTerms),
    },
  });

  const detail = await getAgencyAdmin(created.id);
  if (!detail) throw new AgencyAdminError("not_found", "Agency not found.");
  return detail;
}

export async function updateAgencyAdmin(
  agencyId: string,
  input: { name?: string; active?: boolean } & AgencyFeeInput,
  actor: AgencyAuditActor,
): Promise<AgencyAdminDetail> {
  if (!isUuid(agencyId)) throw new AgencyAdminError("not_found", "Agency not found.");
  const [existing] = await asSystem(() => db().select().from(agencies).where(eq(agencies.id, agencyId)));
  if (!existing) throw new AgencyAdminError("not_found", "Agency not found.");

  const nextName = input.name !== undefined ? input.name.trim() : existing.name;
  if (!nextName || nextName.length > 160) {
    throw new AgencyAdminError("invalid_request", "Agency name must be 1–160 characters.");
  }
  const nextActive = input.active !== undefined ? Boolean(input.active) : existing.active;

  const feeTouched =
    input.feeBasis !== undefined ||
    input.feeRate !== undefined ||
    input.feeCurrency !== undefined ||
    input.feeEffectiveDate !== undefined ||
    input.feeTerms !== undefined;

  const fee = feeTouched
    ? validateAgencyFee({
        feeBasis: input.feeBasis !== undefined ? input.feeBasis : existing.feeBasis,
        feeRate: input.feeRate !== undefined ? input.feeRate : existing.feeRate,
        feeCurrency: input.feeCurrency !== undefined ? input.feeCurrency : existing.feeCurrency,
        feeEffectiveDate: input.feeEffectiveDate !== undefined ? input.feeEffectiveDate : existing.feeEffectiveDate,
        feeTerms: input.feeTerms !== undefined ? input.feeTerms : existing.feeTerms,
      })
    : {
        ok: true as const,
        value: {
          feeBasis: (existing.feeBasis as "percentage" | "flat" | null) ?? null,
          feeRate: existing.feeRate,
          feeCurrency: existing.feeCurrency,
          feeEffectiveDate: existing.feeEffectiveDate,
          feeTerms: existing.feeTerms,
        },
      };
  if (!fee.ok) throw new AgencyAdminError("invalid_request", fee.error);

  await asSystem(async () => {
    await db()
      .update(agencies)
      .set({
        name: nextName,
        active: nextActive,
        feeBasis: fee.value.feeBasis,
        feeRate: fee.value.feeRate,
        feeCurrency: fee.value.feeCurrency,
        feeEffectiveDate: fee.value.feeEffectiveDate,
        feeTerms: fee.value.feeTerms,
        updatedAt: new Date(),
      })
      .where(eq(agencies.id, agencyId));
    if (existing.active && !nextActive) {
      const agencyRecs = await db()
        .select({ id: agencyRecruiters.id })
        .from(agencyRecruiters)
        .where(eq(agencyRecruiters.agencyId, agencyId));
      if (agencyRecs.length) {
        await db()
          .delete(agencySessions)
          .where(inArray(agencySessions.recruiterId, agencyRecs.map((r) => r.id)));
      }
      await db()
        .update(agencyInvites)
        .set({ revokedAt: new Date() })
        .where(and(eq(agencyInvites.agencyId, agencyId), isNull(agencyInvites.acceptedAt), isNull(agencyInvites.revokedAt)));
    }
  });

  if (existing.active !== nextActive) {
    await recordAgencyAudit({
      actor,
      action: "agency_status_changed",
      operation: nextActive ? "agency.activate" : "agency.disable",
      outcome: "allowed",
      agencyId,
      resourceType: "agency",
      resourceId: agencyId,
      meta: { before_active: existing.active, after_active: nextActive },
    });
  }
  if (feeTouched) {
    await recordAgencyAudit({
      actor,
      action: "agency_fee_terms_changed",
      operation: "agency.fee_terms.update",
      outcome: "allowed",
      agencyId,
      resourceType: "agency",
      resourceId: agencyId,
      meta: {
        fee_basis: fee.value.feeBasis,
        fee_rate: fee.value.feeRate ? Number(fee.value.feeRate) : null,
        fee_currency: fee.value.feeCurrency,
        fee_effective_date: fee.value.feeEffectiveDate,
        has_fee_terms: Boolean(fee.value.feeTerms),
      },
    });
  } else if (existing.active === nextActive) {
    await recordAgencyAudit({
      actor,
      action: "agency_updated",
      operation: "agency.update",
      outcome: "allowed",
      agencyId,
      resourceType: "agency",
      resourceId: agencyId,
    });
  }

  const detail = await getAgencyAdmin(agencyId);
  if (!detail) throw new AgencyAdminError("not_found", "Agency not found.");
  return detail;
}

export async function assignAgencyJobAdmin(
  agencyId: string,
  jobId: string,
  actor: AgencyAuditActor,
): Promise<{ agency_id: string; job_id: string; job_title: string }> {
  if (!isUuid(agencyId)) throw new AgencyAdminError("not_found", "Agency not found.");
  if (!isUuid(jobId)) throw new AgencyAdminError("not_found", "Job not found.");

  // Check job visibility under the acting admin's RLS context (outside asSystem).
  const [[agency], [job]] = await Promise.all([
    asSystem(() => db().select({ id: agencies.id }).from(agencies).where(eq(agencies.id, agencyId))),
    db().select({ id: jobs.id, title: jobs.title }).from(jobs).where(eq(jobs.id, jobId)),
  ]);
  if (!agency) throw new AgencyAdminError("not_found", "Agency not found.");
  if (!job) throw new AgencyAdminError("not_found", "Job not found.");

  await asSystem(() =>
    db()
      .insert(agencyJobAssignments)
      .values({ agencyId, jobId, assignedBy: actor.actorId })
      .onConflictDoNothing(),
  );

  await recordAgencyAudit({
    actor,
    action: "agency_job_assigned",
    operation: "agency.job.assign",
    outcome: "allowed",
    agencyId,
    resourceType: "job",
    resourceId: jobId,
  });

  return { agency_id: agencyId, job_id: jobId, job_title: job.title };
}

export async function revokeAgencyJobAdmin(
  agencyId: string,
  jobId: string,
  actor: AgencyAuditActor,
): Promise<{ agency_id: string; job_id: string; revoked: true }> {
  if (!isUuid(agencyId)) throw new AgencyAdminError("not_found", "Agency not found.");
  if (!isUuid(jobId)) throw new AgencyAdminError("not_found", "Job not found.");

  const deleted = await asSystem(() =>
    db()
      .delete(agencyJobAssignments)
      .where(and(eq(agencyJobAssignments.agencyId, agencyId), eq(agencyJobAssignments.jobId, jobId)))
      .returning({ jobId: agencyJobAssignments.jobId }),
  );
  if (!deleted.length) throw new AgencyAdminError("not_found", "Job assignment not found.");

  await recordAgencyAudit({
    actor,
    action: "agency_job_revoked",
    operation: "agency.job.revoke",
    outcome: "allowed",
    agencyId,
    resourceType: "job",
    resourceId: jobId,
  });

  return { agency_id: agencyId, job_id: jobId, revoked: true };
}

export async function inviteAgencyRecruiterAdmin(
  agencyId: string,
  input: { email: string; name?: string | null },
  actor: AgencyAuditActor,
): Promise<{ invite_id: string; invite_path: string; expires_at: string }> {
  if (!isUuid(agencyId)) throw new AgencyAdminError("not_found", "Agency not found.");
  const email = normalizeEmail(input.email ?? "");
  if (!email || !email.includes("@") || email.length > 254) {
    throw new AgencyAdminError("invalid_request", "A valid recruiter email address is required.");
  }
  const name = input.name?.trim().slice(0, 120) || null;

  const [[agency], [existingRecruiter]] = await asSystem(() =>
    Promise.all([
      db().select({ id: agencies.id, active: agencies.active }).from(agencies).where(eq(agencies.id, agencyId)),
      db()
        .select({ id: agencyRecruiters.id, agencyId: agencyRecruiters.agencyId })
        .from(agencyRecruiters)
        .where(eq(sql`lower(btrim(${agencyRecruiters.email}))`, email)),
    ]),
  );
  if (!agency) throw new AgencyAdminError("not_found", "Agency not found.");
  if (existingRecruiter && existingRecruiter.agencyId !== agencyId) {
    throw new AgencyAdminError("conflict", "That recruiter email is already assigned to another agency.");
  }

  const token = newToken();
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS);

  const [invite] = await asSystem(async () => {
    // Supersede any earlier unaccepted invites for the same agency/email.
    await db()
      .update(agencyInvites)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(agencyInvites.agencyId, agencyId),
          eq(sql`lower(btrim(${agencyInvites.email}))`, email),
          isNull(agencyInvites.acceptedAt),
          isNull(agencyInvites.revokedAt),
        ),
      );
    return db()
      .insert(agencyInvites)
      .values({
        agencyId,
        recruiterId: existingRecruiter?.id ?? null,
        email,
        name,
        tokenHash: hashToken(token),
        expiresAt,
        invitedBy: actor.actorId,
      })
      .returning({ id: agencyInvites.id });
  });

  await recordAgencyAudit({
    actor,
    action: "agency_recruiter_invited",
    operation: "agency.recruiter.invite",
    outcome: "allowed",
    agencyId,
    recruiterId: existingRecruiter?.id ?? null,
    resourceType: "agency_invite",
    resourceId: invite.id,
  });

  return {
    invite_id: invite.id,
    invite_path: `/agency/invite/${token}`,
    expires_at: expiresAt.toISOString(),
  };
}

export async function revokeAgencyInviteAdmin(
  agencyId: string,
  inviteId: string,
  actor: AgencyAuditActor,
): Promise<void> {
  if (!isUuid(agencyId) || !isUuid(inviteId)) throw new AgencyAdminError("not_found", "Invite not found.");
  const updated = await asSystem(() =>
    db()
      .update(agencyInvites)
      .set({ revokedAt: new Date() })
      .where(and(eq(agencyInvites.id, inviteId), eq(agencyInvites.agencyId, agencyId), isNull(agencyInvites.acceptedAt)))
      .returning({ id: agencyInvites.id }),
  );
  if (!updated.length) throw new AgencyAdminError("not_found", "Pending invite not found.");

  await recordAgencyAudit({
    actor,
    action: "agency_recruiter_invite_revoked",
    operation: "agency.recruiter.invite.revoke",
    outcome: "allowed",
    agencyId,
    resourceType: "agency_invite",
    resourceId: inviteId,
  });
}

export async function setAgencyRecruiterActiveAdmin(
  agencyId: string,
  recruiterId: string,
  active: boolean,
  actor: AgencyAuditActor,
): Promise<{ id: string; agency_id: string; active: boolean }> {
  if (!isUuid(agencyId) || !isUuid(recruiterId)) throw new AgencyAdminError("not_found", "Recruiter not found.");

  const [existing] = await asSystem(() =>
    db()
      .select({ id: agencyRecruiters.id, email: agencyRecruiters.email, active: agencyRecruiters.active })
      .from(agencyRecruiters)
      .where(and(eq(agencyRecruiters.id, recruiterId), eq(agencyRecruiters.agencyId, agencyId))),
  );
  if (!existing) throw new AgencyAdminError("not_found", "Recruiter not found.");

  await asSystem(async () => {
    await db()
      .update(agencyRecruiters)
      .set({ active, updatedAt: new Date() })
      .where(eq(agencyRecruiters.id, recruiterId));
    if (!active) {
      await db().delete(agencySessions).where(eq(agencySessions.recruiterId, recruiterId));
      await db()
        .update(agencyInvites)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(agencyInvites.agencyId, agencyId),
            eq(sql`lower(btrim(${agencyInvites.email}))`, normalizeEmail(existing.email)),
            isNull(agencyInvites.acceptedAt),
            isNull(agencyInvites.revokedAt),
          ),
        );
    }
  });

  await recordAgencyAudit({
    actor,
    action: "agency_recruiter_status_changed",
    operation: active ? "agency.recruiter.activate" : "agency.recruiter.deactivate",
    outcome: "allowed",
    agencyId,
    recruiterId,
    resourceType: "agency_recruiter",
    resourceId: recruiterId,
    meta: { before_active: existing.active, after_active: active },
  });

  return { id: recruiterId, agency_id: agencyId, active };
}

export async function createAgencyApiKeyAdmin(
  agencyId: string,
  recruiterId: string,
  input: { name: string; expiresInDays?: number | null },
  actor: AgencyAuditActor,
): Promise<{ id: string; name: string; prefix: string; key: string; expires_at: string | null }> {
  if (!isUuid(agencyId) || !isUuid(recruiterId)) throw new AgencyAdminError("not_found", "Recruiter not found.");
  const name = input.name?.trim() ?? "";
  if (!name || name.length > 100) {
    throw new AgencyAdminError("invalid_request", "Key name is required (1–100 characters).");
  }
  const [recruiter] = await asSystem(() =>
    db()
      .select({ id: agencyRecruiters.id })
      .from(agencyRecruiters)
      .where(and(eq(agencyRecruiters.id, recruiterId), eq(agencyRecruiters.agencyId, agencyId))),
  );
  if (!recruiter) throw new AgencyAdminError("not_found", "Recruiter not found.");

  let expiresAt: Date | null = null;
  if (input.expiresInDays !== undefined && input.expiresInDays !== null) {
    if (!Number.isInteger(input.expiresInDays) || input.expiresInDays < 1 || input.expiresInDays > 365) {
      throw new AgencyAdminError("invalid_request", "expires_in_days must be a whole number between 1 and 365.");
    }
    expiresAt = new Date(Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000);
  }

  const generated = generateAgencyApiKey();
  const keyHash = await hashPassword(generated.key);
  const [created] = await asSystem(() =>
    db()
      .insert(agencyApiKeys)
      .values({
        recruiterId,
        name,
        prefix: generated.prefix,
        keyHash,
        expiresAt,
        createdBy: actor.actorId,
      })
      .returning({ id: agencyApiKeys.id }),
  );

  await recordAgencyAudit({
    actor,
    action: "agency_api_key_created",
    operation: "agency.api_key.create",
    outcome: "allowed",
    agencyId,
    recruiterId,
    resourceType: "agency_api_key",
    resourceId: created.id,
    meta: { key_label: agencyKeyLabel(generated.prefix) },
  });

  return {
    id: created.id,
    name,
    prefix: generated.prefix,
    key: generated.key,
    expires_at: expiresAt ? expiresAt.toISOString() : null,
  };
}

export async function revokeAgencyApiKeyAdmin(
  agencyId: string,
  recruiterId: string,
  keyId: string,
  actor: AgencyAuditActor,
): Promise<{ id: string; revoked: true }> {
  if (!isUuid(agencyId) || !isUuid(recruiterId) || !isUuid(keyId)) {
    throw new AgencyAdminError("not_found", "Agency API key not found.");
  }

  const [existing] = await asSystem(() =>
    db()
      .select({ id: agencyApiKeys.id, prefix: agencyApiKeys.prefix })
      .from(agencyApiKeys)
      .innerJoin(agencyRecruiters, eq(agencyRecruiters.id, agencyApiKeys.recruiterId))
      .where(
        and(
          eq(agencyApiKeys.id, keyId),
          eq(agencyApiKeys.recruiterId, recruiterId),
          eq(agencyRecruiters.agencyId, agencyId),
        ),
      ),
  );
  if (!existing) throw new AgencyAdminError("not_found", "Agency API key not found.");

  await asSystem(() =>
    db().update(agencyApiKeys).set({ revokedAt: new Date() }).where(eq(agencyApiKeys.id, keyId)),
  );

  await recordAgencyAudit({
    actor,
    action: "agency_api_key_revoked",
    operation: "agency.api_key.revoke",
    outcome: "allowed",
    agencyId,
    recruiterId,
    resourceType: "agency_api_key",
    resourceId: keyId,
    meta: { key_label: agencyKeyLabel(existing.prefix) },
  });

  return { id: keyId, revoked: true };
}
