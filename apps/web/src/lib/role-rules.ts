import { applyIntegrityAccess, type IntegrityAccess } from "./integrity-access";
import { can, isPermission, isRole, PERMISSION_GROUPS, PERMISSIONS, ROLE_PRESETS, type Actor, type Permission } from "./permissions";

/*
 * Custom roles (#99). Pure rules shared by sign-in, the API key lookup, the users page, and the
 * roles editor, so they cannot disagree. A role is a row in `roles`:
 *
 * - System presets (`is_system`): permissions come from `ROLE_PRESETS` in code, so upgrades can
 *   improve them, plus the workspace's integrity access (#216). They cannot be edited or deleted,
 *   only cloned.
 * - Custom roles: permissions are the row's own list. Unknown names are ignored, never guessed.
 */

export type RoleRow = { key: string; isSystem: boolean; permissions: readonly string[] | null };

/** The permissions a role grants. A system row with an unknown key grants nothing. */
export function effectivePermissions(row: RoleRow, integrityAccess: IntegrityAccess | null): readonly Permission[] {
  if (row.isSystem) return isRole(row.key) ? applyIntegrityAccess(row.key, ROLE_PRESETS[row.key].permissions, integrityAccess) : [];
  return sortPermissions((row.permissions ?? []).filter(isPermission));
}

/** Catalog order, duplicates removed, so stored lists and audit diffs are stable. */
export function sortPermissions(list: readonly string[]): Permission[] {
  const set = new Set(list);
  return PERMISSIONS.filter((p) => set.has(p));
}

export const CUSTOM_ROLE_PREFIX = "custom_";
export const ROLE_NAME_MAX = 60;
export const ROLE_DESCRIPTION_MAX = 300;

export type RoleInput = { name: string; description: string; permissions: Permission[] };

/** Clean an editor submission. Errors are plain sentences for the form. */
export function readRoleInput(input: { name: unknown; description: unknown; permissions: unknown }): { ok: true; value: RoleInput } | { ok: false; error: string } {
  const name = typeof input.name === "string" ? input.name.trim().replace(/\s+/g, " ") : "";
  const description = typeof input.description === "string" ? input.description.trim() : "";
  if (!name) return { ok: false, error: "Give the role a name." };
  if (name.length > ROLE_NAME_MAX) return { ok: false, error: `Keep the name under ${ROLE_NAME_MAX} characters.` };
  if (description.length > ROLE_DESCRIPTION_MAX) return { ok: false, error: `Keep the description under ${ROLE_DESCRIPTION_MAX} characters.` };
  const raw = Array.isArray(input.permissions) ? input.permissions : [];
  if (raw.some((p) => !isPermission(p))) return { ok: false, error: "Unknown permission." };
  const permissions = sortPermissions(raw as string[]);
  // Reviewing and other actions without seeing make no sense; keep the base permission with them.
  for (const [needs, base] of PERMISSION_REQUIRES) {
    if (permissions.includes(needs) && !permissions.includes(base)) return { ok: false, error: `"${PERMISSION_INFO[needs].label}" needs "${PERMISSION_INFO[base].label}".` };
  }
  return { ok: true, value: { name, description, permissions } };
}

/** A permission that only makes sense with another one. */
export const PERMISSION_REQUIRES: readonly [Permission, Permission][] = [
  ["jobs.view_all", "jobs.view"],
  ["candidates.view_all", "candidates.view"],
  ["integrity.review", "integrity.view"],
  ["onboarding.manage_hires", "onboarding.view"],
  ["users.manage", "users.invite"],
];

/** Permissions in `wanted` the actor does not have: nobody can hand out more access than they hold. */
export function permissionsBeyond(actor: Actor, wanted: readonly Permission[]): Permission[] {
  return wanted.filter((p) => !can(actor, p));
}

/**
 * Who may give a role to someone. Managing roles allows any role; inviting allows only roles
 * with no permission the inviter lacks.
 */
export function canAssignRolePermissions(actor: Actor, rolePermissions: readonly Permission[]): boolean {
  if (can(actor, "roles.manage")) return true;
  if (!can(actor, "users.invite")) return false;
  return permissionsBeyond(actor, rolePermissions).length === 0;
}

/** Keep at least one active person who can manage roles, through any change of role, status, or role permissions. */
export function removesLastRoleManager(input: {
  currentManages: boolean;
  currentActive: boolean;
  nextManages: boolean;
  nextActive: boolean;
  /** Active people who can manage roles now, counting this one. */
  activeManagerCount: number;
}): boolean {
  const losing = input.currentManages && input.currentActive && (!input.nextManages || !input.nextActive);
  return losing && input.activeManagerCount <= 1;
}

/** Editing a role's permissions: would every active holder of `roles.manage` lose it? */
export function roleEditRemovesLastManager(input: { managesBefore: boolean; managesAfter: boolean; activeMembers: number; activeManagersElsewhere: number }): boolean {
  return input.managesBefore && !input.managesAfter && input.activeMembers > 0 && input.activeManagersElsewhere === 0;
}

