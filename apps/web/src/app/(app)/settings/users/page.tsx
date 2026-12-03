import { and, asc, desc, eq, gt, isNull } from "drizzle-orm";
import { invites, roles, users } from "@pennyats/db";
import { ActionForm, Field, SubmitButton } from "@/components/form";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import Link from "next/link";
import { can } from "@/lib/permissions";
import { canAssignRolePermissions } from "@/lib/role-rules";
import { listRoles } from "@/lib/roles";
import { createInviteAction, createPasswordResetAction, revokeInviteAction, revokeUserSessionsAction, updateUserAction } from "./actions";

export default async function UsersPage() {
  const me = await requireUser("users.invite");
  const manage = can(me, "users.manage");
  const [people, pending, allRoles] = await Promise.all([
    db()
      .select({ id: users.id, name: users.name, email: users.email, active: users.active, role: roles.key })
      .from(users)
      .innerJoin(roles, eq(roles.id, users.roleId))
      .orderBy(asc(users.name)),
    db()
      .select({ id: invites.id, email: invites.email, expiresAt: invites.expiresAt, role: roles.key })
      .from(invites)
      .innerJoin(roles, eq(roles.id, invites.roleId))
      .where(and(isNull(invites.acceptedAt), gt(invites.expiresAt, new Date())))
      .orderBy(desc(invites.createdAt)),
    listRoles(),
  ]);
  // Presets and custom roles (#99), by key. Access is judged by each role's permissions, never its name.
  const byKey = new Map(allRoles.map((r) => [r.key, r]));
  const nameOf = (key: string) => byKey.get(key)?.name ?? key;
  const manages = (key: string) => byKey.get(key)?.permissions.includes("roles.manage") ?? false;
  const canAssign = (key: string) => canAssignRolePermissions(me, byKey.get(key)?.permissions ?? []);
  const activeAdmins = people.filter((u) => u.active && manages(u.role)).length;
  const assignable = allRoles.filter((r) => canAssign(r.key));

  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Users</h1>

      <div className="mt-6 overflow-x-auto">
      <table className="table">
        <thead>
          <tr>
            <th>Name</th>
            <th>Email</th>
            <th>Role</th>
            <th>Status</th>
            <th>Access</th>
          </tr>
        </thead>
        <tbody>
          {people.map((u) => (
            <tr key={u.id}>
              <td>{u.name}</td>
              <td>{u.email}</td>
              <td>
                {!manage ? nameOf(u.role) : (
                <ActionForm action={updateUserAction.bind(null, u.id)} resetKey={u.role} className="space-y-1">
                  <input type="hidden" name="intent" value="role" />
                  <label className="sr-only" htmlFor={`role-${u.id}`}>Role for {u.name}</label>
                  <div className="flex flex-wrap items-center gap-2">
                    <select id={`role-${u.id}`} name="role" className="input" defaultValue={u.role}>
                      {allRoles.map((r) => <option key={r.key} value={r.key}>{r.name}</option>)}
                    </select>
                    <SubmitButton variant="secondary">Save</SubmitButton>
                  </div>
                </ActionForm>
                )}
              </td>
              <td>{u.active ? "Active" : "Deactivated"}</td>
              <td>
                {manage && <div className="space-y-3">
                  {u.active && manages(u.role) && activeAdmins === 1 ? (
                    <span className="muted text-sm">Last active admin</span>
                  ) : (
                    <ActionForm action={updateUserAction.bind(null, u.id)} resetKey={String(u.active)} className="space-y-2">
                      <input type="hidden" name="intent" value={u.active ? "deactivate" : "reactivate"} />
                      {u.active && (
                        <label className="flex items-center gap-1 text-xs">
                          <input type="checkbox" name="confirm" /> Confirm
                        </label>
                      )}
                      <SubmitButton variant="secondary">{u.active ? "Deactivate" : "Reactivate"}</SubmitButton>
                    </ActionForm>
                  )}
                  {u.active && (
                    <ActionForm action={createPasswordResetAction.bind(null, u.id)} className="space-y-1 break-all">
                      <SubmitButton variant="secondary">Send or create reset link</SubmitButton>
                    </ActionForm>
                  )}
                  {u.active && u.id !== me.id && (
                    <ActionForm action={revokeUserSessionsAction.bind(null, u.id)} className="space-y-2">
                      <label className="flex items-center gap-1 text-xs">
                        <input type="checkbox" name="confirm" /> Confirm sign-out
                      </label>
                      <SubmitButton variant="secondary">Sign out all sessions</SubmitButton>
                    </ActionForm>
                  )}
                </div>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>

      <h2 className="mt-10 text-lg font-semibold">Invite someone</h2>
      <p className="muted mb-3 text-sm">
        Each role is a set of permissions. You can invite people to roles with no more access than your own.
      </p>
      <ActionForm action={createInviteAction} className="card max-w-md space-y-4 break-all">
        <Field label="Email" name="email" type="email" required />
        <div>
          <label className="label" htmlFor="role">
            Role
          </label>
          <select id="role" name="role" className="input" defaultValue={assignable.some((r) => r.key === "recruiter") ? "recruiter" : assignable[0]?.key} aria-describedby="role-help">
            {assignable.map((r) => (
              <option key={r.key} value={r.key}>
                {r.name}
              </option>
            ))}
          </select>
        </div>
        <SubmitButton>Send or create invite</SubmitButton>
      </ActionForm>

      <h2 className="mt-10 text-lg font-semibold">What each role can do</h2>
      {can(me, "roles.manage") && (
        <p className="muted mt-1 text-sm">
          <Link href="/settings/roles" className="link">Manage roles</Link> to create your own or see every permission.
        </p>
      )}
      <dl id="role-help" className="mt-3 max-w-2xl space-y-3 text-sm">
        {allRoles.map((r) => (
          <div key={r.key}>
            <dt className="font-medium">{r.name}{r.isSystem ? "" : " (custom)"}</dt>
            <dd className="muted">{r.description || "No description."}</dd>
          </div>
        ))}
      </dl>

      {pending.length > 0 && (
        <>
          <h2 className="mt-10 text-lg font-semibold">Pending invites</h2>
          <table className="table mt-3">
            <thead>
              <tr>
                <th>Email</th>
                <th>Role</th>
                <th>Expires</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {pending.map((i) => (
                <tr key={i.id}>
                  <td>{i.email}</td>
                  <td>{nameOf(i.role)}</td>
                  <td>{i.expiresAt.toLocaleDateString()}</td>
                  <td>
                    {canAssign(i.role) && (
                      <form action={revokeInviteAction.bind(null, i.id)}>
                        <button type="submit" className="link">
                          Revoke
                        </button>
                      </form>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </>
  );
}
