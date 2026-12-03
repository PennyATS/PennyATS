import { buildFinding, paramOf, recordsPhrase } from "./finding";
import { normalizeName, shortHash } from "./normalize";
import {
  MIN_TEXT_WORDS,
  PASSAGE_MIN_WORDS,
  estimateSimilarity,
  minhashSignature,
  passageHashes,
  signatureBands,
  textHash,
} from "./text";
import type { Finding, IntegrityLookup, IntegritySubject, RelatedCandidate, Rule, RuleMeta } from "./types";

/*
 * Resume text rules (#217). They compare text already stored in this workspace; nothing leaves
 * the server and no AI is involved. Shared templates, common phrasing, and the same person
 * reapplying are expected, so similar text and shared passages are only ever `info`, and records
 * with the same name are left out of both. Text shorter than `MIN_TEXT_WORDS` is never compared.
 */

function sameName(a: string, b: string): boolean {
  const ka = normalizeName(a);
  const kb = normalizeName(b);
  return ka && kb ? ka === kb : a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Records that share an uploaded file with the subject: `document.*` rules already cover them. */
async function sameFileIds(subject: IntegritySubject, lookup: IntegrityLookup): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const hash of new Set(subject.documentHashes ?? [])) {
    for (const r of await lookup.findByDocumentHash(hash, subject.candidateId)) ids.add(r.candidateId);
  }
  return ids;
}

async function identicalTextMatches(subject: IntegritySubject, lookup: IntegrityLookup): Promise<{ hash: string; related: RelatedCandidate[] } | null> {
  const hash = textHash(subject.resumeText, MIN_TEXT_WORDS);
  if (!hash || !lookup.findByTextHash) return null;
  const covered = await sameFileIds(subject, lookup);
  const related = (await lookup.findByTextHash(hash, subject.candidateId)).filter(
    (r) => r.candidateId !== subject.candidateId && !covered.has(r.candidateId),
  );
  return related.length ? { hash, related } : null;
}

export const RESUME_TEXT_IDENTICAL: RuleMeta = {
  id: "resume_text.identical",
  version: 1,
  title: "The same resume text is on another record",
  defaultSeverity: "needs_review",
  canEstablish:
    "After ignoring case, punctuation, spacing, and formatting, the resume text on two candidate records is word for word the same. Only resumes of at least 60 words are compared.",
  cannotEstablish:
    "Who wrote it, or that anyone acted in bad faith. The same person may have been added twice, or a recruiter or agency may have attached one resume to the wrong record. On records with the same name it is only info.",
};

export const RESUME_TEXT_SIMILAR: RuleMeta = {
  id: "resume_text.similar",
  version: 1,
  title: "Resume text is very similar to a record with a different name",
  defaultSeverity: "info",
  params: {
    similarityPercent: { label: "Similarity needed (percent of shared five-word phrases)", default: 85, min: 70, max: 99 },
  },
  canEstablish:
    "Most five-word phrases in this resume also appear in the resume on a record with a different name. The share is an estimate. Only resumes of at least 60 words are compared.",
  cannotEstablish:
    "Copying, or who wrote either document. Templates, resume writers, bootcamps, and people from the same team often produce very similar text. This is context, never more than info.",
};

export const RESUME_TEXT_SHARED_PASSAGE: RuleMeta = {
  id: "resume_text.shared_passage",
  version: 1,
  title: "A long passage of the resume also appears on a record with a different name",
  defaultSeverity: "info",
  canEstablish:
    "A line or bullet of at least 25 words, for example a job description, appears word for word in the resume on a record with a different name.",
  cannotEstablish:
    "Copying, or that the experience is untrue. Colleagues often describe the same team or project in the same words, and job descriptions get reused. This is context, never more than info.",
};

