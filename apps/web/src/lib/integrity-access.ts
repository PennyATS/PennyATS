import { ROLE_PRESETS, type Permission, type Role } from "./permissions";

/*
 * Which roles see and review integrity observations (#216). The role presets set the defaults;
 * a workspace can change them on Settings > Integrity (`integrity.configure`), stored under
 * `integrity_access`. Pure, so `auth.ts`, the API key lookup, and tests share one rule.
 *
 * - Admin and Head of Talent always keep view, review, and configure, so nobody can lock the
 *   workspace out of its own settings.
 * - Executive is not offered: it has no access to individual candidate records.
 * - Review needs view. Configure is never changed here.
 * - Seeing an observation still needs seeing the candidate, so a role scoped to its hiring teams
 *   (Hiring Manager, Interviewer) only sees observations on those jobs' candidates.
 */

export const INTEGRITY_ACCESS_SETTINGS_KEY = "integrity_access";
export const INTEGRITY_ACCESS_FIXED: readonly Role[] = ["admin", "head_of_talent"];
export const INTEGRITY_ACCESS_ROLES: readonly Role[] = ["ta_manager", "recruiter", "coordinator", "hiring_manager", "interviewer"];

export type IntegrityRoleAccess = { view: boolean; review: boolean };
export type IntegrityAccess = Record<(typeof INTEGRITY_ACCESS_ROLES)[number], IntegrityRoleAccess>;

const has = (role: Role, p: Permission) => ROLE_PRESETS[role].permissions.includes(p);

export function defaultIntegrityAccess(): IntegrityAccess {
  return Object.fromEntries(
    INTEGRITY_ACCESS_ROLES.map((role) => [role, { view: has(role, "integrity.view"), review: has(role, "integrity.review") }]),
  ) as IntegrityAccess;
}

/** A stored value, cleaned: unknown roles and non-boolean values fall back to the defaults; review implies view. */
export function readIntegrityAccess(value: unknown): IntegrityAccess {
  const out = defaultIntegrityAccess();
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const role of INTEGRITY_ACCESS_ROLES) {
    const raw = (value as Record<string, unknown>)[role];
    if (!raw || typeof raw !== "object") continue;
    const v = raw as Record<string, unknown>;
    if (typeof v.view === "boolean") out[role].view = v.view;
    if (typeof v.review === "boolean") out[role].review = v.review;
    if (out[role].review) out[role].view = true;
  }
  return out;
}

/** A role's permissions with the workspace's integrity access applied. */
export function applyIntegrityAccess(role: Role, permissions: readonly Permission[], access: IntegrityAccess | null): readonly Permission[] {
  if (!access || !(INTEGRITY_ACCESS_ROLES as readonly Role[]).includes(role)) return permissions;
  const a = access[role as keyof IntegrityAccess];
  const rest = permissions.filter((p) => p !== "integrity.view" && p !== "integrity.review");
  return [...rest, ...(a.view ? (["integrity.view"] as const) : []), ...(a.review ? (["integrity.review"] as const) : [])];
}

/** Form field names for the settings page. */
export const accessField = (role: Role, kind: "view" | "review") => `access.${role}.${kind}`;

export function parseIntegrityAccessForm(get: (name: string) => string | null): IntegrityAccess {
  const value: Record<string, IntegrityRoleAccess> = {};
  for (const role of INTEGRITY_ACCESS_ROLES) value[role] = { view: get(accessField(role, "view")) === "on", review: get(accessField(role, "review")) === "on" };
  return readIntegrityAccess(value);
}
