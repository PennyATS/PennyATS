import { buildFinding, paramOf } from "./finding";
import { shortHash } from "./normalize";
import type { Finding, Rule, RuleMeta } from "./types";

export const SUBMISSION_RATE: RuleMeta = {
  id: "submission.rate",
  version: 1,
  title: "Unusually many applications in a short time",
  defaultSeverity: "info",
  params: {
    windowHours: { label: "Window (hours)", default: 24, min: 1, max: 168 },
    perEmailMax: { label: "Applications per email in the window", default: 8, min: 1, max: 1000 },
    perNetworkMax: { label: "Applications per network address in the window", default: 20, min: 1, max: 10000 },
  },
  canEstablish:
    "More applications arrived from this email address, or from one network address, than the configured limit within the window.",
  cannotEstablish:
    "That the applicant is a bot or acted in bad faith. A person may apply to many roles, and offices, schools, and shared networks send many people from one address. Network addresses are stored only as a keyed hash.",
};

export const submissionRate: Rule = {
  meta: SUBMISSION_RATE,
  async evaluate(subject, lookup, config): Promise<Finding[]> {
    const windowHours = paramOf(SUBMISSION_RATE, config, "windowHours");
    const perEmailMax = paramOf(SUBMISSION_RATE, config, "perEmailMax");
    const perNetworkMax = paramOf(SUBMISSION_RATE, config, "perNetworkMax");
    const counts = await lookup.countSubmissions(subject.candidateId, windowHours);
    const findings: Finding[] = [];
    // The counts are in the explanation, not the key, so one condition is one finding that stays current.
    if (counts.byCandidate > perEmailMax) {
      findings.push(
        buildFinding(
          SUBMISSION_RATE,
          subject,
          "submissions.email",
          shortHash(`email|${windowHours}|${perEmailMax}`),
          [],
          `This email address submitted ${counts.byCandidate} applications in ${windowHours} hours (the limit set for review is ${perEmailMax}). People do apply to many roles, so this is context rather than a conclusion.`,
        ),
      );
    }
    if (counts.byNetwork > perNetworkMax) {
      findings.push(
        buildFinding(
          SUBMISSION_RATE,
          subject,
          "submissions.network",
          shortHash(`network|${windowHours}|${perNetworkMax}`),
          [],
          `${counts.byNetwork} applications came from the same network address in ${windowHours} hours (the limit set for review is ${perNetworkMax}). Offices, schools, and shared connections send many real applicants from one address.`,
        ),
      );
    }
    return findings;
  },
};
