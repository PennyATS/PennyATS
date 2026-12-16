// Server Actions must query as the signed-in user (#379). Outside a Server Component render,
// `React.cache` gives each call a fresh map, so the `bindActor` in `getCurrentUser()` is lost unless the
// action runs inside `withRequestScope` (or `withActor`). Without either, every query in the action
// falls back to the "system" flag and skips row-level security.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { test } from "node:test";

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

const AUTH = /\b(requireUser|requireJobAccess|requireApplicationAccess|requireInterviewAccess|requireCandidateAccess|getCurrentUser)\s*\(/;
const SCOPED = /^\s*\{\s*return (withRequestScope|withActor)\(/;

test("every authenticated Server Action runs in an RLS actor scope", () => {
  const root = join(__dirname, "..", "app");
  const offenders: string[] = [];
  let checked = 0;
  for (const file of walk(root)) {
    const text = readFileSync(file, "utf8");
    if (!/^\s*["']use server["'];/.test(text)) continue;
    // Each chunk is one exported function, from its signature to the next export.
    const chunks = text.split(/^export async function /m).slice(1);
    for (const chunk of chunks) {
      const name = chunk.slice(0, chunk.indexOf("("));
      const bodyStart = chunk.indexOf("{\n", chunk.indexOf(")"));
      const body = chunk.slice(bodyStart);
      if (!AUTH.test(body)) continue;
      checked++;
      if (!SCOPED.test(body) && !/\bwithActor\(/.test(body)) {
        offenders.push(`${relative(root, file).split(sep).join("/")}: ${name}`);
      }
    }
  }
  assert.ok(checked > 100, `expected to check the app's Server Actions, found ${checked}`);
  assert.deepEqual(offenders, [], "wrap these actions in withRequestScope(async () => { ... })");
});
