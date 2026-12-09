/**
 * Merging two candidate profiles that are the same person (#311). Pure rules, so every conflict
 * case is unit tested without a database. A merge is always a person's decision: nothing in the
 * integrity engine, the importers, or the API triggers one on its own.
 */
export const MERGE_FIELDS = ["fullName", "email", "phone", "linkedinUrl", "location", "source"] as const;
export type MergeField = (typeof MERGE_FIELDS)[number];

export const MERGE_FIELD_LABELS: Record<MergeField, string> = {
  fullName: "Name", email: "Email", phone: "Phone", linkedinUrl: "LinkedIn", location: "Location", source: "Source",
};

/** `keep` is the profile that survives; `merge` is the one merged into it and removed. */
export type Side = "keep" | "merge";
export type FieldChoices = Partial<Record<MergeField, Side>>;
export type Contact = Record<MergeField, string | null>;

/** The chosen value per field. Without a choice, the surviving profile wins unless it is empty there. */
export function resolveFields(keep: Contact, merge: Contact, choices: FieldChoices = {}): Contact {
  const out = {} as Contact;
  for (const field of MERGE_FIELDS) {
    const preferred = choices[field] ?? "keep";
    const [first, second] = preferred === "keep" ? [keep[field], merge[field]] : [merge[field], keep[field]];
    // A choice of an empty value is honored only when the other side is empty too; never lose data by accident.
    out[field] = (first && first.trim() ? first : second && second.trim() ? second : null);
  }
  return out;
}

/** Fields where both profiles have different non-empty values, so a person should look. */
export function differingFields(keep: Contact, merge: Contact): MergeField[] {
  return MERGE_FIELDS.filter((f) => {
    const a = keep[f]?.trim().toLowerCase();
    const b = merge[f]?.trim().toLowerCase();
    return a && b && a !== b;
  });
}

export type MergeApplication = {
  id: string;
  jobId: string;
  status: "active" | "hired" | "rejected" | "withdrawn";
  stageChangedAt: Date;
  hasHire: boolean;
};

const STATUS_RANK: Record<MergeApplication["status"], number> = { hired: 3, active: 2, withdrawn: 1, rejected: 0 };

export type ApplicationConflict = {
  jobId: string;
  keepApplicationId: string;
  mergeApplicationId: string;
  /** The application that stays; the other one's history is moved onto it. */
  winnerId: string;
  loserId: string;
  /** Why the default pick was made, for the review screen. */
  reason: string;
};

export type ApplicationPlan = {
  /** The merged profile's applications to jobs the surviving profile has not applied to: they just move over. */
  moves: string[];
  conflicts: ApplicationConflict[];
  /** Reasons the merge cannot go ahead as chosen. Empty means it can. */
  blockers: string[];
};

function defaultWinner(a: MergeApplication, b: MergeApplication): { winner: "keep" | "merge"; reason: string } {
  if (STATUS_RANK[a.status] !== STATUS_RANK[b.status]) {
    const keepWins = STATUS_RANK[a.status] > STATUS_RANK[b.status];
    const w = keepWins ? a : b;
    return { winner: keepWins ? "keep" : "merge", reason: w.status === "hired" ? "It is the hired one." : w.status === "active" ? "It is still active." : "It is further along." };
  }
  if (a.stageChangedAt.getTime() !== b.stageChangedAt.getTime()) {
    const keepWins = a.stageChangedAt.getTime() > b.stageChangedAt.getTime();
    return { winner: keepWins ? "keep" : "merge", reason: "It moved most recently." };
  }
  return { winner: "keep", reason: "Both look alike, so the surviving profile's application stays." };
}

/**
 * Decide what happens to each of the merged profile's applications. Two applications to the same job
 * cannot both survive (one application per candidate and job), so the history of the one that does
 * not stay is moved onto the one that does. `winners` overrides the default per job.
 */
export function planApplications(
  keep: readonly MergeApplication[],
  merge: readonly MergeApplication[],
  winners: Record<string, Side> = {},
): ApplicationPlan {
  const keepByJob = new Map(keep.map((a) => [a.jobId, a]));
  const plan: ApplicationPlan = { moves: [], conflicts: [], blockers: [] };
  for (const m of merge) {
    const k = keepByJob.get(m.jobId);
    if (!k) { plan.moves.push(m.id); continue; }
    const fallback = defaultWinner(k, m);
    const side = winners[m.jobId] ?? fallback.winner;
    plan.conflicts.push({
      jobId: m.jobId, keepApplicationId: k.id, mergeApplicationId: m.id,
      winnerId: side === "keep" ? k.id : m.id, loserId: side === "keep" ? m.id : k.id,
      reason: winners[m.jobId] ? "Chosen by you." : fallback.reason,
    });
    if (k.hasHire && m.hasHire) {
      plan.blockers.push("Both profiles have a hire record for the same job. Cancel or resolve one hire record first, then merge.");
    }
  }
  return plan;
}

export function validateMergeRequest(keepId: string, mergeId: string): string | null {
  if (keepId === mergeId) return "Choose two different candidates.";
  return null;
}
