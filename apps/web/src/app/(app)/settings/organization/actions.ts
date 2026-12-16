"use server";

import { revalidatePath } from "next/cache";
import type { FormState } from "@/components/form";
import { requireUser } from "@/lib/auth";
import { DEMO_BLOCKED, isDemoMode } from "@/lib/demo";
import { LIMITS, parseListText, parseReasonText } from "@/lib/org-lists";
import { saveOrgList, type OrgLists } from "@/lib/org-lists-data";
import { withRequestScope } from "@/lib/db-context";

type ListName = "departments" | "locations" | "defaultStages";

const SPEC: Record<ListName, { what: string; maxLength: number; maxItems: number; min?: number }> = {
  departments: { what: "department", maxLength: LIMITS.itemLength, maxItems: LIMITS.items },
  locations: { what: "location", maxLength: LIMITS.itemLength, maxItems: LIMITS.items },
  defaultStages: { what: "stage", maxLength: LIMITS.stageLength, maxItems: LIMITS.stages, min: 1 },
};

async function save<K extends keyof OrgLists>(list: K, value: OrgLists[K]): Promise<FormState> {
  const user = await requireUser("settings.manage");
  if (isDemoMode()) return { error: DEMO_BLOCKED };
  const result = await saveOrgList(user, list, value);
  if (!result.ok) return { error: result.error };
  revalidatePath("/settings/organization");
  return { message: "Saved." };
}

export async function saveReasonsAction(_: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    await requireUser("settings.manage");
    const parsed = parseReasonText(String(form.get("value") ?? ""));
    if (!parsed.ok) return { error: parsed.error };
    return save("rejectionReasons", parsed.value);
  });
}

export async function saveListAction(list: ListName, _: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    await requireUser("settings.manage");
    if (!Object.hasOwn(SPEC, list)) return { error: "Unknown list." };
    const parsed = parseListText(String(form.get("value") ?? ""), SPEC[list]);
    if (!parsed.ok) return { error: parsed.error };
    return save(list, parsed.value);
  });
}
