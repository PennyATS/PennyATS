"use server";

import { and, asc, count, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { applications, jobTeam, jobs, stages, users } from "@pennyats/db";
import type { FormState } from "@/components/form";
import { requireJobAccess, requireUser, requireApplicationAccess } from "@/lib/auth";
import { can, isTeamRole } from "@/lib/permissions";
import { logAudit } from "@/lib/privacy";
import { db } from "@/lib/db";
import { aiErrorMessage, allowAiCall, getAiFor } from "@/lib/ai";
import { jobDescriptionPrompt } from "@/lib/ai-rules";
import { moveStage } from "@/lib/pipeline";
import { MAX_ATTRIBUTES, parseAttributes } from "@/lib/scorecards";
import { field, isUuid } from "@/lib/validation";
import { addPeopleToTeam, appendStage, checkPeople, createJob } from "@/lib/jobs";
import { parseJobDetails } from "@/lib/job-fields";
import { withRequestScope } from "@/lib/db-context";

const STATUSES = ["draft", "open", "closed"] as const;
type JobStatus = (typeof STATUSES)[number];

/** Compensation fields, which need jobs.edit_compensation to change (#97). */
const PAY_FIELDS = ["compCurrency", "compPeriod", "compMin", "compMid", "compMax", "compPublic", "equityNote"] as const;

function stripPay(value: Partial<Record<(typeof PAY_FIELDS)[number], unknown>>) {
  for (const key of PAY_FIELDS) delete value[key];
}

function parseJob(form: FormData) {
  const title = field(form, "title", 200);
  const status = form.get("status");
  const headcountInput = form.get("headcount");
  const headcountText = typeof headcountInput === "string" ? headcountInput.trim() : "";
  const headcount = headcountText ? Number(headcountText) : null;
  if (!title) return { error: "Title is required." } as const;
  if (!STATUSES.includes(status as JobStatus)) return { error: "Pick a status." } as const;
  if (headcountText && (!/^(0|[1-9]\d{0,4})$/.test(headcountText) || headcount === null || headcount > 10000))
    return { error: "Headcount must be a whole number from 0 to 10,000." } as const;
  const details = parseJobDetails((name, max) => field(form, name, max), (name) => form.get(name) === "on");
  if ("error" in details) return { error: details.error } as const;
  return {
    value: {
      ...details.value,
      title,
      status: status as JobStatus,
      department: field(form, "department", 200),
      team: field(form, "team", 200),
      location: field(form, "location", 200),
      region: field(form, "region", 200),
      headcount,
      description: field(form, "description", 20_000),
    },
  } as const;
}

export async function createJobAction(_: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireUser("jobs.create");
    const parsed = parseJob(form);
    if ("error" in parsed) return { error: parsed.error };
    if (!can(user, "jobs.edit_compensation")) stripPay(parsed.value);
    const peopleError = await checkPeople(parsed.value);
    if (peopleError) return { error: peopleError };

    const jobId = await createJob(parsed.value, user.id);
    redirect(`/jobs/${jobId}`);
  });
}

export async function updateJobAction(jobId: string, _: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireJobAccess("jobs.edit", jobId);
    const parsed = parseJob(form);
    if ("error" in parsed) return { error: parsed.error };
    // People who may edit a job but not its pay (Hiring Manager) leave compensation as it was.
    if (!can(user, "jobs.edit_compensation", { jobId })) stripPay(parsed.value);
    const peopleError = await checkPeople(parsed.value);
    if (peopleError) return { error: peopleError };
    const [before] = await db()
      .select({ confidential: jobs.confidential })
      .from(jobs)
      .where(eq(jobs.id, jobId));
    // The slug stays the same on edit so careers page links keep working.
    await db()
      .update(jobs)
      .set({ ...parsed.value, updatedAt: new Date() })
      .where(eq(jobs.id, jobId));
    await addPeopleToTeam(db(), jobId, parsed.value);
    const nextConfidential = Boolean(parsed.value.confidential);
    if (before && Boolean(before.confidential) !== nextConfidential) {
      await logAudit("job_confidentiality_changed", user.id, {
        job_id: jobId,
        before: Boolean(before.confidential),
        after: nextConfidential,
      });
    }
    revalidatePath(`/jobs/${jobId}`);
    return { message: "Saved." };
  });
}

/* ---------- Stages ---------- */

function stagePath(jobId: string) {
  revalidatePath(`/jobs/${jobId}/edit`);
  revalidatePath(`/jobs/${jobId}`);
}

export async function addStageAction(jobId: string, form: FormData): Promise<void> {
  return withRequestScope(async () => {
    await requireJobAccess("jobs.edit", jobId);
    const name = field(form, "name", 100);
    if (!name) return;
    await appendStage(jobId, name);
    stagePath(jobId);
  });
}

export async function renameStageAction(jobId: string, stageId: string, form: FormData): Promise<void> {
  return withRequestScope(async () => {
    await requireJobAccess("jobs.edit", jobId);
    const name = field(form, "name", 100);
    if (!name) return;
    await db()
      .update(stages)
      .set({ name })
      .where(and(eq(stages.id, stageId), eq(stages.jobId, jobId)));
    stagePath(jobId);
  });
}

