"use server";

import { redirect } from "next/navigation";
import {
  acceptAgencyInvite,
  authenticateAgencyPassword,
  endAgencySession,
  getCurrentAgencyRecruiter,
  requireAgencyRecruiter,
  startAgencySession,
} from "@/lib/agency-auth";
import { recordAgencyAudit } from "@/lib/agency-audit";
import { submitAgencyCandidate } from "@/lib/agency-submissions";
import { DEMO_LIMITS, isDemoMode } from "@/lib/demo";
import { createRateLimiter } from "@/lib/rate-limit";
import { clientIp } from "@/lib/request";
import { normalizeEmail } from "@/lib/validation";

export type AgencyAuthState = { error?: string };

const agencyLoginLimiter = createRateLimiter({
  limit: isDemoMode() ? DEMO_LIMITS.loginPer15Min : 10,
  windowMs: 15 * 60 * 1000,
});
const agencyLoginIpLimiter = createRateLimiter({ limit: 30, windowMs: 15 * 60 * 1000 });
const agencyInviteLimiter = createRateLimiter({ limit: 15, windowMs: 15 * 60 * 1000 });

export type AgencySubmitState = {
  error?: string;
  receipt?: {
    accepted: boolean;
    outcome: "accepted" | "not_accepted";
    submission_id?: string;
    message?: string;
  };
};

export async function agencySubmitCandidateAction(
  _prev: AgencySubmitState,
  formData: FormData,
): Promise<AgencySubmitState> {
  const recruiter = await requireAgencyRecruiter("agency.submissions.create");
  const str = (key: string) => {
    const v = formData.get(key);
    return typeof v === "string" ? v : "";
  };

  const res = await submitAgencyCandidate({
    recruiter,
    actor: { actorId: null, actorType: "agency_recruiter", channel: "ui" },
    input: {
      jobId: str("job_id"),
      fullName: str("full_name"),
      email: str("email"),
      phone: str("phone") || null,
      linkedinUrl: str("linkedin_url") || null,
      location: str("location") || null,
    },
  });

  if (res.ok) {
    return {
      receipt: {
        accepted: true,
        outcome: "accepted",
        submission_id: res.receipt.submission_id,
      },
    };
  }
  if (res.kind === "conflict") {
    return { receipt: res.receipt };
  }
  return { error: res.error };
}

export async function agencyLoginAction(_prev: AgencyAuthState, formData: FormData): Promise<AgencyAuthState> {
  const email = normalizeEmail(String(formData.get("email") ?? ""));
  const password = String(formData.get("password") ?? "");
  const ip = await clientIp();
  if (!agencyLoginIpLimiter(ip) || !agencyLoginLimiter(`${ip}:${email}`)) {
    return { error: "Too many sign-in attempts. Wait a few minutes and try again." };
  }

  const res = await authenticateAgencyPassword(email, password);
  if (!res.ok) {
    await recordAgencyAudit({
      actor: { actorId: null, actorType: "agency_recruiter", channel: "ui" },
      action: "agency_auth_sign_in_failed",
      operation: "agency.auth.sign_in",
      outcome: "failed",
      agencyId: res.agencyId ?? null,
      recruiterId: res.recruiterId ?? null,
      resourceType: "agency_session",
      meta: { reason: res.reason },
    });
    return { error: "Invalid email or password." };
  }

  await startAgencySession(res.recruiter.id);
  await recordAgencyAudit({
    actor: { actorId: null, actorType: "agency_recruiter", channel: "ui" },
    action: "agency_auth_sign_in",
    operation: "agency.auth.sign_in",
    outcome: "allowed",
    agencyId: res.recruiter.agencyId,
    recruiterId: res.recruiter.id,
    resourceType: "agency_session",
  });
  redirect("/agency");
}

export async function agencyAcceptInviteAction(_prev: AgencyAuthState, formData: FormData): Promise<AgencyAuthState> {
  const ip = await clientIp();
  if (!agencyInviteLimiter(ip)) {
    return { error: "Too many attempts. Wait a few minutes and try again." };
  }
  const token = String(formData.get("token") ?? "");
  const name = String(formData.get("name") ?? "");
  const password = String(formData.get("password") ?? "");
  const res = await acceptAgencyInvite(token, { name, password });
  if (!res.ok) return { error: res.error };

  await startAgencySession(res.recruiter.id);
  redirect("/agency");
}

export async function agencyLogoutAction(): Promise<void> {
  const current = await getCurrentAgencyRecruiter();
  await endAgencySession();
  if (current) {
    await recordAgencyAudit({
      actor: { actorId: null, actorType: "agency_recruiter", channel: "ui" },
      action: "agency_auth_sign_out",
      operation: "agency.auth.sign_out",
      outcome: "allowed",
      agencyId: current.agencyId,
      recruiterId: current.id,
      resourceType: "agency_session",
    });
  }
  redirect("/agency/login");
}
