import { buildFinding, findingKey, recordsPhrase } from "./finding";
import { normalizePhone, normalizeProfileUrl, shortHash } from "./normalize";
import type { Finding, IntegrityLookup, IntegritySubject, Rule, RuleMeta } from "./types";

import { candidatePossibleDuplicate } from "./duplicate-rules";
import { documentIdentical, documentIdenticalOtherIdentity } from "./document-rules";
import { submissionRate } from "./submission-rules";
import { resumeTextIdentical, resumeTextSharedPassage, resumeTextSimilar } from "./text-rules";

export { findingKey };

export const PHONE_SHARED: RuleMeta = {
  id: "phone.shared",
  version: 1,
  title: "Phone number also appears on another candidate record",
  defaultSeverity: "info",
  canEstablish: "The same phone number was entered on two or more candidate records in this workspace.",
  cannotEstablish:
    "That the records belong to the same person, or that anyone gave false information. Households, agencies, recruiters, and shared office lines legitimately share numbers.",
};

export const PROFILE_URL_SHARED: RuleMeta = {
  id: "profile_url.shared",
  version: 1,
  title: "Professional profile link also appears on another candidate record",
  defaultSeverity: "needs_review",
  canEstablish: "The same professional profile address was entered on two or more candidate records in this workspace.",
  cannotEstablish:
    "Who owns the profile, or that any information is false. A person may have been added twice, or a recruiter may have entered a link for the wrong record.",
};

export const phoneShared: Rule = {
  meta: PHONE_SHARED,
  async evaluate(subject: IntegritySubject, lookup: IntegrityLookup): Promise<Finding[]> {
    const key = normalizePhone(subject.phone);
    if (!key) return [];
    const related = (await lookup.findByPhoneKey(key, subject.candidateId)).filter(
      (r) => r.candidateId !== subject.candidateId,
    );
    if (!related.length) return [];
    const ids = [...new Set(related.map((r) => r.candidateId))];
    return [
      buildFinding(
        PHONE_SHARED,
        subject,
        "phone",
        shortHash(key),
        ids,
        `This phone number is also on ${recordsPhrase(ids.length)}. Shared numbers are common, for example households or agencies, so treat this as something to look at, not a conclusion.`,
      ),
    ];
  },
};

export const profileUrlShared: Rule = {
  meta: PROFILE_URL_SHARED,
  async evaluate(subject: IntegritySubject, lookup: IntegrityLookup): Promise<Finding[]> {
    const key = normalizeProfileUrl(subject.profileUrl);
    if (!key) return [];
    const related = (await lookup.findByProfileUrlKey(key, subject.candidateId)).filter(
      (r) => r.candidateId !== subject.candidateId,
    );
    if (!related.length) return [];
    const ids = [...new Set(related.map((r) => r.candidateId))];
    return [
      buildFinding(
        PROFILE_URL_SHARED,
        subject,
        "profile_url",
        shortHash(key),
        ids,
        `This profile link is also on ${recordsPhrase(ids.length)}. The same person may have been added twice, or a link may have been entered on the wrong record. A person should confirm.`,
      ),
    ];
  },
};

/** Phase 1 rules plus the Phase 2 resume text rules. Email ownership status is a separate flow, not a rule. */
export const DEFAULT_RULES: Rule[] = [
  phoneShared,
  profileUrlShared,
  candidatePossibleDuplicate,
  documentIdentical,
  documentIdenticalOtherIdentity,
  submissionRate,
  resumeTextIdentical,
  resumeTextSimilar,
  resumeTextSharedPassage,
];
