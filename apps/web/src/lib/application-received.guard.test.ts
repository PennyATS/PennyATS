// The confirmation email (#312) belongs to the public apply form only. Imports, manual adds, the
// API, and migrations must never send it, so only the careers action may import the sender.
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

test("only the public apply action imports the application-received sender", () => {
  const root = join(__dirname, "..");
  const users = walk(root)
    .filter((f) => !/application-received(\.guard\.test)?\.ts$/.test(f))
    .filter((f) => /from ["']@\/lib\/application-received["']|from ["']\.\/application-received["']/.test(readFileSync(f, "utf8")))
    .map((f) => relative(root, f).split(sep).join("/"));
  assert.deepEqual(users.sort(), ["app/(app)/settings/email/actions.ts", "app/(app)/settings/email/page.tsx", "app/(public)/careers/actions.ts"].sort());
  for (const f of users.filter((f) => f.startsWith("app/(app)"))) {
    assert.ok(!/sendApplicationReceivedEmail/.test(readFileSync(join(root, f), "utf8")), `${f} must not send`);
  }
});
