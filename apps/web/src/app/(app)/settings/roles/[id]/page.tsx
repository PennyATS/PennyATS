import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/form";
import { RoleEditor } from "@/components/role-editor";
import { requireUser } from "@/lib/auth";
import { describeAccess, PERMISSION_GROUP_LIST, PERMISSION_INFO } from "@/lib/role-rules";
import { listRoles } from "@/lib/roles";
import { isUuid } from "@/lib/validation";
import { deleteRoleAction, updateRoleAction } from "../actions";

export default async function RolePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ created?: string }> }) {
  const user = await requireUser("roles.manage");
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  if (!isUuid(id)) notFound();
  const roles = await listRoles();
  const role = roles.find((r) => r.id === id);
  if (!role) notFound();
  const others = roles.filter((r) => r.id !== id);

  return (
    <>
      <p className="text-sm"><Link href="/settings/roles" className="link">Roles</Link></p>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{role.name}</h1>
        <Link href={`/settings/roles/new?from=${encodeURIComponent(role.key)}`} className="btn btn-secondary">Clone</Link>
      </div>
      <p className="muted mt-1 text-sm">
        {role.isSystem ? "Preset role" : "Custom role"} · {role.activeMembers} active member{role.activeMembers === 1 ? "" : "s"}
      </p>
      {sp.created && <p role="status" className="card mt-3 max-w-2xl text-sm">Role created. Assign people to it on the Users page.</p>}

      {role.isSystem ? (
        <div className="mt-6 grid max-w-5xl gap-6 lg:grid-cols-[1fr_18rem]">
          <div className="space-y-4">
            <p className="muted text-sm">{role.description} Preset roles can&apos;t be changed, so upgrades can improve them. Clone it to make your own.</p>
            {PERMISSION_GROUP_LIST.map(([group, perms]) => {
              const held = perms.filter((p) => role.permissions.includes(p));
              return (
                <section key={group} className="card">
                  <h2 className="text-sm font-semibold">{group}</h2>
                  {held.length ? (
                    <ul className="mt-1 space-y-1 text-sm">
                      {held.map((p) => <li key={p}>{PERMISSION_INFO[p].label}<span className="muted"> · {PERMISSION_INFO[p].help}</span></li>)}
                    </ul>
                  ) : (
                    <p className="muted mt-1 text-sm">None.</p>
                  )}
                </section>
              );
            })}
          </div>
          <aside className="card h-fit space-y-2 text-sm">
            <h2 className="font-semibold">What this role can see and do</h2>
            <ul className="list-disc space-y-1 pl-4">{describeAccess(role.permissions).map((l) => <li key={l}>{l}</li>)}</ul>
          </aside>
        </div>
      ) : (
        <>
          <div className="mt-6">
            <RoleEditor
              action={updateRoleAction.bind(null, role.id)}
              initial={{ name: role.name, description: role.description, permissions: role.permissions }}
              grantable={user.permissions}
              submitLabel="Save role"
            />
          </div>
          <h2 className="mt-10 text-lg font-semibold">Delete this role</h2>
          <ActionForm action={deleteRoleAction.bind(null, role.id)} className="card mt-3 max-w-md space-y-3">
            <div>
              <label className="label" htmlFor="moveTo">Move its {role.members} member{role.members === 1 ? "" : "s"} and pending invites to</label>
              <select id="moveTo" name="moveTo" className="input" required defaultValue="">
                <option value="" disabled>Pick a role</option>
                {others.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="confirm" required /> I understand this can&apos;t be undone
            </label>
            <SubmitButton variant="secondary">Delete role</SubmitButton>
          </ActionForm>
        </>
      )}
    </>
  );
}
