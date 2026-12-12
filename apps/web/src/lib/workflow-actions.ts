import { eq } from "drizzle-orm";
import { candidates } from "@pennyats/db";
import { mergeTags, normalizeTag } from "./candidate-review";
import type { WorkflowAction } from "./workflow-definition";
import type { WorkflowTx } from "./workflow-events";
import type { ActionContext, ActionResult } from "./workflow-worker";

/**
 * Shared transactional tag writer reusable by workflow automation (#347), bulk actions,
 * the command palette (#249), UI actions, and the public API.
 * Locks the candidate row FOR UPDATE so concurrent tag edits are never lost.
 */
export async function addCandidateTagsInTx(
  tx: WorkflowTx,
  candidateId: string,
  added: readonly string[],
): Promise<{ ok: true; tags: string[] } | { ok: false; reason: "missing_candidate" | "empty_tag" }> {
  const normalized = added.map(normalizeTag).filter((t): t is string => Boolean(t));
  if (normalized.length === 0) return { ok: false, reason: "empty_tag" };
  const [row] = await tx
    .select({ tags: candidates.tags })
    .from(candidates)
    .where(eq(candidates.id, candidateId))
    .for("update");
  if (!row) return { ok: false, reason: "missing_candidate" };
  const tags = mergeTags(row.tags, normalized);
  await tx.update(candidates).set({ tags }).where(eq(candidates.id, candidateId));
  return { ok: true, tags };
}

/** Workflow action handler for `tag` (#347). Commits atomically inside the worker's effect transaction. */
export async function handleTagAction(
  ctx: ActionContext,
  action: Extract<WorkflowAction, { type: "tag" }>,
): Promise<ActionResult> {
  if (!ctx.candidateId) return "skipped";
  const result = await addCandidateTagsInTx(ctx.tx, ctx.candidateId, [action.tag]);
  return result.ok ? "succeeded" : "skipped";
}