export const resumeTextIdentical: Rule = {
  meta: RESUME_TEXT_IDENTICAL,
  async evaluate(subject, lookup): Promise<Finding[]> {
    const match = await identicalTextMatches(subject, lookup);
    if (!match) return [];
    const findings: Finding[] = [];
    for (const same of [false, true]) {
      const ids = [...new Set(match.related.filter((r) => sameName(r.fullName, subject.fullName) === same).map((r) => r.candidateId))];
      if (!ids.length) continue;
      findings.push(
        buildFinding(
          RESUME_TEXT_IDENTICAL,
          subject,
          same ? "resume_text.same_name" : "resume_text",
          shortHash(`${same ? "same" : "other"}|${match.hash}`),
          ids,
          same
            ? `The same resume text is on ${recordsPhrase(ids.length)} with the same name, possibly in a different file format. This is usually one person added twice or reapplying.`
            : `The same resume text is on ${recordsPhrase(ids.length)} under a different name, possibly in a different file format. A resume may be attached to the wrong record, so this is a prompt to look, not a conclusion.`,
          same ? "info" : "needs_review",
        ),
      );
    }
    return findings;
  },
};

export const resumeTextSimilar: Rule = {
  meta: RESUME_TEXT_SIMILAR,
  async evaluate(subject, lookup, config): Promise<Finding[]> {
    if (!lookup.findByTextBands) return [];
    const sig = minhashSignature(subject.resumeText, MIN_TEXT_WORDS);
    if (!sig) return [];
    const threshold = paramOf(RESUME_TEXT_SIMILAR, config, "similarityPercent") / 100;
    const subjectHash = textHash(subject.resumeText, MIN_TEXT_WORDS);
    const covered = await sameFileIds(subject, lookup);
    const similar: { id: string; share: number }[] = [];
    for (const other of await lookup.findByTextBands(signatureBands(sig), subject.candidateId)) {
      if (other.candidateId === subject.candidateId || covered.has(other.candidateId)) continue;
      if (sameName(other.fullName, subject.fullName)) continue;
      // Word for word the same is `resume_text.identical`, not this rule.
      if (subjectHash && textHash(other.resumeText, MIN_TEXT_WORDS) === subjectHash) continue;
      const otherSig = minhashSignature(other.resumeText, MIN_TEXT_WORDS);
      if (!otherSig) continue;
      const share = estimateSimilarity(sig, otherSig);
      if (share >= threshold) similar.push({ id: other.candidateId, share });
    }
    if (!similar.length) return [];
    const ids = [...new Set(similar.map((s) => s.id))];
    const top = Math.round(Math.max(...similar.map((s) => s.share)) * 100);
    return [
      buildFinding(
        RESUME_TEXT_SIMILAR,
        subject,
        "resume_text.similar",
        // The percentage is in the explanation, not the key, so small edits keep one observation.
        shortHash(`similar|${Math.round(threshold * 100)}`),
        ids,
        `About ${top}% of the five-word phrases in this resume also appear in the resume on ${recordsPhrase(ids.length)} with a different name. Templates and resume writers produce similar text, so this is context, not a conclusion.`,
      ),
    ];
  },
};

export const resumeTextSharedPassage: Rule = {
  meta: RESUME_TEXT_SHARED_PASSAGE,
  async evaluate(subject, lookup): Promise<Finding[]> {
    if (!lookup.findByPassageHashes) return [];
    const hashes = passageHashes(subject.resumeText, PASSAGE_MIN_WORDS);
    if (!hashes.length) return [];
    const covered = await sameFileIds(subject, lookup);
    const subjectHash = textHash(subject.resumeText, MIN_TEXT_WORDS);
    const identical = subjectHash && lookup.findByTextHash ? new Set((await lookup.findByTextHash(subjectHash, subject.candidateId)).map((r) => r.candidateId)) : new Set<string>();
    const matches = (await lookup.findByPassageHashes(hashes, subject.candidateId)).filter(
      (r) => r.candidateId !== subject.candidateId && !covered.has(r.candidateId) && !identical.has(r.candidateId) && !sameName(r.fullName, subject.fullName),
    );
    if (!matches.length) return [];
    const ids = [...new Set(matches.map((m) => m.candidateId))];
    const passages = new Set(matches.map((m) => m.passageHash)).size;
    return [
      buildFinding(
        RESUME_TEXT_SHARED_PASSAGE,
        subject,
        "resume_text.passage",
        shortHash("passage"),
        ids,
        `${passages === 1 ? "A long passage" : `${passages} long passages`} of this resume ${passages === 1 ? "appears" : "appear"} word for word on ${recordsPhrase(ids.length)} with a different name. Colleagues often describe shared work the same way, so this is context, not a conclusion.`,
      ),
    ];
  },
};
