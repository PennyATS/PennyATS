/**
 * What someone may do to one application, and a plain sentence for what they can't (#105).
 * Each control is checked against the permission its action requires, on that job, so the page
 * never shows a button that would be refused and never hides one that would work.
 */
import { can, type Actor } from "./permissions";

export type ApplicationActions = { move: boolean; reject: boolean; hire: boolean; hint: string | null };

const NAMES = { move: "move", reject: "reject", hire: "hire" } as const;

export function applicationActions(user: Actor, jobId: string): ApplicationActions {
  const allowed = {
    move: can(user, "applications.move", { jobId }),
    reject: can(user, "applications.reject", { jobId }),
    hire: can(user, "applications.hire", { jobId }),
  };
  const missing = (Object.keys(NAMES) as (keyof typeof NAMES)[]).filter((k) => !allowed[k]).map((k) => NAMES[k]);
  let hint: string | null = null;
  if (missing.length === 3) hint = "Your role can't change where this candidate is. Ask the job's recruiter to move, reject, or hire.";
  else if (missing.length) hint = `Your role can't ${joinOr(missing)} candidates on this job. Ask the job's recruiter or hiring manager.`;
  return { ...allowed, hint };
}

function joinOr(words: string[]): string {
  return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}`;
}
