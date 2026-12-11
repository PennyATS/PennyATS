import { parseQuery, type QueryNode } from "./search-query";

/** Phase 1 ranking inputs. The existing Boolean WHERE clause remains authoritative.
 * Do not use this plan to widen candidate visibility or select note text.
 */
export type CandidateSearchSort = "relevance" | "newest";

export const SEARCH_FIELD_WEIGHTS = {
  name: "A",
  tags: "A",
  resume: "B",
  note: "C",
  rejection: "C",
} as const;

/** Positive clauses only, including double negation; preserve phrase text.
 * A negative-only query has no positive evidence to rank.
 */
export function rankingTerms(node: QueryNode | null): string[] {
  const terms = new Map<string, string>();
  function visit(value: QueryNode, negated: boolean) {
    if (value.type === "term") {
      if (!negated && !terms.has(value.value.toLowerCase())) {
        terms.set(value.value.toLowerCase(), value.value);
      }
    } else if (value.type === "not") {
      visit(value.node, !negated);
    } else {
      for (const child of value.nodes) visit(child, negated);
    }
  }
  if (node) visit(node, false);
  return [...terms.values()];
}

export function rankingPlan(query: string | undefined, requestedSort?: string) {
  const terms = rankingTerms(parseQuery(query ?? ""));
  const sort: CandidateSearchSort = requestedSort === "newest" || terms.length === 0
    ? "newest" : "relevance";
  return { terms, sort };
}
