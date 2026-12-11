/**
 * Delete orphaned upload objects not referenced by candidates or careers branding.
 * Read-only by default; pass --apply after reviewing the count.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { eq, isNotNull } from "drizzle-orm";
import { applicationAnswers, candidateAliases, candidates, createDb, settings } from "@pennyats/db";
import { storage } from "../src/lib/storage";

const envPath = fileURLToPath(new URL("../../../.env", import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);
const apply = process.argv.includes("--apply");
const database = createDb();

const referenced = new Set<string>();
for (const row of await database
  .select({ resumeKey: candidates.resumeKey })
  .from(candidates)
  .where(isNotNull(candidates.resumeKey))) {
  if (row.resumeKey) referenced.add(row.resumeKey);
}

for (const row of await database.select({ key: applicationAnswers.fileKey }).from(applicationAnswers)) {
  if (row.key) referenced.add(row.key);
}
for (const row of await database.select({ key: candidateAliases.resumeKey }).from(candidateAliases)) {
  if (row.key) referenced.add(row.key);
}

const [branding] = await database.select().from(settings).where(eq(settings.key, "careers_branding"));
const logoKey = branding && typeof branding.value === "object" && branding.value
  ? (branding.value as { logoKey?: unknown }).logoKey
  : null;
if (typeof logoKey === "string" && logoKey) referenced.add(logoKey);

const keys = await storage.listKeys();
const orphans = keys.filter((key) => !referenced.has(key));
let deleted = 0;
if (apply) {
  for (const key of orphans) {
    await storage.delete(key);
    deleted++;
  }
}

console.log(
  apply
    ? `Deleted ${deleted} orphaned upload object(s); ${referenced.size} referenced.`
    : `Would delete ${orphans.length} of ${keys.length} upload object(s); ${referenced.size} referenced.`,
);
if (!apply) console.log("Read-only check. Review the count, then pass --apply.");
