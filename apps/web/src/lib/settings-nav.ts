import { can, type Actor, type Permission } from "./permissions";

/*
 * Every settings page in one place (#100), for the hub at /settings, its left rail, and the top
 * nav, so they always agree. `permission` must match the page's own `requireUser(...)` (null for
 * pages every signed-in person may open); `settings-nav.test.ts` checks that against the files,
 * so a link here never leads to a refusal. The pages keep their own checks: this only decides
 * what is shown.
 */

export type SettingsGroup = "Your account" | "People and access" | "Organization" | "Integrations" | "Privacy and security";

export type SettingsPage = {
  href: `/settings/${string}`;
  label: string;
  description: string;
  group: SettingsGroup;
  permission: Permission | null;
};

export const SETTINGS_GROUPS: readonly SettingsGroup[] = ["Your account", "People and access", "Organization", "Integrations", "Privacy and security"];

export const SETTINGS_PAGES: readonly SettingsPage[] = [
  { href: "/settings/profile", label: "Profile", description: "Your name, title, timezone, and email.", group: "Your account", permission: null },
  { href: "/settings/notifications", label: "Notifications", description: "Choose which updates appear in your inbox.", group: "Your account", permission: null },
  { href: "/settings/security", label: "Account security", description: "Password and two-factor authentication.", group: "Your account", permission: null },
  { href: "/settings/sessions", label: "Active sessions", description: "Where you are signed in, and signing out elsewhere.", group: "Your account", permission: null },
  { href: "/settings/calendar", label: "Google Calendar", description: "Connect your calendar for interview scheduling.", group: "Your account", permission: null },
  { href: "/settings/users", label: "Users and invites", description: "People, their roles, and pending invites.", group: "People and access", permission: "users.invite" },
  { href: "/settings/roles", label: "Roles", description: "Preset and custom roles and what each can do.", group: "People and access", permission: "roles.manage" },
  { href: "/settings/agencies", label: "Recruiting agencies", description: "External agency partners, fee terms, job assignments, and recruiter access.", group: "People and access", permission: "settings.manage" },
  { href: "/settings/setup", label: "Setup checklist", description: "The steps to get this workspace ready for hiring.", group: "Organization", permission: "settings.manage" },
  { href: "/settings/organization", label: "Organization", description: "Rejection reasons, default stages, departments, and locations.", group: "Organization", permission: "settings.manage" },
  { href: "/settings/automations", label: "Automations", description: "Workflow rules that run actions automatically on hiring events.", group: "Organization", permission: "settings.manage" },
  { href: "/settings/branding", label: "Careers branding", description: "Company name, logo, and colors on the careers page.", group: "Organization", permission: "settings.manage" },
  { href: "/settings/domain", label: "Domain", description: "Staff and careers addresses, and what your proxy sends.", group: "Organization", permission: "settings.manage" },
  { href: "/settings/email", label: "Email", description: "Outgoing email (SMTP) for candidates and invites.", group: "Integrations", permission: "settings.manage" },
  { href: "/settings/ai", label: "AI", description: "Optional AI features, provider, and redaction.", group: "Integrations", permission: "settings.manage" },
  { href: "/settings/api", label: "API and webhooks", description: "API keys, webhooks, and recent API activity.", group: "Integrations", permission: "settings.manage" },
  { href: "/settings/privacy", label: "Privacy and retention", description: "Privacy notice, data requests, and how long data is kept.", group: "Privacy and security", permission: "audit.view" },
  { href: "/settings/audit", label: "Audit log", description: "Who changed what, and when.", group: "Privacy and security", permission: "audit.view" },
  { href: "/settings/security-policy", label: "Security policy", description: "Password rules, session timeouts, and required two-factor sign-in.", group: "Privacy and security", permission: "settings.manage" },
  { href: "/settings/integrity", label: "Integrity", description: "Which integrity checks run and who sees them.", group: "Privacy and security", permission: "integrity.configure" },
];

/** The settings pages this person can open. */
export function settingsPagesFor(user: Actor): SettingsPage[] {
  return SETTINGS_PAGES.filter((p) => p.permission === null || can(user, p.permission));
}

/** Visible pages by group, leaving out empty groups. */
export function settingsGroupsFor(user: Actor): { group: SettingsGroup; pages: SettingsPage[] }[] {
  const pages = settingsPagesFor(user);
  return SETTINGS_GROUPS.map((group) => ({ group, pages: pages.filter((p) => p.group === group) })).filter((g) => g.pages.length > 0);
}

/** Organization-level settings: anything beyond your own account. */
export function hasOrganizationSettings(user: Actor): boolean {
  return settingsPagesFor(user).some((p) => p.group !== "Your account");
}
