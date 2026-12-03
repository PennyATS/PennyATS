import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyBackupSet } from "../src/lib/backup-set";
import { touchStatusFile } from "../src/lib/readiness";

const rootEnv = fileURLToPath(new URL("../../../.env", import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const directory = process.argv[2];
if (!directory || directory.startsWith("--")) throw new Error("Usage: pnpm backup:verify <backup-set-directory>");
const manifest = await verifyBackupSet(path.resolve(directory));
// A JSON status file is owned by `pnpm backup:capture`; verifying some set must not mask a failed capture.
const statusFile = process.env.PENNYATS_BACKUP_STATUS_FILE?.trim();
const ownedByCapture = statusFile && existsSync(statusFile) && readFileSync(statusFile, "utf8").trim().startsWith("{");
if (!ownedByCapture) await touchStatusFile(statusFile);
console.log(`Checksums verified for backup created ${manifest.createdAt}; restore remains unverified.`);
