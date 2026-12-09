// Merging is a person's decision (#311). Only the merge screen's action and the explicit API route may
// call the merge; importers, the integrity engine, webhooks, and background jobs must never.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { test } from "node:test";

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|mts)$/.test(name)) out.push(full);
  }
  return out;
}

test("only the merge screen action and the merge API route can run a merge", () => {
  const root = join(__dirname, "..");
  const callers = walk(root)
    .filter((f) => !/candidate-merge(\.guard\.test|\.test)?\.ts$/.test(f) && !/candidate-merge-rules/.test(f))
    .filter((f) => /\bmergeCandidates\(/.test(readFileSync(f, "utf8")))
    .map((f) => relative(root, f).split(sep).join("/"));
  assert.deepEqual(callers.sort(), ["app/(app)/candidates/merge/actions.ts", "app/api/v1/candidates/[id]/merge/route.ts"].sort());
});

test("the integrity engine never imports the merge", () => {
  const dir = join(__dirname, "integrity");
  for (const f of walk(dir)) {
    assert.ok(!/candidate-merge/.test(readFileSync(f, "utf8")), `${f} must not import the merge`);
  }
});
