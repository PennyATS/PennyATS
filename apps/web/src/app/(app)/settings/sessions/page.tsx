import Link from "next/link";
import { and, desc, eq, gt } from "drizzle-orm";
import { sessions } from "@pennyats/db";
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
  const rows = await db().select({ id: sessions.id, createdAt: sessions.createdAt, expiresAt: sessions.expiresAt })
    .from(sessions)
    .where(and(eq(sessions.userId, user.id), gt(sessions.expiresAt, new Date())))
    .orderBy(desc(sessions.createdAt));

  return (
    <div className="max-w-3xl">
      <h1 className="text-2xl font-semibold tracking-tight">Active sessions</h1>
      <p className="muted mt-2 text-sm">
        Sessions remain valid until they expire or you end them. A signed-out session loses access on its next request. Manage two-factor sign-in and recovery codes in{" "}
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
              <p className="muted text-sm">Started {displayDate(row.createdAt)} · Expires {displayDate(row.expiresAt)}</p>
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
