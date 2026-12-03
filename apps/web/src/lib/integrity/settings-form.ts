import { DEFAULT_RULES, type EngineConfig, type RuleMeta, type Severity } from "@pennyats/integrity";

/*
 * The rule settings form (#215), kept pure so it is unit tested: field names, the rows the page
 * shows, and turning a submitted form back into an `EngineConfig`. `readIntegrityConfig` still
 * validates and clamps whatever this returns before it is saved.
 */

export const fieldName = {
  enabled: (ruleId: string) => `${ruleId}:enabled`,
  ceiling: (ruleId: string) => `${ruleId}:ceiling`,
  param: (ruleId: string, name: string) => `${ruleId}:param:${name}`,
};

export type RuleSettingsRow = {
  meta: RuleMeta;
  enabled: boolean;
  /** The highest severity this rule may report here. Never above the rule's own default. */
  ceiling: Severity;
  /** Ceilings a person may pick: a rule that only reports `info` has nothing to lower. */
  ceilingOptions: Severity[];
  params: { name: string; label: string; value: number; min: number; max: number; default: number }[];
};

export function ruleSettingsRows(config: EngineConfig, rules: readonly { meta: RuleMeta }[] = DEFAULT_RULES): RuleSettingsRow[] {
  return rules.map(({ meta }) => {
    const saved = config[meta.id] ?? {};
    const ceilingOptions: Severity[] = meta.defaultSeverity === "needs_review" ? ["needs_review", "info"] : ["info"];
    const ceiling = saved.severityCeiling === "info" || meta.defaultSeverity === "info" ? "info" : "needs_review";
    return {
      meta,
      enabled: saved.enabled !== false,
      ceiling,
      ceilingOptions,
      params: Object.entries(meta.params ?? {}).map(([name, spec]) => ({
        name,
        label: spec.label,
        value: saved.params?.[name] ?? spec.default,
        min: spec.min,
        max: spec.max,
        default: spec.default,
      })),
    };
  });
}

/**
 * Turn the submitted form into a configuration. A checkbox that is absent means "off". Only
 * values that differ from the rule's defaults are kept, so the saved setting stays small and
 * a later change to a default still applies to workspaces that never touched it.
 */
export function parseRuleSettingsForm(get: (name: string) => string | null, rules: readonly { meta: RuleMeta }[] = DEFAULT_RULES): EngineConfig {
  const out: EngineConfig = {};
  for (const { meta } of rules) {
    const entry: EngineConfig[string] = {};
    if (get(fieldName.enabled(meta.id)) === null) entry.enabled = false;
    if (meta.defaultSeverity === "needs_review" && get(fieldName.ceiling(meta.id)) === "info") entry.severityCeiling = "info";
    const params: Record<string, number> = {};
    for (const [name, spec] of Object.entries(meta.params ?? {})) {
      const raw = get(fieldName.param(meta.id, name));
      if (raw === null || raw.trim() === "") continue;
      const n = Number(raw);
      if (!Number.isFinite(n)) continue;
      const clamped = Math.min(spec.max, Math.max(spec.min, Math.round(n)));
      if (clamped !== spec.default) params[name] = clamped;
    }
    if (Object.keys(params).length) entry.params = params;
    if (Object.keys(entry).length) out[meta.id] = entry;
  }
  return out;
}
