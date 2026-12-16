"use server";

import { redirect } from "next/navigation";
import type { FormState } from "@/components/form";
import { requireUser } from "@/lib/auth";
import { mergeCandidates } from "@/lib/candidate-merge";
import { MERGE_FIELDS, type FieldChoices, type Side } from "@/lib/candidate-merge-rules";
import { isUuid } from "@/lib/validation";
import { withRequestScope } from "@/lib/db-context";

const side = (v: FormDataEntryValue | null): Side | undefined => (v === "keep" || v === "merge" ? v : undefined);

export async function mergeCandidatesAction(keepId: string, mergeId: string, _: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireUser("candidates.edit");
    if (form.get("confirm") !== "on") return { error: "Tick the box to confirm. Merging cannot be undone." };
    const fields: FieldChoices = {};
    for (const f of MERGE_FIELDS) {
      const s = side(form.get(`f_${f}`));
      if (s) fields[f] = s;
    }
    const winners: Record<string, Side> = {};
    for (const [key, value] of form.entries()) {
      if (!key.startsWith("w_")) continue;
      const jobId = key.slice(2);
      const s = side(value);
      if (isUuid(jobId) && s) winners[jobId] = s;
    }
    const result = await mergeCandidates(user, { keepId, mergeId, fields, winners });
    if (!result.ok) return { error: result.error };
    redirect(`/candidates/${result.survivorId}?merged=1`);
  });
}
