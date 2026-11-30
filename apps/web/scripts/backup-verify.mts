import path from "node:path";
import { verifyBackupSet } from "../src/lib/backup-set";

const directory = process.argv[2];
if (!directory || directory.startsWith("--")) throw new Error("Usage: pnpm backup:verify <backup-set-directory>");
const manifest = await verifyBackupSet(path.resolve(directory));
console.log(`Checksums verified for backup created ${manifest.createdAt}; restore remains unverified.`);
