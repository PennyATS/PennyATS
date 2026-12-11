import { timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";
import {
  agencies,
  agencyApiKeys,
  agencyInvites,
  agencyRecruiters,
  agencySessions,
  hashPassword,
  verifyPassword,
} from "@pennyats/db";
import { hashToken, newToken, secureCookie } from "./auth";
import { agencyKeyUsable, hashAgencyApiKey, parseAgencyApiKey } from "./agency-rules";
import { recordAgencyAudit } from "./agency-audit";
import { db } from "./db";
import { asSystem } from "./db-context";
import { passwordProblem } from "./account-security";
import { getAccountSecurityPolicy } from "./account-security-data";
import { passwordContext } from "./password";
import { normalizeEmail } from "./validation";

export const AGENCY_SESSION_COOKIE = "pennyats_agency_session";
const AGENCY_SESSION_DAYS = 14;
const LAST_USED_GRANULARITY_MS = 60_000;
/** Valid scrypt hash used to equalize password verification timing for unknown emails. */
const DUMMY_HASH =
  "scrypt$16384$8$1$00000000000000000000000000000000$00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000";

export type AgencyRecruiterSession = {
  id: string;
  agencyId: string;
  agencyName: string;
  email: string;
  name: string | null;
};

export async function startAgencySession(recruiterId: string): Promise<void> {
  const token = newToken();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + AGENCY_SESSION_DAYS * 24 * 60 * 60 * 1000);
  await asSystem(async () => {
    await db().insert(agencySessions).values({ id: hashToken(token), recruiterId, expiresAt });
    await db().delete(agencySessions).where(lt(agencySessions.expiresAt, now));
  });
  (await cookies()).set(AGENCY_SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: secureCookie,
    path: "/agency",
    expires: expiresAt,
  });
}

export async function endAgencySession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(AGENCY_SESSION_COOKIE)?.value;
  if (token) {
    await asSystem(() => db().delete(agencySessions).where(eq(agencySessions.id, hashToken(token))));
  }
  jar.delete({ name: AGENCY_SESSION_COOKIE, path: "/agency" });
}

/**
 * Returns the active external agency recruiter for the current cookie, or null.
 * Re-checks session expiry, recruiter.active, and agency.active on every request.
 */
export const getCurrentAgencyRecruiter = cache(async (): Promise<AgencyRecruiterSession | null> => {
  const token = (await cookies()).get(AGENCY_SESSION_COOKIE)?.value;
  if (!token) return null;
  const now = new Date();
  const rows = await asSystem(() =>
    db()
      .select({
        id: agencyRecruiters.id,
        agencyId: agencies.id,
        agencyName: agencies.name,
        email: agencyRecruiters.email,
        name: agencyRecruiters.name,
      })
      .from(agencySessions)
      .innerJoin(agencyRecruiters, eq(agencyRecruiters.id, agencySessions.recruiterId))
      .innerJoin(agencies, eq(agencies.id, agencyRecruiters.agencyId))
      .where(
        and(
          eq(agencySessions.id, hashToken(token)),
          gt(agencySessions.expiresAt, now),
          eq(agencyRecruiters.active, true),
          eq(agencies.active, true),
        ),
      ),
  );
  return rows[0] ?? null;
});

/**
 * Guard for all /agency portal pages and server actions.
 * Never populates employee auth or employee RLS context.
 */
export async function requireAgencyRecruiter(operation = "agency.portal"): Promise<AgencyRecruiterSession> {
  const recruiter = await getCurrentAgencyRecruiter();
  if (!recruiter) {
    const hadCookie = Boolean((await cookies()).get(AGENCY_SESSION_COOKIE)?.value);
    if (hadCookie) {
      await recordAgencyAudit({
        actor: { actorId: null, actorType: "agency_recruiter", channel: "ui" },
        action: "agency_access_denied",
        operation,
        outcome: "denied",
        resourceType: "agency_portal",
        meta: { reason: "session_invalid_or_inactive" },
      });
    }
    redirect("/agency/login");
  }
  return recruiter;
}

export async function authenticateAgencyPassword(
  rawEmail: string,
  password: string,
): Promise<
  | { ok: true; recruiter: AgencyRecruiterSession }
  | { ok: false; reason: "invalid_credentials" | "inactive"; agencyId?: string; recruiterId?: string }
