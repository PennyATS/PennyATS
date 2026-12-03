import { randomBytes } from "node:crypto";
import { and, asc, count, eq, inArray, sql } from "drizzle-orm";
import { auditLog, invites, roles, users } from "@pennyats/db";
import { db } from "./db";
import { getIntegrityAccess } from "./integrity-access-data";
import type { IntegrityAccess } from "./integrity-access";
import { can, isRole, ROLE_PRESETS, ROLES, type Actor, type Permission } from "./permissions";
import {
  CUSTOM_ROLE_PREFIX,
  effectivePermissions,
  permissionsBeyond,
  roleEditRemovesLastManager,
  type RoleInput,
} from "./role-rules";

/*
 * Custom roles (#99): the database side. Every change runs in a transaction behind the same
 * advisory lock as user role changes, so two admins cannot together remove the last person who
 * can manage roles. Every change is audited with before and after permission lists.
 */

type Tx = Parameters<Parameters<ReturnType<typeof db>["transaction"]>[0]>[0];
type Executor = ReturnType<typeof db> | Tx;

export type RoleInfo = {
  id: string;
  key: string;
  name: string;
  description: string;
  isSystem: boolean;
  permissions: readonly Permission[];
  members: number;
  activeMembers: number;
};

const ROLE_LOCK = sql`select pg_advisory_xact_lock(21472, 1)`;

async function loadRoleRows(ex: Executor, access: IntegrityAccess | null): Promise<RoleInfo[]> {
  const rows = await ex
    .select({
      id: roles.id,
      key: roles.key,
      name: roles.name,
      description: roles.description,
      isSystem: roles.isSystem,
      permissions: roles.permissions,
      members: sql<number>`count(${users.id})::int`,
      activeMembers: sql<number>`count(${users.id}) filter (where ${users.active})::int`,
    })
    .from(roles)
    .leftJoin(users, eq(users.roleId, roles.id))
    .groupBy(roles.id)
    .orderBy(asc(roles.isSystem), asc(roles.createdAt));
  // Presets take their name and description from code too, so upgrades can improve them.
  return rows.map((r) => ({
    ...r,
    ...(r.isSystem && isRole(r.key) ? { name: ROLE_PRESETS[r.key].name, description: ROLE_PRESETS[r.key].description } : {}),
    permissions: effectivePermissions(r, access),
  }));
}

/** Every role with its effective permissions and member counts: presets first, in creation order. */
export async function listRoles(): Promise<RoleInfo[]> {
  const rows = await loadRoleRows(db(), await getIntegrityAccess());
  // Presets in their standard order (they share a creation time), then custom roles oldest first.
  const order = (key: string) => (ROLES as readonly string[]).indexOf(key);
  return [...rows.filter((r) => r.isSystem).sort((a, b) => order(a.key) - order(b.key)), ...rows.filter((r) => !r.isSystem)];
}

export async function getRole(id: string): Promise<RoleInfo | null> {
  return (await listRoles()).find((r) => r.id === id) ?? null;
}

/** Every role, read inside a transaction (for changes that must see a consistent set). */
export async function rolesIn(ex: Executor): Promise<RoleInfo[]> {
  return loadRoleRows(ex, await getIntegrityAccess());
}

/** Keys of roles granting a permission, for queries such as "who gets notified" or "who can manage roles". */
export async function roleKeysWith(permission: Permission, ex: Executor = db()): Promise<string[]> {
  return (await loadRoleRows(ex, await getIntegrityAccess())).filter((r) => r.permissions.includes(permission)).map((r) => r.key);
}

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

function newKey(): string {
  return `${CUSTOM_ROLE_PREFIX}${randomBytes(5).toString("hex")}`;
}

async function nameTaken(tx: Tx, name: string, exceptId?: string): Promise<boolean> {
  const rows = await tx.select({ id: roles.id }).from(roles).where(sql`lower(${roles.name}) = lower(${name})`);
  return rows.some((r) => r.id !== exceptId);
}

export async function createRole(actor: Actor & { id: string }, input: RoleInput, clonedFrom?: string): Promise<Result<{ id: string }>> {
  if (!can(actor, "roles.manage")) return { ok: false, error: "You do not have access to manage roles." };
  const beyond = permissionsBeyond(actor, input.permissions);
  if (beyond.length) return { ok: false, error: "You can't give a role permissions you don't have yourself." };
  return db().transaction(async (tx) => {
    await tx.execute(ROLE_LOCK);
    if (await nameTaken(tx, input.name)) return { ok: false, error: "A role with that name already exists." } as const;
    const key = newKey();
    const [row] = await tx
      .insert(roles)
      .values({ key, name: input.name, description: input.description, permissions: [...input.permissions], isSystem: false })
      .returning({ id: roles.id });
    await tx.insert(auditLog).values({
      action: "role_created",
      actorId: actor.id,
      data: { role: key, name: input.name, permissions: input.permissions, ...(clonedFrom ? { clonedFrom } : {}) },
    });
    return { ok: true, id: row.id } as const;
  });
}

