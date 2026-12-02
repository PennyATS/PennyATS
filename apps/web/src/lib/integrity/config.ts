import { eq } from "drizzle-orm";
import { auditLog, settings } from "@pennyats/db";
import { DEFAULT_RULES, type EngineConfig, type Severity } from "@pennyats/integrity";
import { buildSettingsAuditData, settingsChangedEqual } from "../audit";
import { db } from "../db";
import { can, type Actor } from "../permissions";

/** Workspace setting that holds per-rule configuration (enabled flags and severity ceilings). */
export const INTEGRITY_SETTINGS_KEY = "integrity_rules";

const KNOWN_RULE_IDS = new Set(DEFAULT_RULES.map((r) => r.meta.id));
/** Rule id to its tunable thresholds, so a saved value can never be outside the range the rule allows. */
const RULE_PARAMS = new Map(DEFAULT_RULES.filter((r) => r.meta.params).map((r) => [r.meta.id, r.meta.params!]));
const SEVERITIES: readonly Severity[] = ["info", "needs_review"];

/** Keep only known rule ids and valid values, so a malformed setting can never break a check. */
export function readIntegrityConfig(value: unknown): EngineConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: EngineConfig = {};
  for (const [ruleId, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!KNOWN_RULE_IDS.has(ruleId) || !raw || typeof raw !== "object") continue;
    const v = raw as Record<string, unknown>;
    const entry: EngineConfig[string] = {};
    if (typeof v.enabled === "boolean") entry.enabled = v.enabled;
    if (typeof v.severityCeiling === "string" && (SEVERITIES as readonly string[]).includes(v.severityCeiling)) {
      entry.severityCeiling = v.severityCeiling as Severity;
    }
    const specs = RULE_PARAMS.get(ruleId);
    if (specs && v.params && typeof v.params === "object" && !Array.isArray(v.params)) {
      const params: Record<string, number> = {};
      for (const [name, spec] of Object.entries(specs)) {
        const n = (v.params as Record<string, unknown>)[name];
        if (typeof n === "number" && Number.isFinite(n)) params[name] = Math.min(spec.max, Math.max(spec.min, Math.round(n)));
      }
      if (Object.keys(params).length) entry.params = params;
    }
    if (Object.keys(entry).length) out[ruleId] = entry;
  }
  return out;
}

export async function getIntegrityConfig(): Promise<EngineConfig> {
  const [row] = await db().select().from(settings).where(eq(settings.key, INTEGRITY_SETTINGS_KEY));
  return readIntegrityConfig(row?.value);
}

/**
 * Save rule settings. Needs `integrity.configure`; the change is recorded in the audit log with
 * the before and after configuration, which holds rule ids and flags only, never candidate data.
 */
export async function saveIntegrityConfig(
  user: Actor & { id: string },
  config: unknown,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!can(user, "integrity.configure")) return { ok: false, error: "You do not have access to change integrity settings." };
  const next = readIntegrityConfig(config);
  await db().transaction(async (tx) => {
    const [existing] = await tx.select().from(settings).where(eq(settings.key, INTEGRITY_SETTINGS_KEY));
    const before = existing?.value ?? null;
    await tx
      .insert(settings)
      .values({ key: INTEGRITY_SETTINGS_KEY, value: next })
      .onConflictDoUpdate({ target: settings.key, set: { value: next, updatedAt: new Date() } });
    if (!settingsChangedEqual(before, next)) {
      await tx.insert(auditLog).values({
        action: "integrity_config_changed",
        actorId: user.id,
        actorType: "user",
        data: buildSettingsAuditData(INTEGRITY_SETTINGS_KEY, before, next),
      });
    }
  });
  return { ok: true };
}