> {
  const email = normalizeEmail(rawEmail);
  if (!email || !password) return { ok: false, reason: "invalid_credentials" };

  const [row] = await asSystem(() =>
    db()
      .select({
        id: agencyRecruiters.id,
        agencyId: agencies.id,
        agencyName: agencies.name,
        email: agencyRecruiters.email,
        name: agencyRecruiters.name,
        passwordHash: agencyRecruiters.passwordHash,
        recruiterActive: agencyRecruiters.active,
        agencyActive: agencies.active,
      })
      .from(agencyRecruiters)
      .innerJoin(agencies, eq(agencies.id, agencyRecruiters.agencyId))
      .where(eq(sql`lower(btrim(${agencyRecruiters.email}))`, email)),
  );

  const valid = await verifyPassword(password, row?.passwordHash ?? DUMMY_HASH);
  if (!row || !row.passwordHash || !valid) {
    return {
      ok: false,
      reason: "invalid_credentials",
      ...(row ? { agencyId: row.agencyId, recruiterId: row.id } : {}),
    };
  }
  if (!row.recruiterActive || !row.agencyActive) {
    return { ok: false, reason: "inactive", agencyId: row.agencyId, recruiterId: row.id };
  }
  return {
    ok: true,
    recruiter: {
      id: row.id,
      agencyId: row.agencyId,
      agencyName: row.agencyName,
      email: row.email,
      name: row.name,
    },
  };
}

export type AgencyInviteInfo = {
  id: string;
  agencyId: string;
  agencyName: string;
  email: string;
  name: string | null;
  expiresAt: Date;
};

export async function lookupAgencyInvite(token: string): Promise<AgencyInviteInfo | null> {
  if (!token || token.length < 16) return null;
  const now = new Date();
  const [row] = await asSystem(() =>
    db()
      .select({
        id: agencyInvites.id,
        agencyId: agencies.id,
        agencyName: agencies.name,
        email: agencyInvites.email,
        name: agencyInvites.name,
        expiresAt: agencyInvites.expiresAt,
      })
      .from(agencyInvites)
      .innerJoin(agencies, eq(agencies.id, agencyInvites.agencyId))
      .where(
        and(
          eq(agencyInvites.tokenHash, hashToken(token)),
          isNull(agencyInvites.acceptedAt),
          isNull(agencyInvites.revokedAt),
          gt(agencyInvites.expiresAt, now),
          eq(agencies.active, true),
        ),
      ),
  );
  return row ?? null;
}

export async function acceptAgencyInvite(
  token: string,
  input: { name?: string | null; password: string },
): Promise<{ ok: true; recruiter: AgencyRecruiterSession } | { ok: false; error: string }> {
  // Check invite validity before running scrypt so bogus tokens cannot trigger CPU work.
  const preview = await lookupAgencyInvite(token);
  if (!preview) {
    return { ok: false, error: "This invite link is invalid, expired, or has already been used." };
  }

  const trimmedName = input.name?.trim().slice(0, 120) || null;
  const policy = await getAccountSecurityPolicy();
  const pwError = passwordProblem(input.password, policy, passwordContext(trimmedName ?? preview.name, preview.email));
  if (pwError) return { ok: false, error: pwError };

  const tokenHash = hashToken(token);
  const passwordHash = await hashPassword(input.password);
  const now = new Date();

  const result = await asSystem(() =>
    db().transaction(async (tx) => {
      // Atomically claim the single-use invite
      const [claimed] = await tx
        .update(agencyInvites)
        .set({ acceptedAt: now })
        .where(
          and(
            eq(agencyInvites.tokenHash, tokenHash),
            isNull(agencyInvites.acceptedAt),
            isNull(agencyInvites.revokedAt),
            gt(agencyInvites.expiresAt, now),
          ),
        )
        .returning({
          id: agencyInvites.id,
          agencyId: agencyInvites.agencyId,
          recruiterId: agencyInvites.recruiterId,
          email: agencyInvites.email,
          name: agencyInvites.name,
        });
      if (!claimed) return { ok: false as const, error: "This invite link is invalid, expired, or has already been used." };

      const [agency] = await tx
        .select({ id: agencies.id, name: agencies.name, active: agencies.active })
        .from(agencies)
        .where(eq(agencies.id, claimed.agencyId));
      if (!agency || !agency.active) {
        throw new Error("AGENCY_INACTIVE");
      }

      const normalized = normalizeEmail(claimed.email);
      const finalName = trimmedName ?? claimed.name ?? null;

      const [existing] = await tx
        .select({ id: agencyRecruiters.id, agencyId: agencyRecruiters.agencyId })
        .from(agencyRecruiters)
        .where(eq(sql`lower(btrim(${agencyRecruiters.email}))`, normalized));

      if (existing && existing.agencyId !== agency.id) {
        throw new Error("EMAIL_OTHER_AGENCY");
      }

      let recruiterId: string;
      if (existing) {
        await tx
          .update(agencyRecruiters)
          .set({ name: finalName, passwordHash, active: true, updatedAt: now })
          .where(eq(agencyRecruiters.id, existing.id));
        recruiterId = existing.id;
      } else {
        const [created] = await tx
          .insert(agencyRecruiters)
          .values({
            agencyId: agency.id,
            email: normalized,
            name: finalName,
            passwordHash,
            active: true,
          })
          .returning({ id: agencyRecruiters.id });
        recruiterId = created.id;
      }

      await tx.update(agencyInvites).set({ recruiterId }).where(eq(agencyInvites.id, claimed.id));

      return {
        ok: true as const,
        inviteId: claimed.id,
        recruiter: {
          id: recruiterId,
          agencyId: agency.id,
          agencyName: agency.name,
          email: normalized,
          name: finalName,
        },
      };
    }),
  ).catch((err: unknown) => {
    if (err instanceof Error && err.message === "AGENCY_INACTIVE") {
      return { ok: false as const, error: "This agency is currently disabled." };
    }
    if (err instanceof Error && err.message === "EMAIL_OTHER_AGENCY") {
      return { ok: false as const, error: "This email belongs to another agency." };
    }
    throw err;
  });

  if (!result.ok) return result;

  await recordAgencyAudit({
    actor: { actorId: null, actorType: "agency_recruiter", channel: "ui" },
    action: "agency_recruiter_invite_accepted",
    operation: "agency.invite.accept",
    outcome: "allowed",
    agencyId: result.recruiter.agencyId,
    recruiterId: result.recruiter.id,
    resourceType: "agency_invite",
    resourceId: result.inviteId,
  });

  return { ok: true, recruiter: result.recruiter };
}

