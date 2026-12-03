/**
 * Custom roles (#99) against a seeded database: clone a preset, assign it, see access change on
 * the next request, guard rails, audit entries, the API acting as a custom-role user, and
 * deleting a role with its members moved. All data is synthetic.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, like } from "drizzle-orm";
import { auditLog, createDb, invites, roles, users } from "@pennyats/db";
import { expect, test, type Page } from "@playwright/test";
import { makeKey, deleteKeys } from "./api-helpers";
import { createRole, updateRole } from "../../src/lib/roles";
import { effectivePermissions } from "../../src/lib/role-rules";

test.describe.configure({ mode: "serial" });

const db = createDb(process.env.TEST_DATABASE_URL);
const suffix = randomUUID().slice(0, 8);
const email = `roles-${suffix}@example.com`;
const roleName = `Sourcer ${suffix}`;
let userId = "";
const keyIds: string[] = [];

async function signIn(page: Page, who: string) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(who);
  await page.getByLabel("Password").fill("pennyats-demo");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });
}

const roleRow = async () => (await db.select().from(roles).where(eq(roles.name, roleName)))[0];
const lastAudit = async (action: string) =>
  (await db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(desc(auditLog.createdAt)).limit(1))[0];

test.beforeAll(async () => {
  // A synthetic person with the demo password, starting as a recruiter.
  const [recruiter] = await db
    .select({ passwordHash: users.passwordHash, roleId: users.roleId })
    .from(users)
    .where(eq(users.email, "recruiter@example.com"));
  const [u] = await db.insert(users).values({ email, name: `Roles Test ${suffix}`, passwordHash: recruiter.passwordHash, roleId: recruiter.roleId }).returning({ id: users.id });
  userId = u.id;
});

test.afterAll(async () => {
  await deleteKeys(keyIds);
  await db.delete(users).where(eq(users.id, userId));
  await db.delete(invites).where(like(invites.email, `roles-%-${suffix}@example.com`));
  await db.delete(roles).where(and(eq(roles.isSystem, false), like(roles.name, `% ${suffix}%`)));
});

test("an admin clones a preset, narrows it with a live preview, and the change is audited", async ({ page }) => {
  await signIn(page, "admin@example.com");
  await page.goto("/settings/roles");
  await expect(page.getByRole("heading", { name: "Roles", level: 1 })).toBeVisible();
  const recruiterRow = page.getByRole("row").filter({ has: page.getByRole("link", { name: "Recruiter", exact: true }) });
  await expect(recruiterRow).toContainText("Preset");
  // Follow the link's href: a click that lands while the page is still hydrating can be lost on a slow CI runner.
  const cloneHref = await recruiterRow.getByRole("link", { name: "Clone Recruiter" }).getAttribute("href");
  expect(cloneHref).toBe("/settings/roles/new?from=recruiter");
  await page.goto(cloneHref!);

  await expect(page.getByRole("heading", { name: "Clone Recruiter" })).toBeVisible();
  await page.getByLabel("Name").fill(roleName);
  const preview = page.locator("aside");
  await expect(preview).toContainText("reject candidates");
  await page.getByRole("checkbox", { name: /^Reject candidates/ }).uncheck();
  await page.getByRole("checkbox", { name: /^Hire candidates/ }).uncheck();
  await page.getByRole("checkbox", { name: /^See reports/ }).uncheck();
  await expect(preview).not.toContainText("reject candidates");
  await page.getByRole("button", { name: "Create role" }).click();
  await expect(page.locator("p[role=status]")).toContainText("Role created");

  const row = await roleRow();
  expect(row.isSystem).toBe(false);
  expect(row.key).toMatch(/^custom_[0-9a-f]{10}$/);
  expect(row.permissions).not.toContain("applications.reject");
  expect(row.permissions).not.toContain("reports.view");
  expect(row.permissions).toContain("candidates.view");
  const audit = await lastAudit("role_created");
  expect(audit.data).toMatchObject({ role: row.key, name: roleName, clonedFrom: "recruiter" });

  // Presets are read only: no save button, only Clone.
  const [preset] = await db.select({ id: roles.id }).from(roles).where(eq(roles.key, "recruiter"));
  await page.goto(`/settings/roles/${preset.id}`);
  await expect(page.getByRole("button", { name: "Save role" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Clone", exact: true })).toBeVisible();
});

test("assigning the role takes effect on the next request, and so does editing it", async ({ page }) => {
  const row = await roleRow();
  await signIn(page, "admin@example.com");
  await page.goto("/settings/users");
  await page.getByLabel(`Role for Roles Test ${suffix}`).selectOption(row.key);
  await page.getByRole("row").filter({ hasText: email }).getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("row").filter({ hasText: email }).locator("p[role=status]")).toContainText("Role saved");

  await signIn(page, email);
  await expect(page.locator("body")).toContainText(roleName);
  expect((await page.goto("/reports"))?.status()).toBe(403);
  expect((await page.goto("/candidates"))?.status()).toBe(200);

  // The admin gives reports back; the member sees them on their next page load, without signing in again.
  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.email, "admin@example.com"));
  const next = [...row.permissions, "reports.view"];
  const before = row.permissions;
  expect(await updateRole({ id: admin.id, role: "admin" }, row.id, { name: roleName, description: row.description, permissions: next as never })).toEqual({ ok: true });
  expect((await page.goto("/reports"))?.status()).toBe(200);
  const audit = await lastAudit("role_permissions_changed");
  expect(audit.data).toMatchObject({ role: row.key, before: { permissions: before }, after: { permissions: expect.arrayContaining(["reports.view"]) } });
});

test("an API key acts with the custom role's permissions", async ({ request }) => {
  const row = await roleRow();
  const key = await makeKey(userId, ["candidates:read", "reports:read"]);
  keyIds.push(key.id);
  const me = await request.get("/api/v1/me", { headers: { authorization: `Bearer ${key.key}` } });
  expect(me.status()).toBe(200);
  expect((await me.json()).user.role).toBe(row.key);
  expect((await request.get("/api/v1/candidates?limit=1", { headers: { authorization: `Bearer ${key.key}` } })).status()).toBe(200);
  // Taking candidates away from the role takes it away from the key too.
  const perms = effectivePermissions(row, null).filter((p) => p !== "candidates.view" && p !== "candidates.view_all");
  await db.update(roles).set({ permissions: perms }).where(eq(roles.id, row.id));
  expect((await request.get("/api/v1/candidates?limit=1", { headers: { authorization: `Bearer ${key.key}` } })).status()).toBe(403);
  await db.update(roles).set({ permissions: row.permissions }).where(eq(roles.id, row.id));
});

test("guard rails: nobody grants what they lack, and presets can't be changed", async ({ page }) => {
  // A role manager without privacy.delete.
  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.email, "admin@example.com"));
  const made = await createRole({ id: admin.id, role: "admin" }, { name: `Role keeper ${suffix}`, description: "", permissions: ["jobs.view", "candidates.view", "users.invite", "roles.manage"] });
  expect(made.ok).toBe(true);
  const keeper = { id: userId, role: "custom", permissions: ["jobs.view", "candidates.view", "users.invite", "roles.manage"] as never };
  expect(await createRole(keeper, { name: `Too much ${suffix}`, description: "", permissions: ["privacy.delete"] })).toMatchObject({ ok: false, error: /don't have yourself/ });
  const [preset] = await db.select({ id: roles.id }).from(roles).where(eq(roles.key, "interviewer"));
  expect(await updateRole({ id: admin.id, role: "admin" }, preset.id, { name: "Interviewer", description: "", permissions: ["roles.manage"] })).toMatchObject({ ok: false });
  expect(await createRole({ id: admin.id, role: "admin" }, { name: `role keeper ${suffix}`, description: "", permissions: [] })).toMatchObject({ ok: false, error: /already exists/ });

  // In the browser, permissions the editor lacks are shown but cannot be ticked.
  const [keeperRole] = await db.select({ key: roles.key }).from(roles).where(eq(roles.name, `Role keeper ${suffix}`));
  const original = (await db.select({ roleId: users.roleId }).from(users).where(eq(users.id, userId)))[0].roleId;
  await db.update(users).set({ roleId: (await db.select({ id: roles.id }).from(roles).where(eq(roles.key, keeperRole.key)))[0].id }).where(eq(users.id, userId));
  try {
    await signIn(page, email);
    await page.goto("/settings/roles/new");
    await expect(page.getByRole("checkbox", { name: /^Delete people permanently/ })).toBeDisabled();
    await expect(page.getByRole("checkbox", { name: /^Invite people/ })).toBeEnabled();
  } finally {
    await db.update(users).set({ roleId: original }).where(eq(users.id, userId));
  }
});

test("deleting a role moves its members and pending invites, and is audited", async ({ page }) => {
  const row = await roleRow();
  const [inv] = await db
    .insert(invites)
    .values({ tokenHash: randomUUID(), email: `roles-invite-${suffix}@example.com`, roleId: row.id, expiresAt: new Date(Date.now() + 86_400_000) })
    .returning({ id: invites.id });
  const [interviewer] = await db.select({ id: roles.id }).from(roles).where(eq(roles.key, "interviewer"));

  await signIn(page, "admin@example.com");
  await page.goto(`/settings/roles/${row.id}`);
  await page.getByLabel(/^Move its/).selectOption(interviewer.id);
  // The browser refuses to submit until the confirmation is ticked, so the chosen role is kept.
  await expect(page.getByRole("checkbox", { name: /can't be undone/ })).toHaveAttribute("required", "");
  await page.getByRole("checkbox", { name: /can't be undone/ }).check();
  await page.getByRole("button", { name: "Delete role" }).click();
  await expect(page).toHaveURL(/\/settings\/roles\?deleted=1/);

  expect(await db.select().from(roles).where(eq(roles.id, row.id))).toHaveLength(0);
  expect((await db.select({ roleId: users.roleId }).from(users).where(eq(users.id, userId)))[0].roleId).toBe(interviewer.id);
  expect((await db.select({ roleId: invites.roleId }).from(invites).where(eq(invites.id, inv.id)))[0].roleId).toBe(interviewer.id);
  expect((await lastAudit("role_deleted")).data).toMatchObject({ role: row.key, movedTo: "interviewer", moved: 1 });
  await db.delete(invites).where(inArray(invites.id, [inv.id]));
});
