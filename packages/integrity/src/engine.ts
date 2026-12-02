import { DEFAULT_RULES } from "./rules";
import type { EngineConfig, EngineResult, Finding, IntegrityLookup, IntegritySubject, Rule, Severity } from "./types";

const ORDER: Record<Severity, number> = { info: 0, needs_review: 1 };

function capSeverity(severity: Severity, ceiling: Severity | undefined): Severity {
  if (!ceiling) return severity;
  return ORDER[severity] > ORDER[ceiling] ? ceiling : severity;
}

/**
 * Run every enabled rule for one subject. Deterministic: the same input and the same
 * lookup answers produce the same findings in the same order. A rule that throws is
 * reported in `errors` and never counted as a clean result.
 */
export async function runRules(
  subject: IntegritySubject,
  lookup: IntegrityLookup,
  config: EngineConfig = {},
  rules: Rule[] = DEFAULT_RULES,
): Promise<EngineResult> {
  const findings = new Map<string, Finding>();
  const errors: EngineResult["errors"] = [];
  const ranRuleIds: string[] = [];

  for (const rule of rules) {
    const cfg = config[rule.meta.id];
    if (cfg?.enabled === false) continue;
    ranRuleIds.push(rule.meta.id);
    try {
      for (const finding of await rule.evaluate(subject, lookup, cfg)) {
        const severity = capSeverity(finding.severity, cfg?.severityCeiling);
        findings.set(finding.key, { ...finding, severity });
      }
    } catch {
      errors.push({ ruleId: rule.meta.id, code: "rule_failed" });
    }
  }

  const list = [...findings.values()].sort(
    (a, b) => ORDER[b.severity] - ORDER[a.severity] || a.ruleId.localeCompare(b.ruleId) || a.key.localeCompare(b.key),
  );
  return { findings: list, errors, ranRuleIds };
}
