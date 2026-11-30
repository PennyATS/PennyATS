/**
 * Re-encrypt voluntary EEO answers with the active field key. Read-only by
 * default; run with --apply during an application write pause after a backup.
 * Can be rerun after interruption because current-key rows are left alone.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { asc, eq, gt } from "drizzle-orm";
import { candidateEeoResponses, createDb } from "@pennyats/db";
import { fieldNeedsRekey, openSensitiveField, rekeySensitiveField } from "../src/lib/field-encryption";

const envPath = fileURLToPath(new URL("../../../.env", import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);
const apply = process.argv.includes("--apply");
const database = createDb();
let cursor: string | undefined;
let scanned = 0;
let changed = 0;

for (;;) {
  const rows = await database.select().from(candidateEeoResponses)
    .where(cursor ? gt(candidateEeoResponses.candidateId, cursor) : undefined)
    .orderBy(asc(candidateEeoResponses.candidateId)).limit(200);
  if (rows.length === 0) break;
  for (const row of rows) {
    const genderContext = { candidateId: row.candidateId, field: "eeo.gender" } as const;
    const raceContext = { candidateId: row.candidateId, field: "eeo.raceEthnicity" } as const;
    // Validate even current-key ciphertext so a corrupt record cannot be called migrated.
    if (row.gender) openSensitiveField(row.gender, genderContext);
    if (row.raceEthnicity) openSensitiveField(row.raceEthnicity, raceContext);
    const needsChange = Boolean(
      (row.gender && fieldNeedsRekey(row.gender)) ||
      (row.raceEthnicity && fieldNeedsRekey(row.raceEthnicity)),
    );
    if (needsChange) {
      changed++;
      if (apply) {
        await database.update(candidateEeoResponses).set({
          gender: row.gender ? rekeySensitiveField(row.gender, genderContext) : null,
          raceEthnicity: row.raceEthnicity ? rekeySensitiveField(row.raceEthnicity, raceContext) : null,
        }).where(eq(candidateEeoResponses.candidateId, row.candidateId));
      }
    }
    scanned++;
  }
  cursor = rows.at(-1)!.candidateId;
}

console.log(`${apply ? "Re-encrypted" : "Would re-encrypt"} ${changed} of ${scanned} EEO rows.`);
if (!apply) console.log("Read-only check. Back up the database, pause application writes, then pass --apply.");
