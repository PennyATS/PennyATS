"use server";

import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { jobs } from "@pennyats/db";
import { revalidatePath } from "next/cache";
import type { FormState } from "@/components/form";
import { requireJobAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { validateQuestions } from "@/lib/application-question-rules";
import { isUuid } from "@/lib/validation";
import { withRequestScope } from "@/lib/db-context";

export async function saveQuestionsAction(jobId: string, version: string, _: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    await requireJobAccess("jobs.edit", jobId);
    let input: unknown;
    const sourceId = form.get("sourceJobId");
    if (typeof sourceId === "string" && sourceId) {
      if (!isUuid(sourceId)) return { error: "Choose a job to copy from." };
      await requireJobAccess("jobs.view", sourceId);
      const [source] = await db().select({ questions: jobs.applicationQuestions }).from(jobs).where(eq(jobs.id, sourceId));
      if (!source) return { error: "That job is no longer available." };
      input = source.questions.map((q) => ({ ...q, id: randomUUID() }));
    } else {
      const raw = form.get("questions");
      if (typeof raw !== "string" || raw.length > 160000) return { error: "Question settings are too large." };
      try { input = JSON.parse(raw); } catch { return { error: "Check the question settings." }; }
    }
    const parsed = validateQuestions(input);
    if (parsed.error) return { error: parsed.error };
    const updated = await db().update(jobs).set({ applicationQuestions: parsed.questions, updatedAt: new Date() })
      .where(and(eq(jobs.id, jobId), sql`date_trunc('milliseconds', ${jobs.updatedAt}) = ${version}::timestamptz`)).returning({ id: jobs.id });
    if (!updated.length) return { error: "This job changed while you were editing. Reload before saving questions." };
    revalidatePath(`/jobs/${jobId}/edit`);
    revalidatePath("/careers", "layout");
    return { message: sourceId ? "Questions copied. Review them before sharing the job." : "Questions saved." };
  });
}
