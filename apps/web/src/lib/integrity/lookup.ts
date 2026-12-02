import { and, ne, sql } from "drizzle-orm";
import { candidates } from "@pennyats/db";
import { normalizePhone, normalizeProfileUrl, type IntegrityLookup, type RelatedCandidate } from "@pennyats/integrity";
import { db } from "../db";

/** Upper bound on rows pulled for one comparison; the exact normalized match is checked in code. */
const CANDIDATE_POOL = 500;

function escapeLike(value: string): string {
  return value.replace(/[\%_]/g, (c) => `\${c}`);
}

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
  };
}
