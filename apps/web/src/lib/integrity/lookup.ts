import { and, eq, gte, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { candidateDocumentFingerprints, candidates, candidateTextFingerprints, integritySubmissionEvents } from "@pennyats/db";
import {
  emailAliasKey,
  normalizeName,
  normalizePhone,
  normalizeProfileUrl,
  type IntegrityLookup,
  type RelatedCandidate,
  type RelatedText,
} from "@pennyats/integrity";
import { db } from "../db";

/** Upper bound on rows pulled for one comparison; the exact normalized match is checked in code. */
const CANDIDATE_POOL = 500;
/** Records whose full text is pulled to compare similarity. Band matches past this are rare and skipped. */
const TEXT_POOL = 50;

/** Escape LIKE wildcards (and the escape character) so a value is matched literally. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => "\\" + c);
}

/**
 * Accented letters the name pre-filter folds in SQL. Deliberately limited to characters every common
 * database encoding can represent (UTF-8, Latin-1, Windows-1252): a letter the database cannot store
 * makes the whole query fail, which would silently disable the rule. A name with a letter outside
 * this list can be missed by the pre-filter; the exact comparison in code is not affected.
 */
const FOLD: readonly [string, string][] = [
  ["áàâäãå", "a"], ["éèêë", "e"], ["íìîï", "i"], ["óòôöõ", "o"], ["úùûü", "u"], ["ñ", "n"], ["ç", "c"], ["ýÿ", "y"], ["š", "s"], ["ž", "z"],
];
const ACCENTED = FOLD.map(([from]) => from).join("");
const PLAIN = FOLD.map(([from, to]) => to.repeat(from.length)).join("");

/** SQL that lower-cases a name and folds common accents, to pre-filter before the exact comparison in code. */
const foldedName = sql`translate(lower(${candidates.fullName}), ${ACCENTED}, ${PLAIN})`;

/**
 * Looks up other records in this workspace. The SQL narrows with a cheap pre-filter and the
 * package's own normalizers make the final call, so the database and the rules cannot disagree
 * about what "the same number" means. Call it inside `asSystem`: the check compares against
 * every record, and who may see a match is decided when findings are shown.
 */
export function createLookup(): IntegrityLookup {
  return {
    async findByPhoneKey(phoneKey, excludeCandidateId): Promise<RelatedCandidate[]> {
      const rows = await db()
        .select({ id: candidates.id, fullName: candidates.fullName, phone: candidates.phone })
        .from(candidates)
        .where(
          and(
            ne(candidates.id, excludeCandidateId),
            sql`regexp_replace(${candidates.phone}, '[^0-9]', '', 'g') like ${`%${phoneKey}%`}`,
          ),
        )
        .limit(CANDIDATE_POOL);
      return rows
        .filter((r) => normalizePhone(r.phone) === phoneKey)
        .map((r) => ({ candidateId: r.id, fullName: r.fullName }));
    },

    async findByProfileUrlKey(urlKey, excludeCandidateId): Promise<RelatedCandidate[]> {
      // The last path segment (or the host for a bare site) is what identifies a profile. Rows
      // with percent-encoded text are also pulled, because the normalizer decodes them.
      const identifying = escapeLike(urlKey.split("/").pop() ?? urlKey);
      const rows = await db()
        .select({ id: candidates.id, fullName: candidates.fullName, url: candidates.linkedinUrl })
        .from(candidates)
        .where(
          and(
            ne(candidates.id, excludeCandidateId),
            sql`(lower(${candidates.linkedinUrl}) like ${`%${identifying}%`} or position('%' in ${candidates.linkedinUrl}) > 0)`,
          ),
        )
        .limit(CANDIDATE_POOL);
      return rows
        .filter((r) => normalizeProfileUrl(r.url) === urlKey)
        .map((r) => ({ candidateId: r.id, fullName: r.fullName }));
    },

    async findByDocumentHash(sha256, excludeCandidateId): Promise<RelatedCandidate[]> {
      const rows = await db()
        .selectDistinct({ id: candidates.id, fullName: candidates.fullName })
        .from(candidateDocumentFingerprints)
        .innerJoin(candidates, eq(candidates.id, candidateDocumentFingerprints.candidateId))
        .where(and(eq(candidateDocumentFingerprints.sha256, sha256), ne(candidates.id, excludeCandidateId)))
        .limit(CANDIDATE_POOL);
      return rows.map((r) => ({ candidateId: r.id, fullName: r.fullName }));
    },

    async findByNameKey(nameKey, excludeCandidateId): Promise<RelatedCandidate[]> {
      // Two of the longest words narrow the pool; the package normalizer decides the match.
      const words = nameKey.split(" ").sort((a, b) => b.length - a.length).slice(0, 2);
      const rows = await db()
        .select({ id: candidates.id, fullName: candidates.fullName })
        .from(candidates)
        .where(and(ne(candidates.id, excludeCandidateId), ...words.map((w) => sql`${foldedName} like ${`%${escapeLike(w)}%`}`)))
        .limit(CANDIDATE_POOL);
      return rows.filter((r) => normalizeName(r.fullName) === nameKey).map((r) => ({ candidateId: r.id, fullName: r.fullName }));
    },

    async findByEmailAliasKey(aliasKey, excludeCandidateId): Promise<RelatedCandidate[]> {
      const [local, domain] = aliasKey.split("@") as [string, string];
      // Only Gmail folds dots and plus tags (see emailAliasKey), so only those addresses can alias.
      if (domain !== "gmail.com") return [];
      const rows = await db()
        .select({ id: candidates.id, fullName: candidates.fullName, email: candidates.email })
        .from(candidates)
        .where(
          and(
            ne(candidates.id, excludeCandidateId),
            sql`lower(${candidates.email}) ~ '@(gmail|googlemail)[.]com$'`,
            sql`regexp_replace(split_part(lower(${candidates.email}), '@', 1), '[.]|[+].*$', '', 'g') = ${local}`,
          ),
        )
        .limit(CANDIDATE_POOL);
      return rows.filter((r) => emailAliasKey(r.email) === aliasKey).map((r) => ({ candidateId: r.id, fullName: r.fullName }));
    },

    async findByTextHash(hash, excludeCandidateId): Promise<RelatedCandidate[]> {
      const rows = await db()
        .selectDistinct({ id: candidates.id, fullName: candidates.fullName })
        .from(candidateTextFingerprints)
        .innerJoin(candidates, eq(candidates.id, candidateTextFingerprints.candidateId))
        .where(and(eq(candidateTextFingerprints.kind, "text"), eq(candidateTextFingerprints.value, hash), ne(candidates.id, excludeCandidateId)))
        .limit(CANDIDATE_POOL);
      return rows.map((r) => ({ candidateId: r.id, fullName: r.fullName }));
    },

    async findByTextBands(bands, excludeCandidateId): Promise<RelatedText[]> {
      if (!bands.length) return [];
      // Most shared bands first: those are the most similar, so the cap drops the least likely.
      const matches = await db()
        .select({ id: candidateTextFingerprints.candidateId, shared: sql<number>`count(*)::int` })
        .from(candidateTextFingerprints)
        .where(
          and(
            eq(candidateTextFingerprints.kind, "band"),
            inArray(candidateTextFingerprints.value, bands),
            ne(candidateTextFingerprints.candidateId, excludeCandidateId),
          ),
        )
        .groupBy(candidateTextFingerprints.candidateId)
        .orderBy(sql`count(*) desc`)
        .limit(TEXT_POOL);
      if (!matches.length) return [];
      const rows = await db()
        .select({ id: candidates.id, fullName: candidates.fullName, resumeText: candidates.resumeText })
        .from(candidates)
        .where(inArray(candidates.id, matches.map((m) => m.id)));
      return rows.filter((r) => r.resumeText).map((r) => ({ candidateId: r.id, fullName: r.fullName, resumeText: r.resumeText! }));
    },

    async findByPassageHashes(hashes, excludeCandidateId) {
      if (!hashes.length) return [];
      const rows = await db()
        .select({ id: candidates.id, fullName: candidates.fullName, value: candidateTextFingerprints.value })
        .from(candidateTextFingerprints)
        .innerJoin(candidates, eq(candidates.id, candidateTextFingerprints.candidateId))
        .where(
          and(
            eq(candidateTextFingerprints.kind, "passage"),
            inArray(candidateTextFingerprints.value, hashes),
            ne(candidates.id, excludeCandidateId),
          ),
        )
        .limit(CANDIDATE_POOL);
      return rows.map((r) => ({ candidateId: r.id, fullName: r.fullName, passageHash: r.value }));
    },

    async countSubmissions(candidateId, windowHours) {
      const since = new Date(Date.now() - windowHours * 60 * 60 * 1000);
      const [mine] = await db()
        .select({ n: sql<number>`count(*)::int` })
        .from(integritySubmissionEvents)
        .where(and(eq(integritySubmissionEvents.candidateId, candidateId), gte(integritySubmissionEvents.createdAt, since)));
      const hashes = await db()
        .selectDistinct({ hash: integritySubmissionEvents.ipHash })
        .from(integritySubmissionEvents)
        .where(
          and(
            eq(integritySubmissionEvents.candidateId, candidateId),
            gte(integritySubmissionEvents.createdAt, since),
            isNotNull(integritySubmissionEvents.ipHash),
          ),
        );
      const list = hashes.map((h) => h.hash).filter((h): h is string => Boolean(h));
      let byNetwork = 0;
      if (list.length) {
        const [net] = await db()
          .select({ n: sql<number>`count(*)::int` })
          .from(integritySubmissionEvents)
          .where(and(inArray(integritySubmissionEvents.ipHash, list), gte(integritySubmissionEvents.createdAt, since)));
        byNetwork = net?.n ?? 0;
      }
      return { byCandidate: mine?.n ?? 0, byNetwork };
    },
  };
}