/** Plain-language label and help for every permission, for the editor and the preview. */
export const PERMISSION_INFO: Record<Permission, { label: string; help: string }> = {
  "jobs.view": { label: "See jobs", help: "Jobs they are on the hiring team for." },
  "jobs.view_all": { label: "See every job", help: "Every job, not just their own (confidential jobs need the next permission)." },
  "jobs.create": { label: "Create jobs", help: "Open new jobs." },
  "jobs.edit": { label: "Edit jobs", help: "Change a job's details, stages, and hiring team." },
  "jobs.view_confidential": { label: "See confidential jobs", help: "Jobs marked confidential, even when not on their team." },
  "jobs.view_compensation": { label: "See pay", help: "Compensation on jobs and offers." },
  "jobs.edit_compensation": { label: "Edit pay", help: "Change compensation on jobs." },
  "candidates.view": { label: "See candidates", help: "Candidates on the jobs they can see." },
  "candidates.view_all": { label: "See every candidate", help: "Every candidate, including people not on any of their jobs." },
  "candidates.create": { label: "Add candidates", help: "Add people by hand or import them." },
  "candidates.edit": { label: "Edit candidates", help: "Change contact details, tags, and resumes." },
  "applications.view": { label: "See applications", help: "Where candidates are in each job's pipeline." },
  "applications.move": { label: "Move candidates", help: "Move candidates between stages." },
  "applications.reject": { label: "Reject candidates", help: "Reject or withdraw applications." },
  "applications.hire": { label: "Hire candidates", help: "Mark applications as hired." },
  "notes.view": { label: "Read notes", help: "Notes on candidates they can see." },
  "notes.write": { label: "Write notes", help: "Add notes to candidates." },
  "notes.phone_screen.read": { label: "Read phone screen notes", help: "The structured notes from phone screens." },
  "notes.phone_screen.write": { label: "Write phone screen notes", help: "Fill in phone screen notes." },
  "scorecards.view": { label: "See scorecards", help: "Their own, and others' once they have submitted theirs." },
  "scorecards.view_all": { label: "See all scorecards", help: "Everyone's scorecards at any time." },
  "scorecards.submit": { label: "Submit scorecards", help: "Give feedback after interviews." },
  "interviews.view": { label: "See interviews", help: "Interviews on the jobs they can see." },
  "interviews.schedule": { label: "Schedule interviews", help: "Book, move, and cancel interviews." },
  "interviews.plan": { label: "Plan interviews", help: "Edit a job's interview plan." },
  "email.send": { label: "Email candidates", help: "Send emails to candidates." },
  "templates.view": { label: "See email templates", help: "Use saved email templates." },
  "templates.manage": { label: "Manage email templates", help: "Create and edit email templates." },
  "reports.view": { label: "See reports", help: "Reports for the jobs they are on." },
  "reports.view_all": { label: "See all reports", help: "Reports across every job." },
  "reports.export": { label: "Export reports", help: "Download reports as CSV." },
  "dashboards.executive": { label: "Executive dashboard", help: "The executive summary dashboard." },
  "privacy.export": { label: "Export a person's data", help: "Answer data access requests." },
  "privacy.delete": { label: "Delete people permanently", help: "Erase candidates and run retention." },
  "integrity.view": { label: "See integrity observations", help: "On candidates they can see." },
  "integrity.review": { label: "Review integrity observations", help: "Mark observations reviewed, resolved, or dismissed, and recheck." },
  "integrity.configure": { label: "Configure integrity checks", help: "Change which checks run and who sees them." },
  "onboarding.view": { label: "See hires", help: "Hire records and start dates on the jobs they can see." },
  "onboarding.manage_hires": { label: "Manage hires", help: "Fill in hire details, confirm Day 1, cancel and reopen a hire." },
  "onboarding.complete_own_tasks": { label: "Complete own onboarding tasks", help: "See and complete onboarding tasks assigned to them. Everyone signed in has this." },
  "users.invite": { label: "Invite people", help: "Invite people to roles with no more access than their own." },
  "users.manage": { label: "Manage users", help: "Change anyone's role, deactivate accounts, and reset passwords." },
  "roles.manage": { label: "Manage roles", help: "Create, edit, and delete custom roles." },
  "settings.manage": { label: "Workspace settings", help: "Email, AI, branding, privacy, and API settings." },
  "audit.view": { label: "Audit log", help: "Read the audit log." },
};

export const PERMISSION_GROUP_LIST = Object.entries(PERMISSION_GROUPS) as [string, readonly Permission[]][];

/** "What can this role see", as short sentences, for the preview before saving. */
export function describeAccess(perms: readonly Permission[]): string[] {
  const has = (p: Permission) => perms.includes(p);
  const lines: string[] = [];
  if (!has("jobs.view") && !has("candidates.view") && !has("reports.view")) lines.push("No jobs or candidates.");
  else {
    const scope = has("jobs.view_all")
      ? has("jobs.view_confidential")
        ? "every job, including confidential ones"
        : "every job except confidential ones they are not on"
      : "only the jobs they are on the hiring team for";
    lines.push(`Jobs: ${scope}.`);
    if (has("candidates.view")) lines.push(has("candidates.view_all") ? "Candidates: everyone in the workspace." : "Candidates: only people on the jobs they can see.");
    else lines.push("Candidates: no individual candidate records.");
  }
  const actions = (["applications.move", "applications.reject", "applications.hire", "candidates.create", "jobs.create", "email.send", "interviews.schedule"] as const)
    .filter(has)
    .map((p) => PERMISSION_INFO[p].label.toLowerCase());
  if (actions.length) lines.push(`Can ${listPhrase(actions)}.`);
  if (has("scorecards.view_all")) lines.push("Sees every scorecard at any time.");
  else if (has("scorecards.view")) lines.push("Sees other scorecards only after submitting their own.");
  if (has("jobs.view_compensation")) lines.push("Sees pay.");
  if (has("integrity.view")) lines.push(has("integrity.review") ? "Sees and reviews integrity observations." : "Sees integrity observations, read only.");
  const admin = (["users.invite", "users.manage", "roles.manage", "settings.manage", "audit.view", "privacy.delete"] as const).filter(has).map((p) => PERMISSION_INFO[p].label.toLowerCase());
  if (admin.length) lines.push(`Administration: ${listPhrase(admin)}.`);
  return lines;
}

function listPhrase(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}