export type AgencyApiKeyLookup =
  | {
      ok: true;
      key: { id: string; name: string; prefix: string };
      recruiter: AgencyRecruiterSession;
    }
  | {
      ok: false;
      reason: "malformed" | "unknown" | "revoked" | "expired" | "inactive";
      agencyId?: string;
      recruiterId?: string;
      keyId?: string;
    };

export async function lookupAgencyApiKey(token: string, now: Date = new Date()): Promise<AgencyApiKeyLookup> {
  const parsed = parseAgencyApiKey(token);
  if (!parsed) return { ok: false, reason: "malformed" };
  const hash = hashAgencyApiKey(token);

  const [row] = await asSystem(() =>
    db()
      .select({
        key: {
          id: agencyApiKeys.id,
          name: agencyApiKeys.name,
          prefix: agencyApiKeys.prefix,
          keyHash: agencyApiKeys.keyHash,
          expiresAt: agencyApiKeys.expiresAt,
          revokedAt: agencyApiKeys.revokedAt,
          lastUsedAt: agencyApiKeys.lastUsedAt,
        },
        recruiter: {
          id: agencyRecruiters.id,
          email: agencyRecruiters.email,
          name: agencyRecruiters.name,
          active: agencyRecruiters.active,
        },
        agency: {
          id: agencies.id,
          name: agencies.name,
          active: agencies.active,
        },
      })
      .from(agencyApiKeys)
      .innerJoin(agencyRecruiters, eq(agencyRecruiters.id, agencyApiKeys.recruiterId))
      .innerJoin(agencies, eq(agencies.id, agencyRecruiters.agencyId))
      .where(eq(agencyApiKeys.prefix, parsed.prefix)),
  );

  if (!row) return { ok: false, reason: "unknown" };
  const a = Buffer.from(row.key.keyHash);
  const b = Buffer.from(hash);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "unknown" };

  const usable = agencyKeyUsable(row.key, now);
  if (usable !== "ok") {
    return {
      ok: false,
      reason: usable,
      agencyId: row.agency.id,
      recruiterId: row.recruiter.id,
      keyId: row.key.id,
    };
  }
  if (!row.recruiter.active || !row.agency.active) {
    return {
      ok: false,
      reason: "inactive",
      agencyId: row.agency.id,
      recruiterId: row.recruiter.id,
      keyId: row.key.id,
    };
  }

  if (!row.key.lastUsedAt || now.getTime() - row.key.lastUsedAt.getTime() > LAST_USED_GRANULARITY_MS) {
    await asSystem(() =>
      db().update(agencyApiKeys).set({ lastUsedAt: now }).where(eq(agencyApiKeys.id, row.key.id)),
    );
  }

  return {
    ok: true,
    key: { id: row.key.id, name: row.key.name, prefix: row.key.prefix },
    recruiter: {
      id: row.recruiter.id,
      agencyId: row.agency.id,
      agencyName: row.agency.name,
      email: row.recruiter.email,
      name: row.recruiter.name,
    },
  };
}
