"use server";

import { revalidatePath } from "next/cache";
import {
  AgencyAdminError,
  assignAgencyJobAdmin,
  createAgencyAdmin,
  createAgencyApiKeyAdmin,
  inviteAgencyRecruiterAdmin,
  revokeAgencyApiKeyAdmin,
  revokeAgencyInviteAdmin,
  revokeAgencyJobAdmin,
  setAgencyRecruiterActiveAdmin,
  updateAgencyAdmin,
  updateAgencyPortalSettings,
} from "@/lib/agency-admin";
import type { AgencyAuditActor } from "@/lib/agency-audit";
import { requireUser } from "@/lib/auth";
import { withRequestScope } from "@/lib/db-context";

export type ActionState = {
  error?: string;
  success?: string;
  invitePath?: string;
  apiKey?: string;
};

function uiActor(userId: string): AgencyAuditActor {
  return { actorId: userId, actorType: "user", channel: "ui" };
}

function handleError(err: unknown): ActionState {
  if (err instanceof AgencyAdminError) return { error: err.message };
  throw err;
}

export async function saveOwnershipSettingsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withRequestScope(async () => {
    const user = await requireUser("settings.manage");
    try {
      const days = String(formData.get("ownership_days") ?? "");
      const res = await updateAgencyPortalSettings(days, uiActor(user.id));
      revalidatePath("/settings/agencies");
      return { success: `Ownership window updated to ${res.ownershipDays} days.` };
    } catch (err) {
      return handleError(err);
    }
  });
}

export async function createAgencyAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withRequestScope(async () => {
    const user = await requireUser("settings.manage");
    try {
      const name = String(formData.get("name") ?? "");
      const feeBasis = String(formData.get("fee_basis") ?? "") || null;
      const feeRate = String(formData.get("fee_rate") ?? "") || null;
      const feeCurrency = String(formData.get("fee_currency") ?? "") || null;
      const feeEffectiveDate = String(formData.get("fee_effective_date") ?? "") || null;
      const feeTerms = String(formData.get("fee_terms") ?? "") || null;
      const created = await createAgencyAdmin(
        { name, feeBasis, feeRate, feeCurrency, feeEffectiveDate, feeTerms },
        uiActor(user.id),
      );
      revalidatePath("/settings/agencies");
      return { success: `Created agency "${created.name}".` };
    } catch (err) {
      return handleError(err);
    }
  });
}

export async function updateAgencyAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withRequestScope(async () => {
    const user = await requireUser("settings.manage");
    try {
      const agencyId = String(formData.get("agency_id") ?? "");
      const name = String(formData.get("name") ?? "");
      const feeBasis = String(formData.get("fee_basis") ?? "") || null;
      const feeRate = String(formData.get("fee_rate") ?? "") || null;
      const feeCurrency = String(formData.get("fee_currency") ?? "") || null;
      const feeEffectiveDate = String(formData.get("fee_effective_date") ?? "") || null;
      const feeTerms = String(formData.get("fee_terms") ?? "") || null;
      await updateAgencyAdmin(
        agencyId,
        { name, feeBasis, feeRate, feeCurrency, feeEffectiveDate, feeTerms },
        uiActor(user.id),
      );
      revalidatePath("/settings/agencies");
      return { success: "Agency updated." };
    } catch (err) {
      return handleError(err);
    }
  });
}

export async function toggleAgencyActiveAction(formData: FormData): Promise<void> {
  return withRequestScope(async () => {
    const user = await requireUser("settings.manage");
    const agencyId = String(formData.get("agency_id") ?? "");
    const active = formData.get("active") === "true";
    await updateAgencyAdmin(agencyId, { active }, uiActor(user.id));
    revalidatePath("/settings/agencies");
  });
}

export async function assignJobAction(formData: FormData): Promise<void> {
  return withRequestScope(async () => {
    const user = await requireUser("settings.manage");
    const agencyId = String(formData.get("agency_id") ?? "");
    const jobId = String(formData.get("job_id") ?? "");
    await assignAgencyJobAdmin(agencyId, jobId, uiActor(user.id));
    revalidatePath("/settings/agencies");
  });
}

export async function revokeJobAction(formData: FormData): Promise<void> {
  return withRequestScope(async () => {
    const user = await requireUser("settings.manage");
    const agencyId = String(formData.get("agency_id") ?? "");
    const jobId = String(formData.get("job_id") ?? "");
    await revokeAgencyJobAdmin(agencyId, jobId, uiActor(user.id));
    revalidatePath("/settings/agencies");
  });
}

export async function inviteRecruiterAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withRequestScope(async () => {
    const user = await requireUser("settings.manage");
    try {
      const agencyId = String(formData.get("agency_id") ?? "");
      const email = String(formData.get("email") ?? "");
      const name = String(formData.get("name") ?? "") || null;
      const res = await inviteAgencyRecruiterAdmin(agencyId, { email, name }, uiActor(user.id));
      revalidatePath("/settings/agencies");
      return {
        success: "Invite created. Share this single-use link with the recruiter (it will not be shown again).",
        invitePath: res.invite_path,
      };
    } catch (err) {
      return handleError(err);
    }
  });
}

export async function revokeInviteAction(formData: FormData): Promise<void> {
  return withRequestScope(async () => {
    const user = await requireUser("settings.manage");
    const agencyId = String(formData.get("agency_id") ?? "");
    const inviteId = String(formData.get("invite_id") ?? "");
    await revokeAgencyInviteAdmin(agencyId, inviteId, uiActor(user.id));
    revalidatePath("/settings/agencies");
  });
}

export async function toggleRecruiterActiveAction(formData: FormData): Promise<void> {
  return withRequestScope(async () => {
    const user = await requireUser("settings.manage");
    const agencyId = String(formData.get("agency_id") ?? "");
    const recruiterId = String(formData.get("recruiter_id") ?? "");
    const active = formData.get("active") === "true";
    await setAgencyRecruiterActiveAdmin(agencyId, recruiterId, active, uiActor(user.id));
    revalidatePath("/settings/agencies");
  });
}

export async function createAgencyKeyAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return withRequestScope(async () => {
    const user = await requireUser("settings.manage");
    try {
      const agencyId = String(formData.get("agency_id") ?? "");
      const recruiterId = String(formData.get("recruiter_id") ?? "");
      const name = String(formData.get("name") ?? "");
      const rawDays = String(formData.get("expires_in_days") ?? "").trim();
      const expiresInDays = rawDays ? Number(rawDays) : null;
      const res = await createAgencyApiKeyAdmin(agencyId, recruiterId, { name, expiresInDays }, uiActor(user.id));
      revalidatePath("/settings/agencies");
      return {
        success: `Created key "${res.name}". Copy it now — it will not be shown again.`,
        apiKey: res.key,
      };
    } catch (err) {
      return handleError(err);
    }
  });
}

export async function revokeAgencyKeyAction(formData: FormData): Promise<void> {
  return withRequestScope(async () => {
    const user = await requireUser("settings.manage");
    const agencyId = String(formData.get("agency_id") ?? "");
    const recruiterId = String(formData.get("recruiter_id") ?? "");
    const keyId = String(formData.get("key_id") ?? "");
    await revokeAgencyApiKeyAdmin(agencyId, recruiterId, keyId, uiActor(user.id));
    revalidatePath("/settings/agencies");
  });
}
