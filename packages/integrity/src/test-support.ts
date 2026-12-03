/**
 * An in-memory `IntegrityLookup` for tests, so each rule can be exercised without a database.
 * Not exported from the package. All data in tests is synthetic.
 */
import { emailAliasKey, normalizeName, normalizePhone, normalizeProfileUrl } from "./normalize";
import { textFingerprints } from "./text";
import type { IntegrityLookup, RelatedCandidate, SubmissionCounts } from "./types";

export interface FakeRow extends RelatedCandidate {
  email?: string | null;
  phone?: string | null;
  profileUrl?: string | null;
  documentHashes?: string[];
  resumeText?: string | null;
}

export function fakeLookup(rows: FakeRow[], counts: SubmissionCounts = { byCandidate: 0, byNetwork: 0 }): IntegrityLookup {
  const others = (exclude: string) => rows.filter((r) => r.candidateId !== exclude);
  const asRelated = (r: FakeRow): RelatedCandidate => ({ candidateId: r.candidateId, fullName: r.fullName });
  return {
    async findByPhoneKey(key, exclude) {
      return others(exclude).filter((r) => normalizePhone(r.phone) === key).map(asRelated);
    },
    async findByProfileUrlKey(key, exclude) {
      return others(exclude).filter((r) => normalizeProfileUrl(r.profileUrl) === key).map(asRelated);
    },
    async findByDocumentHash(sha, exclude) {
      return others(exclude).filter((r) => r.documentHashes?.includes(sha)).map(asRelated);
    },
    async findByNameKey(key, exclude) {
      return others(exclude).filter((r) => normalizeName(r.fullName) === key).map(asRelated);
    },
    async findByEmailAliasKey(key, exclude) {
      return others(exclude).filter((r) => emailAliasKey(r.email) === key).map(asRelated);
    },
    async countSubmissions() {
      return counts;
    },
    async findByTextHash(hash, exclude) {
      return others(exclude).filter((r) => textFingerprints(r.resumeText).text === hash).map(asRelated);
    },
    async findByTextBands(bands, exclude) {
      const want = new Set(bands);
      return others(exclude)
        .filter((r) => r.resumeText && textFingerprints(r.resumeText).bands.some((b) => want.has(b)))
        .map((r) => ({ ...asRelated(r), resumeText: r.resumeText! }));
    },
    async findByPassageHashes(hashes, exclude) {
      const want = new Set(hashes);
      return others(exclude).flatMap((r) =>
        textFingerprints(r.resumeText).passages.filter((p) => want.has(p)).map((passageHash) => ({ ...asRelated(r), passageHash })),
      );
    },
  };
}
