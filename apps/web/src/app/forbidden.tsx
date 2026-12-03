import Link from "next/link";
import { and, asc, eq, inArray } from "drizzle-orm";
import { roles, users } from "@pennyats/db";
import { getCurrentUser } from "@/lib/auth";
import { BRAND } from "@/lib/brand";
import { db } from "@/lib/db";
import { roleKeysWith } from "@/lib/roles";

/**
 * Shown (with status 403) when a signed-in person opens a page their role doesn't allow (#105).
 * It names the people who can change access, so the next step is clear. Only signed-in people
 * reach it: `requireUser` sends everyone else to the sign-in page first.
 */
export default async function Forbidden() {
  const user = await getCurrentUser();
  const admins = user
    ? await db()
        .select({ name: users.name })
        .from(users)
        .innerJoin(roles, eq(roles.id, users.roleId))
        .where(and(eq(users.active, true), inArray(roles.key, await roleKeysWith("users.manage"))))
        .orderBy(asc(users.name))
        .limit(5)
    : [];
  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center p-6">
      <p className="muted text-sm">{BRAND.name}</p>
      <h1 className="mt-1 text-2xl font-semibold tracking-tight">You don&apos;t have access to this page</h1>
      <p className="muted mt-2 text-sm">
        {user ? `Your role (${user.roleName}) doesn't include it.` : "Your role doesn't include it."}{" "}
        {admins.length
          ? `To get access, ask ${admins.length === 1 ? "your admin" : "one of your admins"}: ${admins.map((a) => a.name).join(", ")}.`
          : "To get access, ask an admin of this workspace."}
      </p>
      <div className="mt-6 flex flex-wrap gap-2">
        <Link href="/" className="btn">Go to Home</Link>
        <Link href="/settings" className="btn btn-secondary">Your settings</Link>
      </div>
    </main>
  );
}
