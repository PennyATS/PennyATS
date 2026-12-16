"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { FormState } from "@/components/form";
import { requireUser } from "@/lib/auth";
import { DEMO_BLOCKED, isDemoMode } from "@/lib/demo";
import { readRoleInput } from "@/lib/role-rules";
import { createRole, deleteRole, updateRole } from "@/lib/roles";
import { isUuid } from "@/lib/validation";
import { withRequestScope } from "@/lib/db-context";

function inputFrom(form: FormData) {
  return readRoleInput({ name: form.get("name"), description: form.get("description"), permissions: form.getAll("permissions") });
}

export async function createRoleAction(clonedFrom: string | null, _: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireUser("roles.manage");
    if (isDemoMode()) return { error: DEMO_BLOCKED };
    const input = inputFrom(form);
    if (!input.ok) return { error: input.error };
    const result = await createRole(user, input.value, clonedFrom ?? undefined);
    if (!result.ok) return { error: result.error };
    revalidatePath("/settings/roles");
    redirect(`/settings/roles/${result.id}?created=1`);
  });
}

export async function updateRoleAction(id: string, _: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireUser("roles.manage");
    if (isDemoMode()) return { error: DEMO_BLOCKED };
    if (!isUuid(id)) return { error: "Role not found." };
    const input = inputFrom(form);
    if (!input.ok) return { error: input.error };
    const result = await updateRole(user, id, input.value);
    if (!result.ok) return { error: result.error };
    revalidatePath("/settings/roles");
    revalidatePath(`/settings/roles/${id}`);
    return { message: "Saved. Everyone in this role has the new access on their next page load." };
  });
}

export async function deleteRoleAction(id: string, _: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const user = await requireUser("roles.manage");
    if (isDemoMode()) return { error: DEMO_BLOCKED };
    const moveTo = String(form.get("moveTo") ?? "");
    if (!isUuid(id) || !isUuid(moveTo)) return { error: "Pick a role for its members." };
    if (form.get("confirm") !== "on") return { error: "Confirm that you want to delete this role." };
    const result = await deleteRole(user, id, moveTo);
    if (!result.ok) return { error: result.error };
    revalidatePath("/settings/roles");
    redirect(`/settings/roles?deleted=${result.moved}`);
  });
}
