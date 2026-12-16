"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { homeLayoutFor, isDefaultLayout, parseHomeLayout } from "@/lib/home-layout";
import { setHomeLayout } from "@/lib/onboarding";
import { withRequestScope } from "@/lib/db-context";

export type SaveHomeResult = { ok: true } | { ok: false; error: string };

/**
 * Save the signed-in user's Home layout (#209). Null, or a layout equal to the default, clears
 * the saved row so the user follows the default. Only the caller's own row is ever written.
 */
export async function saveHomeLayoutAction(raw: unknown): Promise<SaveHomeResult> {
  return withRequestScope(async () => {
    const user = await requireUser();
    if (raw === null) {
      await setHomeLayout(user.id, null);
    } else {
      const layout = parseHomeLayout(raw);
      if (!layout) return { ok: false, error: "That layout couldn't be saved. Try again, or reset to the default." };
      await setHomeLayout(user.id, isDefaultLayout(layout, homeLayoutFor(user.permissions)) ? null : layout);
    }
    revalidatePath("/");
    return { ok: true };
  });
}
