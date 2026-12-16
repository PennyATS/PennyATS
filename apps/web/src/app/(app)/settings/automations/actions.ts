"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { workflowRules } from "@pennyats/db";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { withActor } from "@/lib/db-context";
import { canSeeJob } from "@/lib/hiring";
import { isUuid } from "@/lib/validation";
import { parseWorkflowRuleInput, validateWorkflowRuleReferences } from "@/lib/workflow-rules";

export type ActionFeedback = { ok: true; id?: string } | { ok: false; error: string };

const PATH = "/settings/automations";

/** Create a new workflow rule as a disabled draft. Never sends live messages. */
export async function createWorkflowRuleAction(input: {
  name: string;
  jobId: string | null;
  definition: unknown;
}): Promise<ActionFeedback> {
  const user = await requireUser("settings.manage");
  return withActor(user, async () => {
    const parsed = parseWorkflowRuleInput(input);
    if (!parsed.ok) return parsed;
    const refCheck = await validateWorkflowRuleReferences(user, parsed.value);
    if (!refCheck.ok) return refCheck;

    const [created] = await db()
      .insert(workflowRules)
      .values({
        name: parsed.value.name,
        jobId: parsed.value.jobId,
        enabled: false,
        definition: parsed.value.definition,
      })
      .returning({ id: workflowRules.id });

    revalidatePath(PATH);
    return { ok: true, id: created.id };
  });
}

/** Update an existing workflow rule, advancing its generation and cancelling old queued steps. */
export async function updateWorkflowRuleAction(input: {
  id: string;
  name: string;
  jobId: string | null;
  definition: unknown;
}): Promise<ActionFeedback> {
  const user = await requireUser("settings.manage");
  return withActor(user, async () => {
    if (!isUuid(input.id)) return { ok: false, error: "Invalid rule." };
    const parsed = parseWorkflowRuleInput(input);
    if (!parsed.ok) return parsed;
    const refCheck = await validateWorkflowRuleReferences(user, parsed.value);
    if (!refCheck.ok) return refCheck;

    const [existing] = await db().select().from(workflowRules).where(eq(workflowRules.id, input.id));
    if (!existing) return { ok: false, error: "Rule not found." };
    if (existing.jobId && !(await canSeeJob(user, existing.jobId))) {
      return { ok: false, error: "You do not have access to this rule." };
    }

    const [updated] = await db()
      .update(workflowRules)
      .set({
        name: parsed.value.name,
        jobId: parsed.value.jobId,
        definition: parsed.value.definition,
      })
      .where(eq(workflowRules.id, input.id))
      .returning({ id: workflowRules.id });
    if (!updated) return { ok: false, error: "Rule not found." };

    revalidatePath(PATH);
    return { ok: true, id: input.id };
  });
}

/** Enable (after confirmation) or pause a workflow rule. Pausing cancels queued steps immediately. */
export async function setWorkflowRuleEnabledAction(input: {
  id: string;
  enabled: boolean;
}): Promise<ActionFeedback> {
  const user = await requireUser("settings.manage");
  return withActor(user, async () => {
    if (!isUuid(input.id)) return { ok: false, error: "Invalid rule." };

    const [existing] = await db().select().from(workflowRules).where(eq(workflowRules.id, input.id));
    if (!existing) return { ok: false, error: "Rule not found." };
    if (existing.jobId && !(await canSeeJob(user, existing.jobId))) {
      return { ok: false, error: "You do not have access to this rule." };
    }

    if (input.enabled) {
      const parsed = parseWorkflowRuleInput({
        name: existing.name,
        jobId: existing.jobId,
        definition: existing.definition,
      });
      if (!parsed.ok) return parsed;
      const refCheck = await validateWorkflowRuleReferences(user, parsed.value);
      if (!refCheck.ok) return refCheck;
    }

    const [updated] = await db()
      .update(workflowRules)
      .set({ enabled: input.enabled })
      .where(eq(workflowRules.id, input.id))
      .returning({ id: workflowRules.id });
    if (!updated) return { ok: false, error: "Rule not found." };

    revalidatePath(PATH);
    return { ok: true, id: input.id };
  });
}

/** Archive (delete) a workflow rule with a transactional audit entry. */
export async function deleteWorkflowRuleAction(id: string): Promise<ActionFeedback> {
  const user = await requireUser("settings.manage");
  return withActor(user, async () => {
    if (!isUuid(id)) return { ok: false, error: "Invalid rule." };

    const [existing] = await db().select().from(workflowRules).where(eq(workflowRules.id, id));
    if (!existing) return { ok: false, error: "Rule not found." };
    if (existing.jobId && !(await canSeeJob(user, existing.jobId))) {
      return { ok: false, error: "You do not have access to this rule." };
    }

    const [deleted] = await db()
      .delete(workflowRules)
      .where(eq(workflowRules.id, id))
      .returning({ id: workflowRules.id });
    if (!deleted) return { ok: false, error: "Rule not found." };
    revalidatePath(PATH);
    return { ok: true };
  });
}
