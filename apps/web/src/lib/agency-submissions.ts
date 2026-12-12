import { and, asc, desc, eq, gt, sql } from "drizzle-orm";
import {
  agencies,
  agencyCandidateOwnership,
  agencyJobAssignments,
  agencyRecruiters,
  agencySubmissions,
  applications,
  auditLog,
  candidates,
  jobs,
  settings,
  stages,
} from "@pennyats/db";
import type { AgencyRecruiterSession } from "./agency-auth";
import { recordAgencyAudit, type AgencyAuditActor } from "./agency-audit";
import { parseAgencyPortalSettings } from "./agency-rules";
import { redactAuditValue } from "./audit";
import { db } from "./db";
import { asSystem } from "./db-context";
import { createRateLimiter } from "./rate-limit";
import { isEmail, isHttpUrl, isUuid, normalizeEmail } from "./validation";

const agencySubmitLimiter = createRateLimiter({ limit: 60, windowMs: 15 * 60 * 1000 });

export type AgencySubmissionInput = {
  jobId: string;
  fullName: string;
  email: string;
  phone?: string | null;
  linkedinUrl?: string | null;
  location?: string | null;
};

export type ValidatedAgencySubmission = {
  jobId: string;
  fullName: string;
  normalizedEmail: string;
  phone: string | null;
  linkedinUrl: string | null;
  location: string | null;
};

export type AcceptedSubmissionReceipt = {
  accepted: true;
  outcome: "accepted";
  submission_id: string;
  job_id: string;
  accepted_at: string;
};

export type NeutralConflictReceipt = {
  accepted: false;
  outcome: "not_accepted";
  message: "This submission could not be accepted.";
};

export const NEUTRAL_CONFLICT_RECEIPT: NeutralConflictReceipt = {
  accepted: false,
  outcome: "not_accepted",
  message: "This submission could not be accepted.",
};

export type AgencySubmissionResult =
  | { ok: true; receipt: AcceptedSubmissionReceipt }
  | { ok: false; kind: "validation"; error: string }
  | { ok: false; kind: "rate_limited"; error: string }
  | { ok: false; kind: "denied"; error: string }
  | { ok: false; kind: "conflict"; receipt: NeutralConflictReceipt };

export function isOwnershipActive(expiresAt: Date, now: Date): boolean {
  return expiresAt.getTime() > now.getTime();
}

export function validateAgencySubmissionInput(
  input: AgencySubmissionInput,
): { ok: true; value: ValidatedAgencySubmission } | { ok: false; error: string } {
  const jobId = typeof input.jobId === "string" ? input.jobId.trim() : "";
  if (!isUuid(jobId)) return { ok: false, error: "A valid job_id is required." };

  const fullName = typeof input.fullName === "string" ? input.fullName.trim() : "";
  if (!fullName || fullName.length > 200) {
    return { ok: false, error: "Candidate full name is required (1–200 characters)." };
  }

  const rawEmail = typeof input.email === "string" ? input.email : "";
  const normalizedEmail = normalizeEmail(rawEmail);
  if (!normalizedEmail || !isEmail(normalizedEmail)) {
    return { ok: false, error: "A valid candidate email address is required." };
  }

  const rawPhone = typeof input.phone === "string" ? input.phone.trim() : "";
  if (rawPhone.length > 40) return { ok: false, error: "Phone number must be 40 characters or fewer." };
  const phone = rawPhone || null;

  const rawLocation = typeof input.location === "string" ? input.location.trim() : "";
  if (rawLocation.length > 120) return { ok: false, error: "Location must be 120 characters or fewer." };
  const location = rawLocation || null;

  const rawLinkedin = typeof input.linkedinUrl === "string" ? input.linkedinUrl.trim() : "";
  if (rawLinkedin.length > 500) return { ok: false, error: "LinkedIn URL must be 500 characters or fewer." };
  const linkedinUrl = rawLinkedin || null;
  if (linkedinUrl && !isHttpUrl(linkedinUrl)) {
    return { ok: false, error: "LinkedIn URL must start with http:// or https://." };
  }

  return {
    ok: true,
    value: {
      jobId,
      fullName,
      normalizedEmail,
      phone,
      linkedinUrl,
      location,
    },
  };
}

type TxOutcome =
  | { kind: "accepted"; receipt: AcceptedSubmissionReceipt }
  | { kind: "denied"; reason: string; message: string }
  | {
      kind: "conflict";
      reason:
        | "existing_application"
        | "active_direct_applicant"
        | "active_ownership_other_agency"
        | "concurrent_unique_conflict";
    };

function pgErrorCode(err: unknown): string | null {
  if (!err || typeof err !== "object") return null;
  const e = err as { code?: unknown; cause?: { code?: unknown } };
  if (typeof e.cause?.code === "string") return e.cause.code;
  if (typeof e.code === "string") return e.code;
  return null;
}

