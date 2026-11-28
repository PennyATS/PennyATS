import { count, eq } from "drizzle-orm";
import { candidates, interviewTemplates, invites, jobs, settings, users } from "@pennyats/db";
import { aiStatus } from "./ai";
import { getCompanyName } from "./candidate-email";
import { BRAND } from "./brand";
import { db } from "./db";
import { calendarConnectionState } from "./google-calendar";
import { getOnboarding, setChecklistDismissed } from "./onboarding";
import { smtpConfigured } from "./smtp";
import {
  checklistSteps,
  readChecklistState,
  type ChecklistState,
  type SetupFacts,
} from "./setup-checklist";

const KEY = "setup_checklist";

/** Workspace skips only. Dismissal is per-user via user_onboarding. */
export async function getChecklistState(): Promise<Pick<ChecklistState, "skipped">> {
  const [row] = await db().select().from(settings).where(eq(settings.key, KEY));
  const parsed = readChecklistState(row?.value);
  return { skipped: parsed.skipped };
}

export async function saveChecklistSkips(skipped: ChecklistState["skipped"]): Promise<void> {
  const [row] = await db().select().from(settings).where(eq(settings.key, KEY));
  const previous = readChecklistState(row?.value);
  // Keep legacy dismissed in the settings blob so older rows stay valid; new dismissals use user_onboarding.
  const value = { skipped, dismissed: previous.dismissed };
  await db()
    .insert(settings)
    .values({ key: KEY, value })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
}

/** @deprecated Prefer saveChecklistSkips + setChecklistDismissed. Kept for action compatibility. */
export async function saveChecklistState(value: ChecklistState): Promise<void> {
  await saveChecklistSkips(value.skipped);
}

/** Whether each step is already done, read from the workspace. */
export async function loadSetupFacts(userId: string): Promise<SetupFacts> {
  const [companyName, [jobCount], [openJobCount], [userCount], [inviteCount], [candidateCount], [planCount], calendar] =
    await Promise.all([
      getCompanyName(),
      db().select({ n: count() }).from(jobs),
      db().select({ n: count() }).from(jobs).where(eq(jobs.status, "open")),
      db().select({ n: count() }).from(users),
      db().select({ n: count() }).from(invites),
      db().select({ n: count() }).from(candidates),
      db().select({ n: count() }).from(interviewTemplates),
      calendarConnectionState(userId),
    ]);
  return {
    company: companyName !== BRAND.name,
    job: jobCount.n > 0,
    careers: openJobCount.n > 0,
    email: smtpConfigured(),
    calendar: Boolean(calendar),
    ai: aiStatus() !== null,
    team: userCount.n > 1 || inviteCount.n > 0,
    candidates: candidateCount.n > 0,
    interview_plan: planCount.n > 0,
  };
}

export async function loadChecklist(userId: string) {
  const [facts, skips, onboarding, settingsRow] = await Promise.all([
    loadSetupFacts(userId),
    getChecklistState(),
    getOnboarding(userId),
    db().select().from(settings).where(eq(settings.key, KEY)).then((rows) => rows[0]),
  ]);
  const legacy = readChecklistState(settingsRow?.value);
  // Per-user dismissal wins; fall back to the old workspace flag so already-hidden checklists stay hidden.
  const dismissed = Boolean(onboarding.checklistDismissedAt) || legacy.dismissed;
  const state: ChecklistState = { skipped: skips.skipped, dismissed };
  return { state, steps: checklistSteps(facts, state), onboarding };
}

export async function dismissChecklistForUser(userId: string, dismissed: boolean): Promise<void> {
  await setChecklistDismissed(userId, dismissed);
}
