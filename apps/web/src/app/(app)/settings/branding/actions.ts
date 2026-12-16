"use server";

import { revalidatePath } from "next/cache";
import type { FormState } from "@/components/form";
import { requireUser } from "@/lib/auth";
import { saveCompanyName } from "@/lib/candidate-email";
import {
  LOGO_MAX_BYTES,
  LOGO_TYPES,
  checkAccentContrast,
  clearCareersLogo,
  getCareersBranding,
  parseAccent,
  replaceCareersLogo,
  saveCareersBranding,
} from "@/lib/careers-branding";
import { extensionOf } from "@/lib/storage";
import { field } from "@/lib/validation";
import { withRequestScope } from "@/lib/db-context";

function refresh() {
  revalidatePath("/settings/branding");
  revalidatePath("/careers");
  revalidatePath("/", "layout");
}

export async function saveBrandingAction(_: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const admin = await requireUser("settings.manage");
    const companyName = field(form, "companyName", 120);
    await saveCompanyName(companyName, admin.id);

    const accent = parseAccent(form.get("accent"));
    if (!accent) return { error: "Pick an accent color as a six-digit hex value, like #176b4d." };
    const contrast = checkAccentContrast(accent);
    if (!contrast.ok) return { error: contrast.message };

    const current = await getCareersBranding();
    await saveCareersBranding({ accent, logoKey: current.logoKey }, admin.id);
    refresh();
    return { message: `Saved. ${contrast.message}` };
  });
}

export async function uploadLogoAction(_: FormState, form: FormData): Promise<FormState> {
  return withRequestScope(async () => {
    const admin = await requireUser("settings.manage");
    const file = form.get("logo");
    if (!(file instanceof File) || file.size === 0) return { error: "Choose a logo image to upload." };
    if (file.size > LOGO_MAX_BYTES) return { error: "Logo must be 512 KB or smaller." };
    const ext = extensionOf(file.name);
    if (!LOGO_TYPES[ext]) return { error: "Logo must be a PNG, JPEG, WebP, or GIF image." };
    const bytes = new Uint8Array(await file.arrayBuffer());
    await replaceCareersLogo(bytes, ext, admin.id);
    refresh();
    return { message: "Logo updated. It appears on the public careers pages." };
  });
}

export async function removeLogoAction(): Promise<void> {
  return withRequestScope(async () => {
    const admin = await requireUser("settings.manage");
    await clearCareersLogo(admin.id);
    refresh();
  });
}