/** Swap a stage with its neighbour above (-1) or below (+1). */
export async function moveStageAction(jobId: string, stageId: string, direction: -1 | 1): Promise<void> {
  return withRequestScope(async () => {
    await requireJobAccess("jobs.edit", jobId);
    // Server Action arguments come from the client: only ever step one place up or down.
    if (direction !== -1 && direction !== 1) return;
    await db().transaction(async (tx) => {
      const list = await tx
        .select()
        .from(stages)
        .where(eq(stages.jobId, jobId))
        .orderBy(asc(stages.position));
      const i = list.findIndex((s) => s.id === stageId);
      const j = direction === 1 ? i + 1 : i - 1;
      if (i < 0 || j < 0 || j >= list.length) return;
      // Rewrite positions as 0..n-1 so gaps left by deletes don't matter.
      [list[i], list[j]] = [list[j], list[i]];
      for (const [position, stage] of list.entries()) {
        await tx.update(stages).set({ position }).where(eq(stages.id, stage.id));
      }
    });
    stagePath(jobId);
  });
}

/** Only empty stages can be deleted, so no application loses its place. */
export async function deleteStageAction(jobId: string, stageId: string): Promise<void> {
  return withRequestScope(async () => {
    await requireJobAccess("jobs.edit", jobId);
    const [{ n }] = await db()
      .select({ n: count() })
      .from(applications)
      .where(eq(applications.stageId, stageId));
    if (n > 0) return;
    await db()
      .delete(stages)
      .where(and(eq(stages.id, stageId), eq(stages.jobId, jobId)));
    stagePath(jobId);
  });
}

/* ---------- Hiring team ---------- */

export async function addTeamMemberAction(jobId: string, form: FormData): Promise<void> {
  return withRequestScope(async () => {
    const actor = await requireJobAccess("jobs.edit", jobId);
    const userId = field(form, "userId", 64);
    const teamRole = form.get("teamRole");
    if (!userId || !isUuid(userId)) return;
    const [exists] = await db().select({ id: users.id }).from(users).where(eq(users.id, userId));
    if (!exists) return;
    const resolvedRole = isTeamRole(teamRole) ? teamRole : "interviewer";
    const inserted = await db()
      .insert(jobTeam)
      .values({ jobId, userId, teamRole: resolvedRole })
      .onConflictDoNothing()
      .returning({ userId: jobTeam.userId });
    if (inserted.length > 0) {
      await logAudit("team_role_changed", actor.id, { job_id: jobId, user_id: userId, team_role: resolvedRole });
    }
    stagePath(jobId);
  });
}

/** Change someone's role on this job's hiring team. Takes effect on their next request. */
export async function setTeamRoleAction(jobId: string, userId: string, form: FormData): Promise<void> {
  return withRequestScope(async () => {
    const user = await requireJobAccess("jobs.edit", jobId);
    const teamRole = form.get("teamRole");
    if (!isUuid(userId) || !isTeamRole(teamRole)) return;
    await db().update(jobTeam).set({ teamRole }).where(and(eq(jobTeam.jobId, jobId), eq(jobTeam.userId, userId)));
    await logAudit("team_role_changed", user.id, { job_id: jobId, user_id: userId, team_role: teamRole });
    stagePath(jobId);
  });
}

export async function removeTeamMemberAction(jobId: string, userId: string): Promise<void> {
  return withRequestScope(async () => {
    const actor = await requireJobAccess("jobs.edit", jobId);
    if (!isUuid(userId)) return;
    const removed = await db()
      .delete(jobTeam)
      .where(and(eq(jobTeam.jobId, jobId), eq(jobTeam.userId, userId)))
      .returning({ userId: jobTeam.userId });
    if (removed.length > 0) {
      await logAudit("team_role_changed", actor.id, { job_id: jobId, user_id: userId, team_role: "removed" });
    }
    stagePath(jobId);
  });
}

/* ---------- Pipeline board ---------- */

/** Called by the kanban board when a card is dropped or moved with the arrow buttons. */
export async function moveCardAction(applicationId: string, stageId: string): Promise<{ ok: boolean }> {
  return withRequestScope(async () => {
    const user = await requireApplicationAccess("applications.move", applicationId);
    const moved = await moveStage(user, applicationId, stageId);
    if (!moved) return { ok: false };
    revalidatePath(`/jobs/${moved.jobId}`);
    revalidatePath(`/candidates/${moved.candidateId}`);
    return { ok: true };
  });
}

/* ---------- Scorecard attributes ---------- */

export async function updateAttributesAction(jobId: string, _: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    await requireJobAccess("jobs.edit", jobId);
    const raw = form.get("attributes");
    const attributes = parseAttributes(typeof raw === "string" ? raw : "");
    // Existing scorecards keep their ratings under the old names, so renaming here is safe.
    await db().update(jobs).set({ scorecardAttributes: attributes, updatedAt: new Date() }).where(eq(jobs.id, jobId));
    revalidatePath(`/jobs/${jobId}/edit`);
    return { message: attributes.length ? "Saved." : "Saved. Scorecards will only ask for a recommendation." };
  });
}

/* ---------- AI: draft a job description ---------- */

export async function draftDescriptionAction(input: {
  title: string;
  department: string;
  location: string;
  notes: string;
}): Promise<{ text: string } | { error: string }> {
  return withRequestScope(async () => {
    const user = await requireUser("jobs.edit");
    const ai = await getAiFor("jobDescriptions");
    if (!ai) return { error: "AI job descriptions are turned off." };
    const title = input.title.trim().slice(0, 200);
    if (!title) return { error: "Add a job title first." };
    if (!allowAiCall(user.id)) return { error: "Too many AI requests. Try again in an hour." };

    const clip = (s: string, n: number) => s.trim().slice(0, n) || null;
    try {
      const text = await ai.complete(
        jobDescriptionPrompt({
          title,
          department: clip(input.department, 200),
          location: clip(input.location, 200),
          notes: clip(input.notes, 5000),
        }),
      );
      return { text: text.trim() };
    } catch (err) {
      return { error: aiErrorMessage(err) };
    }
  });
}
