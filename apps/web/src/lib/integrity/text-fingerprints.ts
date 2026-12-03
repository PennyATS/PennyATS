import { and, asc, eq, gt, isNotNull, notExists, sql } from "drizzle-orm";
import { candidates, candidateTextFingerprints } from "@pennyats/db";
import { textFingerprints } from "@pennyats/integrity";
import { db } from "../db";
import { asSystem } from "../db-context";

/**
 * Rebuild one candidate's resume text fingerprints (#217) from their current text, so other
 * records can find it. Hashes only; the text is not copied. Call inside `asSystem`, as part of a
 * check run: a fingerprint that cannot be saved means the text rules may miss this record, and
 * the run reports that rather than passing as clean.
 */
export async function refreshTextFingerprints(candidateId: string, resumeText: string | null | undefined): Promise<number> {
  const fp = textFingerprints(resumeText);
  const rows = [
    ...(fp.text ? [{ candidateId, kind: "text", value: fp.text }] : []),
    ...fp.bands.map((value) => ({ candidateId, kind: "band", value })),
    ...fp.passages.map((value) => ({ candidateId, kind: "passage", value })),
  ];
  await db().transaction(async (tx) => {
    await tx.delete(candidateTextFingerprints).where(eq(candidateTextFingerprints.candidateId, candidateId));
    if (rows.length) await tx.insert(candidateTextFingerprints).values(rows).onConflictDoNothing();
  });
  return rows.length;
}

/**
 * Index resume text for candidates that have none stored (or every candidate with `all`), in pages.
 * Used by `pnpm integrity:backfill-text` after upgrading. Runs as the system; writes only
 * `candidate_text_fingerprints`.
 */
export async function backfillTextFingerprints(opts: { all?: boolean; pageSize?: number } = {}): Promise<{
  candidates: number;
  fingerprints: number;
  ids: string[];
}> {
  const pageSize = opts.pageSize ?? 200;
  return asSystem(async () => {
    const ids: string[] = [];
    let fingerprints = 0;
    let after = "00000000-0000-0000-0000-000000000000";
    for (;;) {
      const page = await db()
        .select({ id: candidates.id, resumeText: candidates.resumeText })
        .from(candidates)
        .where(
          and(
            gt(candidates.id, after),
            isNotNull(candidates.resumeText),
            opts.all
              ? undefined
              : notExists(
                  db().select({ one: sql`1` }).from(candidateTextFingerprints).where(eq(candidateTextFingerprints.candidateId, candidates.id)),
                ),
          ),
        )
        .orderBy(asc(candidates.id))
        .limit(pageSize);
      if (!page.length) break;
      for (const c of page) {
        const n = await refreshTextFingerprints(c.id, c.resumeText);
        if (n) {
          ids.push(c.id);
          fingerprints += n;
        }
      }
      after = page[page.length - 1].id;
    }
    return { candidates: ids.length, fingerprints, ids };
  });
}
