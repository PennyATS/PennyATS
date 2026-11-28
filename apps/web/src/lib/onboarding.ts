import { eq } from "drizzle-orm";
import { userOnboarding } from "@pennyats/db";
import { db } from "./db";

export type OnboardingRow = {
  tourSeenAt: Date | null;
  checklistDismissedAt: Date | null;
};

const EMPTY: OnboardingRow = { tourSeenAt: null, checklistDismissedAt: null };

export async function getOnboarding(userId: string): Promise<OnboardingRow> {
  const [row] = await db()
    .select({
      tourSeenAt: userOnboarding.tourSeenAt,
      checklistDismissedAt: userOnboarding.checklistDismissedAt,
    })
    .from(userOnboarding)
    .where(eq(userOnboarding.userId, userId));
  return row ?? EMPTY;
}

async function upsert(
  userId: string,
  patch: { tourSeenAt?: Date | null; checklistDismissedAt?: Date | null },
): Promise<void> {
  const current = await getOnboarding(userId);
  const tourSeenAt = patch.tourSeenAt !== undefined ? patch.tourSeenAt : current.tourSeenAt;
  const checklistDismissedAt =
    patch.checklistDismissedAt !== undefined ? patch.checklistDismissedAt : current.checklistDismissedAt;
  const updatedAt = new Date();
  await db()
    .insert(userOnboarding)
    .values({ userId, tourSeenAt, checklistDismissedAt, updatedAt })
    .onConflictDoUpdate({
      target: userOnboarding.userId,
      set: { tourSeenAt, checklistDismissedAt, updatedAt },
    });
}

/** Record that the user finished or skipped the tour. */
export async function markTourSeen(userId: string): Promise<void> {
  await upsert(userId, { tourSeenAt: new Date() });
}

/** Clear tourSeenAt so the next page load can auto-start (replay). Prefer ?tour=1 for one-shot replay. */
export async function clearTourSeen(userId: string): Promise<void> {
  await upsert(userId, { tourSeenAt: null });
}

export async function setChecklistDismissed(userId: string, dismissed: boolean): Promise<void> {
  await upsert(userId, { checklistDismissedAt: dismissed ? new Date() : null });
}
