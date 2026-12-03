import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { listRoles } from "@/lib/roles";

export default async function RolesPage({ searchParams }: { searchParams: Promise<{ deleted?: string }> }) {
  await requireUser("roles.manage");
  const [roles, sp] = await Promise.all([listRoles(), searchParams]);
  const deleted = sp.deleted !== undefined && /^\d+$/.test(sp.deleted) ? Number(sp.deleted) : null;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Roles</h1>
        <Link href="/settings/roles/new" className="btn">New role</Link>
      </div>
      <p className="muted mt-1 max-w-2xl text-sm">
        A role is a set of permissions. The preset roles ship with PennyATS and improve with upgrades, so they can&apos;t be
        changed; clone one to make your own. Changes apply to everyone in the role on their next page load.
      </p>
      {deleted !== null && (
        <p role="status" className="card mt-4 max-w-2xl text-sm">
          Role deleted. {deleted} {deleted === 1 ? "person was" : "people were"} moved to the role you picked.
        </p>
      )}
      <div className="mt-6 overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>Role</th>
              <th>Type</th>
              <th>Active members</th>
              <th>Permissions</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {roles.map((r) => (
              <tr key={r.id}>
                <td>
                  <Link href={`/settings/roles/${r.id}`} className="font-medium">{r.name}</Link>
                  <span className="muted block max-w-md text-xs">{r.description}</span>
                </td>
                <td>{r.isSystem ? "Preset" : "Custom"}</td>
                <td>{r.activeMembers}{r.members > r.activeMembers ? ` (+${r.members - r.activeMembers} deactivated)` : ""}</td>
                <td>{r.permissions.length}</td>
                <td>
                  <Link href={`/settings/roles/new?from=${encodeURIComponent(r.key)}`} className="link" aria-label={`Clone ${r.name}`}>
                    Clone
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
