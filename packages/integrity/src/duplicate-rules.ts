import { buildFinding, recordsPhrase } from "./finding";
import { emailAliasKey, normalizeName, normalizePhone, normalizeProfileUrl, shortHash } from "./normalize";
import type { Finding, Rule, RuleMeta } from "./types";

export const CANDIDATE_POSSIBLE_DUPLICATE: RuleMeta = {
  id: "candidate.possible_duplicate",
  version: 1,
  title: "This may be the same person as another candidate record",
  defaultSeverity: "needs_review",
  canEstablish:
    "Another record has the same name (ignoring case, accents, and word order) and the same phone number or profile link, or an email address that differs only by Gmail dots or a plus tag.",
  cannotEstablish:
    "That the duplicate is deliberate or that anything is untrue. People reapply, change email addresses, and get added by more than one recruiter. Two people can share a name and a household phone. An email alias alone is only context.",
};

export const candidatePossibleDuplicate: Rule = {
  meta: CANDIDATE_POSSIBLE_DUPLICATE,
  async evaluate(subject, lookup): Promise<Finding[]> {
    const findings: Finding[] = [];

    // Name plus a contact signal. A name alone is far too common to mean anything.
    const nameKey = normalizeName(subject.fullName);
    if (nameKey && nameKey.split(" ").length >= 2) {
      const named = new Set((await lookup.findByNameKey(nameKey, subject.candidateId)).map((r) => r.candidateId));
      named.delete(subject.candidateId);
      if (named.size) {
        const phoneKey = normalizePhone(subject.phone);
        const urlKey = normalizeProfileUrl(subject.profileUrl);
        const phoneIds = phoneKey ? (await lookup.findByPhoneKey(phoneKey, subject.candidateId)).map((r) => r.candidateId) : [];
        const urlIds = urlKey ? (await lookup.findByProfileUrlKey(urlKey, subject.candidateId)).map((r) => r.candidateId) : [];
        const byPhone = phoneIds.filter((id) => named.has(id));
        const byUrl = urlIds.filter((id) => named.has(id));
        const both = [...new Set([...byPhone, ...byUrl])];
        if (both.length) {
          const signals = [byPhone.length ? phoneKey : null, byUrl.length ? urlKey : null];
          const what = byPhone.length && byUrl.length ? "phone number and profile link" : byPhone.length ? "phone number" : "profile link";
          findings.push(
            buildFinding(
              CANDIDATE_POSSIBLE_DUPLICATE,
              subject,
              "name+contact",
              shortHash(`${nameKey}|${signals.filter(Boolean).join("|")}`),
              both,
              `${recordsPhrase(both.length)} ${both.length === 1 ? "has" : "have"} the same name and the same ${what}. This may be one person added twice, which is usually harmless. A person can confirm and merge the records if so.`,
            ),
          );
        }
      }
    }

    // An email that differs only by Gmail dots or a plus tag: context, never more than info.
    const aliasKey = emailAliasKey(subject.email);
    if (aliasKey) {
      const ids = [...new Set((await lookup.findByEmailAliasKey(aliasKey, subject.candidateId)).map((r) => r.candidateId))].filter(
        (id) => id !== subject.candidateId,
      );
      if (ids.length) {
        findings.push(
          buildFinding(
            CANDIDATE_POSSIBLE_DUPLICATE,
            subject,
            "email_alias",
            shortHash(aliasKey),
            ids,
            `${recordsPhrase(ids.length)} ${ids.length === 1 ? "uses" : "use"} an email address that differs only by dots or a plus tag. Many people use these on purpose, so this is context only.`,
            "info",
          ),
        );
      }
    }
    return findings;
  },
};
