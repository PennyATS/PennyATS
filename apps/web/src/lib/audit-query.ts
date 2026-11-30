import { and, asc, desc, eq, gte, isNull, lt } from "drizzle-orm";
import { apiKeys, auditLog, users } from "@pennyats/db";
import { type AuditEntryRow, type AuditFilters } from "./audit";
import { db } from "./db";

export async function queryAuditEntries(filters: AuditFilters, limit = 200): Promise<AuditEntryRow[]> {
  const conditions = [
    filters.actor === "system"
      ? isNull(auditLog.actorId)
      : filters.actor !== "all"
        ? eq(auditLog.actorId, filters.actor)
        : undefined,
    filters.action !== "all" ? eq(auditLog.action, filters.action) : undefined,
    filters.fromDate ? gte(auditLog.createdAt, filters.fromDate) : undefined,
    filters.toDateExclusive ? lt(auditLog.createdAt, filters.toDateExclusive) : undefined,
  ];

  const rows = await db()
    .select({
      id: auditLog.id,
      action: auditLog.action,
      data: auditLog.data,
      createdAt: auditLog.createdAt,
      actor: users.name,
      actorId: auditLog.actorId,
      actorType: auditLog.actorType,
      keyName: apiKeys.name,
    })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.actorId))
    .leftJoin(apiKeys, eq(apiKeys.id, auditLog.apiKeyId))
    .where(and(...conditions))
    .orderBy(desc(auditLog.createdAt))
    .limit(limit);

  return rows;
}

export async function listAuditActors(): Promise<{ id: string; name: string; email: string }[]> {
  return db()
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .orderBy(asc(users.name));
}