/** Active people outside this role who can manage roles. */
async function managersElsewhere(tx: Tx, roleId: string): Promise<number> {
  const keys = (await loadRoleRows(tx, await getIntegrityAccess())).filter((r) => r.id !== roleId && r.permissions.includes("roles.manage")).map((r) => r.id);
  if (!keys.length) return 0;
  const [{ n }] = await tx
    .select({ n: count() })
    .from(users)
    .where(and(eq(users.active, true), inArray(users.roleId, keys)));
  return n;
}

export async function updateRole(actor: Actor & { id: string }, id: string, input: RoleInput): Promise<Result> {
  if (!can(actor, "roles.manage")) return { ok: false, error: "You do not have access to manage roles." };
  return db().transaction(async (tx) => {
    await tx.execute(ROLE_LOCK);
    const current = (await loadRoleRows(tx, null)).find((r) => r.id === id);
    if (!current) return { ok: false, error: "Role not found." } as const;
    if (current.isSystem) return { ok: false, error: "Preset roles can't be changed. Clone one to make your own." } as const;
    // Only what is being added must be within the editor's own access; removing is always allowed.
    const added = input.permissions.filter((p) => !current.permissions.includes(p));
    if (permissionsBeyond(actor, added).length) return { ok: false, error: "You can't give a role permissions you don't have yourself." } as const;
    if (await nameTaken(tx, input.name, id)) return { ok: false, error: "A role with that name already exists." } as const;
    if (
      roleEditRemovesLastManager({
        managesBefore: current.permissions.includes("roles.manage"),
        managesAfter: input.permissions.includes("roles.manage"),
        activeMembers: current.activeMembers,
        activeManagersElsewhere: await managersElsewhere(tx, id),
      })
    ) {
      return { ok: false, error: "Someone must still be able to manage roles. Keep \"Manage roles\" on this role or give it to another active person first." } as const;
    }
    await tx.update(roles).set({ name: input.name, description: input.description, permissions: [...input.permissions] }).where(eq(roles.id, id));
    const changed =
      current.name !== input.name || current.description !== input.description || current.permissions.join() !== input.permissions.join();
    if (changed) {
      await tx.insert(auditLog).values({
        action: "role_permissions_changed",
        actorId: actor.id,
        data: {
          role: current.key,
          before: { name: current.name, permissions: current.permissions },
          after: { name: input.name, permissions: input.permissions },
        },
      });
    }
    return { ok: true } as const;
  });
}

/** Delete a custom role, moving its members and pending invites to another role first. */
export async function deleteRole(actor: Actor & { id: string }, id: string, moveToId: string): Promise<Result<{ moved: number }>> {
  if (!can(actor, "roles.manage")) return { ok: false, error: "You do not have access to manage roles." };
  if (id === moveToId) return { ok: false, error: "Pick a different role for its members." };
  return db().transaction(async (tx) => {
    await tx.execute(ROLE_LOCK);
    const all = await loadRoleRows(tx, await getIntegrityAccess());
    const current = all.find((r) => r.id === id);
    const target = all.find((r) => r.id === moveToId);
    if (!current) return { ok: false, error: "Role not found." } as const;
    if (current.isSystem) return { ok: false, error: "Preset roles can't be deleted." } as const;
    if (!target) return { ok: false, error: "Pick a role for its members." } as const;
    if (current.members > 0 && permissionsBeyond(actor, target.permissions).length) {
      return { ok: false, error: "You can't move people to a role with more access than yours." } as const;
    }
    if (
      roleEditRemovesLastManager({
        managesBefore: current.permissions.includes("roles.manage"),
        managesAfter: target.permissions.includes("roles.manage"),
        activeMembers: current.activeMembers,
        activeManagersElsewhere: await managersElsewhere(tx, id),
      })
    ) {
      return { ok: false, error: "Someone must still be able to manage roles. Move this role's members to a role that can." } as const;
    }
    const moved = await tx.update(users).set({ roleId: moveToId }).where(eq(users.roleId, id)).returning({ id: users.id });
    await tx.update(invites).set({ roleId: moveToId }).where(eq(invites.roleId, id));
    await tx.delete(roles).where(eq(roles.id, id));
    await tx.insert(auditLog).values({
      action: "role_deleted",
      actorId: actor.id,
      data: { role: current.key, name: current.name, permissions: current.permissions, movedTo: target.key, moved: moved.length },
    });
    return { ok: true, moved: moved.length } as const;
  });
}
