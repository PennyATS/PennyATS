import Link from "next/link";
import { RoleEditor } from "@/components/role-editor";
import { requireUser } from "@/lib/auth";
import { listRoles } from "@/lib/roles";
import { createRoleAction } from "../actions";

export default async function NewRolePage({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const user = await requireUser("roles.manage");
  const [roles, sp] = await Promise.all([listRoles(), searchParams]);
  const source = typeof sp.from === "string" ? roles.find((r) => r.key === sp.from) : undefined;
  // A clone keeps only what the editor could grant themselves.
  const permissions = (source?.permissions ?? []).filter((p) => user.permissions.includes(p));
  const initial = {
    name: source ? `${source.name} (copy)` : "",
    description: source?.description ?? "",
    permissions,
  };

  return (
    <>
      <p className="text-sm"><Link href="/settings/roles" className="link">Roles</Link></p>
      <h1 className="mt-1 text-2xl font-semibold tracking-tight">{source ? `Clone ${source.name}` : "New role"}</h1>
      {source && permissions.length < source.permissions.length && (
        <p className="card mt-3 max-w-2xl text-sm">
          {source.permissions.length - permissions.length} of {source.name}&apos;s permissions were left off because you don&apos;t have them.
        </p>
      )}
      <div className="mt-6">
        <RoleEditor action={createRoleAction.bind(null, source?.key ?? null)} initial={initial} grantable={user.permissions} submitLabel="Create role" />
      </div>
    </>
  );
}