export async function submitAgencyCandidate(params: {
  recruiter: AgencyRecruiterSession;
  input: AgencySubmissionInput;
  actor: AgencyAuditActor;
  now?: Date;
}): Promise<AgencySubmissionResult> {
  if (!agencySubmitLimiter(params.recruiter.id)) {
    return {
      ok: false,
      kind: "rate_limited",
      error: "Too many submissions in a short time. Wait a few minutes and try again.",
    };
  }

  const validated = validateAgencySubmissionInput(params.input);
  if (!validated.ok) {
    await recordAgencyAudit({
      actor: params.actor,
      action: "agency_submission_validation_failed",
      operation: "agency.submissions.create",
      outcome: "failed",
      agencyId: params.recruiter.agencyId,
      recruiterId: params.recruiter.id,
      resourceType: "agency_submission",
      resourceId: isUuid(params.input.jobId) ? params.input.jobId : null,
      meta: { reason: "validation_failed" },
    });
    return { ok: false, kind: "validation", error: validated.error };
  }

  const { jobId, fullName, normalizedEmail, phone, linkedinUrl, location } = validated.value;
  const now = params.now ?? new Date();

  let txOutcome: TxOutcome;
  try {
    txOutcome = await asSystem(() =>
      db().transaction(async (tx) => {
      // Serialize all competing submissions for the same normalized email across all jobs.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`pennyats:agency_submit:${normalizedEmail}`}, 0))`,
      );

      // Re-verify active recruiter, active agency, current assignment, and open job inside the tx.
      const [grant] = await tx
        .select({
          jobStatus: jobs.status,
          recruiterActive: agencyRecruiters.active,
          agencyActive: agencies.active,
        })
        .from(agencyRecruiters)
        .innerJoin(agencies, eq(agencies.id, agencyRecruiters.agencyId))
        .innerJoin(
          agencyJobAssignments,
          and(eq(agencyJobAssignments.agencyId, agencies.id), eq(agencyJobAssignments.jobId, jobId)),
        )
        .innerJoin(jobs, eq(jobs.id, agencyJobAssignments.jobId))
        .where(eq(agencyRecruiters.id, params.recruiter.id));

      if (!grant || !grant.recruiterActive || !grant.agencyActive) {
        return {
          kind: "denied",
          reason: "unassigned_or_inactive",
          message: "You cannot submit candidates to this job.",
        };
      }
      if (grant.jobStatus !== "open") {
        return {
          kind: "denied",
          reason: "job_not_open",
          message: "This job is not accepting candidate submissions.",
        };
      }

      // Deterministic email match only (never merge on name or fuzzy findings).
      const [existingCandidate] = await tx
        .select({ id: candidates.id })
        .from(candidates)
        .where(eq(sql`lower(btrim(${candidates.email}))`, normalizedEmail))
        .orderBy(asc(candidates.createdAt))
        .limit(1);

      let candidateId: string;
      let existingOwnershipWindowId: string | null = null;

      if (existingCandidate) {
        candidateId = existingCandidate.id;

        // Preserve existing direct/internal applications and prevent duplicate same-job submissions.
        const [existingApp] = await tx
          .select({ id: applications.id })
          .from(applications)
          .where(and(eq(applications.candidateId, candidateId), eq(applications.jobId, jobId)))
          .limit(1);
        if (existingApp) {
          return { kind: "conflict", reason: "existing_application" };
        }

        // Check active workspace/person-level ownership window (strictly expires_at > now).
        const [activeOwnership] = await tx
          .select({
            id: agencyCandidateOwnership.id,
            agencyId: agencyCandidateOwnership.agencyId,
            expiresAt: agencyCandidateOwnership.expiresAt,
          })
          .from(agencyCandidateOwnership)
          .where(
            and(
              eq(agencyCandidateOwnership.candidateId, candidateId),
              gt(agencyCandidateOwnership.expiresAt, now),
            ),
          )
          .orderBy(desc(agencyCandidateOwnership.expiresAt))
          .limit(1);

        if (activeOwnership) {
          if (activeOwnership.agencyId !== params.recruiter.agencyId) {
            return { kind: "conflict", reason: "active_ownership_other_agency" };
          }
          // Same agency owns the active window: allow submission on another assigned job without resetting expiry.
          existingOwnershipWindowId = activeOwnership.id;
        } else {
          // Do not allow an agency to claim workspace ownership over an active direct/internal applicant.
          const [activeDirectApp] = await tx
            .select({ id: applications.id })
            .from(applications)
            .leftJoin(agencySubmissions, eq(agencySubmissions.applicationId, applications.id))
            .where(
              and(
                eq(applications.candidateId, candidateId),
                eq(applications.status, "active"),
                sql`${agencySubmissions.id} IS NULL`,
              ),
            )
            .limit(1);
          if (activeDirectApp) {
            return { kind: "conflict", reason: "active_direct_applicant" };
          }
        }
      } else {
        const [createdCandidate] = await tx
          .insert(candidates)
          .values({
            fullName,
            email: normalizedEmail,
            phone,
            linkedinUrl,
            location,
            source: "Agency",
          })
          .returning({ id: candidates.id });
        candidateId = createdCandidate.id;
      }

      const [firstStage] = await tx
        .select({ id: stages.id })
        .from(stages)
        .where(eq(stages.jobId, jobId))
        .orderBy(asc(stages.position))
        .limit(1);

      const [createdApp] = await tx
        .insert(applications)
        .values({
          candidateId,
          jobId,
          stageId: firstStage?.id ?? null,
          status: "active",
        })
        .returning({ id: applications.id });

      let ownershipWindowId = existingOwnershipWindowId;
      let ownershipEstablished = false;

      if (!ownershipWindowId) {
        const [settingsRow] = await tx
          .select({ value: settings.value })
          .from(settings)
          .where(eq(settings.key, "agency_portal"));
        const { ownershipDays } = parseAgencyPortalSettings(settingsRow?.value);
        const expiresAt = new Date(now.getTime() + ownershipDays * 24 * 60 * 60 * 1000);

        const [windowRow] = await tx
          .insert(agencyCandidateOwnership)
          .values({
            candidateId,
            normalizedEmail,
            agencyId: params.recruiter.agencyId,
            recruiterId: params.recruiter.id,
            originJobId: jobId,
            originApplicationId: createdApp.id,
            ownershipDays,
            startsAt: now,
            expiresAt,
          })
          .returning({ id: agencyCandidateOwnership.id });
        ownershipWindowId = windowRow.id;
        ownershipEstablished = true;
      }

      const [submission] = await tx
        .insert(agencySubmissions)
        .values({
          agencyId: params.recruiter.agencyId,
          recruiterId: params.recruiter.id,
          jobId,
          candidateId,
          applicationId: createdApp.id,
          ownershipWindowId,
          submittedName: fullName,
          submittedEmail: normalizedEmail,
          acceptedAt: now,
        })
        .returning({ id: agencySubmissions.id, acceptedAt: agencySubmissions.acceptedAt });

      // Commit submission, attribution, and successful audit together in the same transaction.
      const auditPayload = redactAuditValue({
        channel: params.actor.channel,
        operation: "agency.submissions.create",
        outcome: "allowed",
        resource_type: "agency_submission",
        resource_id: submission.id,
        agency_id: params.recruiter.agencyId,
        recruiter_id: params.recruiter.id,
        job_id: jobId,
        submission_id: submission.id,
        ownership_window_id: ownershipWindowId,
        ownership_established: ownershipEstablished,
        ...(params.actor.agent ? { agent: params.actor.agent } : {}),
      }) as Record<string, unknown>;

      await tx.insert(auditLog).values({
        actorId: null,
        actorType: params.actor.actorType,
        action: "agency_candidate_submitted",
        data: auditPayload,
      });

      return {
        kind: "accepted",
        receipt: {
          accepted: true,
          outcome: "accepted",
          submission_id: submission.id,
          job_id: jobId,
          accepted_at: submission.acceptedAt.toISOString(),
        },
      };
    }),
    );
  } catch (err) {
    if (pgErrorCode(err) === "23505") {
      txOutcome = { kind: "conflict", reason: "concurrent_unique_conflict" };
    } else {
      throw err;
    }
  }

  if (txOutcome.kind === "accepted") {
    return { ok: true, receipt: txOutcome.receipt };
  }

  if (txOutcome.kind === "denied") {
    await recordAgencyAudit({
      actor: params.actor,
      action: "agency_access_denied",
      operation: "agency.submissions.create",
      outcome: "denied",
      agencyId: params.recruiter.agencyId,
      recruiterId: params.recruiter.id,
      resourceType: "job",
      resourceId: jobId,
      meta: { reason: txOutcome.reason },
    });
    return { ok: false, kind: "denied", error: txOutcome.message };
  }

  await recordAgencyAudit({
    actor: params.actor,
    action: "agency_submission_conflict",
    operation: "agency.submissions.create",
    outcome: "denied",
    agencyId: params.recruiter.agencyId,
    recruiterId: params.recruiter.id,
    resourceType: "job",
    resourceId: jobId,
    meta: { reason: txOutcome.reason },
  });
  return { ok: false, kind: "conflict", receipt: NEUTRAL_CONFLICT_RECEIPT };
}
