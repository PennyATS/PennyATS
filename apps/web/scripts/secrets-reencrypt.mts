/**
 * Re-encrypt recoverable integration secrets with the active secret key.
 * Read-only by default; run with --apply during an application write pause after a backup.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { asc, eq, gt } from "drizzle-orm";
import { createDb, googleCalendarConnections, schedulingDeliveries, webhooks } from "@pennyats/db";
import { openSecret, rekeySecret, secretNeedsRekey } from "../src/lib/secret-encryption";

const envPath = fileURLToPath(new URL("../../../.env", import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);
const apply = process.argv.includes("--apply");
const database = createDb();

let scanned = 0;
let changed = 0;

async function walkWebhooks() {
  let cursor: string | undefined;
  for (;;) {
    const rows = await database.select().from(webhooks)
      .where(cursor ? gt(webhooks.id, cursor) : undefined)
      .orderBy(asc(webhooks.id)).limit(200);
    if (rows.length === 0) break;
    for (const row of rows) {
      const context = { purpose: "webhook.signing" as const };
      openSecret(row.secretEncrypted, context);
      scanned++;
      if (secretNeedsRekey(row.secretEncrypted)) {
        changed++;
        if (apply) {
          await database.update(webhooks)
            .set({ secretEncrypted: rekeySecret(row.secretEncrypted, context) })
            .where(eq(webhooks.id, row.id));
        }
      }
    }
    cursor = rows.at(-1)!.id;
  }
}

async function walkCalendar() {
  let cursor: string | undefined;
  for (;;) {
    const rows = await database.select().from(googleCalendarConnections)
      .where(cursor ? gt(googleCalendarConnections.userId, cursor) : undefined)
      .orderBy(asc(googleCalendarConnections.userId)).limit(200);
    if (rows.length === 0) break;
    for (const row of rows) {
      const context = { purpose: "google.refresh_token" as const, subject: row.userId };
      openSecret(row.refreshTokenEncrypted, context);
      scanned++;
      if (secretNeedsRekey(row.refreshTokenEncrypted)) {
        changed++;
        if (apply) {
          await database.update(googleCalendarConnections)
            .set({
              refreshTokenEncrypted: rekeySecret(row.refreshTokenEncrypted, context),
              updatedAt: new Date(),
            })
            .where(eq(googleCalendarConnections.userId, row.userId));
        }
      }
    }
    cursor = rows.at(-1)!.userId;
  }
}

async function walkScheduling() {
  let cursor: string | undefined;
  for (;;) {
    const rows = await database.select().from(schedulingDeliveries)
      .where(cursor ? gt(schedulingDeliveries.id, cursor) : undefined)
      .orderBy(asc(schedulingDeliveries.id)).limit(200);
    if (rows.length === 0) break;
    for (const row of rows) {
      const context = { purpose: "scheduling.email_body" as const };
      openSecret(row.bodyEncrypted, context);
      scanned++;
      if (secretNeedsRekey(row.bodyEncrypted)) {
        changed++;
        if (apply) {
          await database.update(schedulingDeliveries)
            .set({ bodyEncrypted: rekeySecret(row.bodyEncrypted, context), updatedAt: new Date() })
            .where(eq(schedulingDeliveries.id, row.id));
        }
      }
    }
    cursor = rows.at(-1)!.id;
  }
}

await walkWebhooks();
await walkCalendar();
await walkScheduling();

console.log(`${apply ? "Re-encrypted" : "Would re-encrypt"} ${changed} of ${scanned} sealed secrets.`);
if (!apply) console.log("Read-only check. Back up the database, pause application writes, then pass --apply.");
