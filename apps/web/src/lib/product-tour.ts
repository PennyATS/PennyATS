/**
 * Product tour steps (#146). Hand-built (not driver.js): self-hosted apps should not load
 * third-party tour scripts, and we need keyboard focus, Escape, and prefers-reduced-motion
 * under our own control. driver.js is MIT and accessible, but a small React component is enough.
 */

export type TourStep = {
  id: string;
  title: string;
  body: string;
  /** CSS selector for the spotlight target. When missing, the popover is centered. */
  selector?: string;
  /** Navigate here before showing the step (same-origin path). */
  href?: string;
};

/** Full tour for admins and recruiters who manage hiring. */
export const ADMIN_TOUR_STEPS: readonly TourStep[] = [
  {
    id: "welcome",
    title: "Welcome to PennyATS",
    body: "A short tour of the places you will use most. Skip anytime with Escape or the Skip button. You can replay it from Help or Settings.",
  },
  {
    id: "jobs",
    title: "Jobs",
    body: "Every role you hire for lives here. Open a job to see its pipeline board, interview plan, and hiring team.",
    selector: '[data-tour="nav-jobs"]',
    href: "/jobs",
  },
  {
    id: "pipeline",
    title: "Pipeline board",
    body: "Move candidates between stages on the board. Use the Overview for health checks and the Interview plan to define who interviews where.",
    selector: '[data-tour="job-pipeline"]',
    href: "/jobs",
  },
  {
    id: "candidates",
    title: "Candidates",
    body: "Search and filter everyone in the system. Open a profile for notes, interviews, scorecards, and the activity timeline.",
    selector: '[data-tour="nav-candidates"]',
    href: "/candidates",
  },
  {
    id: "reports",
    title: "Reports",
    body: "Funnel, time in stage, sources, and interviewer activity. Charts and CSV downloads use the same numbers.",
    selector: '[data-tour="nav-reports"]',
    href: "/reports",
  },
  {
    id: "settings",
    title: "Settings and checklist",
    body: "Finish email, calendar, and AI under Admin. The setup checklist tracks hiring steps too — create a job, publish careers, invite teammates, import candidates, and plan interviews.",
    selector: '[data-tour="nav-admin"]',
    href: "/settings/setup",
  },
];

/** Shorter tour for interviewers: their jobs and blind scorecards. */
export const INTERVIEWER_TOUR_STEPS: readonly TourStep[] = [
  {
    id: "welcome",
    title: "Welcome",
    body: "You will mainly open jobs you are on and submit scorecards. Feedback stays blind until you submit your own. Skip anytime.",
  },
  {
    id: "jobs",
    title: "Your jobs",
    body: "Open Jobs to see the roles on your hiring team. The board shows who is in each stage.",
    selector: '[data-tour="nav-jobs"]',
    href: "/jobs",
  },
  {
    id: "scorecards",
    title: "Blind scorecards",
    body: "Home lists feedback you owe. Submit a scorecard from a candidate or from Tasks. You cannot see other interviewers' cards on that application until you submit yours.",
    selector: '[data-tour="home-tasks"]',
    href: "/",
  },
];

export type TourVariant = "admin" | "interviewer";

export function tourStepsFor(variant: TourVariant): readonly TourStep[] {
  return variant === "interviewer" ? INTERVIEWER_TOUR_STEPS : ADMIN_TOUR_STEPS;
}

/** Interviewers get the short tour; every other role gets the full walkthrough (#146). */
export function tourVariantForRole(role: string): TourVariant {
  return role === "interviewer" ? "interviewer" : "admin";
}
