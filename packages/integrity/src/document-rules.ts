import { buildFinding, recordsPhrase } from "./finding";
import { normalizeName, shortHash } from "./normalize";
import type { Finding, IntegrityLookup, IntegritySubject, RelatedCandidate, Rule, RuleMeta } from "./types";

/** Same name on both records, ignoring case, accents, punctuation, and word order. */
function sameName(a: string, b: string): boolean {
  const ka = normalizeName(a);
  const kb = normalizeName(b);
  return ka && kb ? ka === kb : a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Records that uploaded the same bytes as this subject, split by whether the name also matches. */
async function matchesByDocument(subject: IntegritySubject, lookup: IntegrityLookup, wantSameName: boolean) {
  const out: { hash: string; related: RelatedCandidate[] }[] = [];
  for (const hash of [...new Set(subject.documentHashes ?? [])].sort()) {
    const related = (await lookup.findByDocumentHash(hash, subject.candidateId))
      .filter((r) => r.candidateId !== subject.candidateId)
      .filter((r) => sameName(r.fullName, subject.fullName) === wantSameName);
    if (related.length) out.push({ hash, related });
  }
  return out;
}

export const DOCUMENT_IDENTICAL: RuleMeta = {
  id: "document.identical",
  version: 1,
  title: "The same resume file is on another record with the same name",
  defaultSeverity: "info",
  canEstablish: "A file with exactly the same bytes was uploaded on two candidate records that carry the same name.",
  cannotEstablish:
    "Who wrote the document, or that anything is untrue. The same person may have been added twice or may have reapplied with another email address. A shared template alone does not match, because the bytes of two different resumes differ.",
};

export const DOCUMENT_IDENTICAL_OTHER_IDENTITY: RuleMeta = {
  id: "document.identical_other_identity",
  version: 1,
  title: "The same resume file is on a record with a different name",
  defaultSeverity: "needs_review",
  canEstablish: "A file with exactly the same bytes was uploaded on two candidate records that carry different names.",
  cannotEstablish:
    "Intent, or that anyone acted in bad faith. A recruiter may have attached the same file to the wrong record, a sourcing agency may submit one document for several people, or a name may have been shortened or changed.",
};

export const documentIdentical: Rule = {
  meta: DOCUMENT_IDENTICAL,
  async evaluate(subject, lookup): Promise<Finding[]> {
    return (await matchesByDocument(subject, lookup, true)).map(({ hash, related }) => {
      const ids = [...new Set(related.map((r) => r.candidateId))];
      return buildFinding(
        DOCUMENT_IDENTICAL,
        subject,
        "document",
        shortHash(hash),
        ids,
        `The same resume file is on ${recordsPhrase(ids.length)} with the same name. This is often one person added twice or reapplying with a different email address. A person should confirm.`,
      );
    });
  },
};

export const documentIdenticalOtherIdentity: Rule = {
  meta: DOCUMENT_IDENTICAL_OTHER_IDENTITY,
  async evaluate(subject, lookup): Promise<Finding[]> {
    return (await matchesByDocument(subject, lookup, false)).map(({ hash, related }) => {
      const ids = [...new Set(related.map((r) => r.candidateId))];
      return buildFinding(
        DOCUMENT_IDENTICAL_OTHER_IDENTITY,
        subject,
        "document",
        shortHash(hash),
        ids,
        `The same resume file is on ${recordsPhrase(ids.length)} under a different name. A file may be attached to the wrong record, or one document may be shared by an agency, so this is a prompt to look, not a conclusion.`,
      );
    });
  },
};
