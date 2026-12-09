import Link from "next/link";
import { and, desc, eq, gt } from "drizzle-orm";
import { sessions } from "@pennyats/db";
import { absoluteExpiry, idleExpiry, sessionStatus } from "@/lib/account-security";
import { getAccountSecurityPolicy } from "@/lib/account-security-data";
import { ActionForm, SubmitButton } from "@/components/form";
import { currentSessionId, requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { revokeOtherSessionsAction, revokeSessionAction } from "./actions";

function displayDate(value: Date): string {
  return `${value.toISOString().replace("T", " ").slice(0, 16)} UTC`;
}

export default async function SessionsPage() {
  const user = await requireUser();
  const currentId = await currentSessionId();
  const policy = await getAccountSecurityPolicy();
  const now = new Date();
  // Sessions past the workspace's lifetime or idle limit (#234) are already ended, so they are not listed.
  const rows = (await db().select({ id: sessions.id, createdAt: sessions.createdAt, lastSeenAt: sessions.lastSeenAt, expiresAt: sessions.expiresAt })
    .from(sessions)
    .where(and(eq(sessions.userId, user.id), gt(sessions.expiresAt, now)))
    .orderBy(desc(sessions.createdAt)))
    .filter((row) => sessionStatus(row, policy, now) === "active");

  return (
    <div className="max-w-3xl">
      <h1 className="text-2xl font-semibold tracking-tight">Active sessions</h1>
      <p className="muted mt-2 text-sm">
        Sessions end when they expire{policy.sessionIdleMinutes ? ` or after ${policy.sessionIdleMinutes} minutes without use` : ""}, or when you end them. A signed-out session loses access on its next request. Manage two-factor sign-in and recovery codes in{" "}
        <Link href="/settings/security" className="font-medium text-[var(--accent)] hover:underline">
          Account security
        </Link>
        .
      </p>
      <div className="mt-6 space-y-3">
        {rows.map((row) => (
          <div key={row.id} className="card flex flex-wrap items-center justify-between gap-4">
            <div>
              <p className="font-medium">{row.id === currentId ? "This session" : "Another session"}</p>
              <p className="muted text-sm">Started {displayDate(row.createdAt)} · Expires {displayDate(absoluteExpiry(row, policy))}{idleExpiry(row, policy) ? ` · Signs out if idle until ${displayDate(idleExpiry(row, policy)!)}` : ""}</p>
            </div>
            {row.id !== currentId && <ActionForm action={revokeSessionAction.bind(null, row.id)}>
              <SubmitButton variant="secondary">Sign out</SubmitButton>
            </ActionForm>}
          </div>
        ))}
      </div>
      <ActionForm action={revokeOtherSessionsAction} className="mt-6">
        <SubmitButton>Sign out all other sessions</SubmitButton>
      </ActionForm>
    </div>
  );
}
