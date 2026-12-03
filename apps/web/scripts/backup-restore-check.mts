/**
 * Restore the newest (or a named) encrypted backup into an ISOLATED, EMPTY database and check it.
 *   pnpm backup:restore-check --restore-url postgres://.../pennyats_restore [--archive file.tar.enc | --dir backups/] [--no-record]
 * Refuses anything that looks like production: the target database name must end in _restore or _test, must not
 * equal DATABASE_URL's host and database, and must contain no tables. Prints counts only, never candidate data.
 * On success it records lastVerifiedRestoreAt in PENNYATS_BACKUP_STATUS_FILE (unless --no-record).
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { postgres } from "@pennyats/db";
import { pgEnvFromUrl } from "../src/lib/backup-capture";
import { decryptBackupFile, parseBackupKey } from "../src/lib/backup-crypto";
import { parseBackupFileName } from "../src/lib/backup-retention";
import { verifyBackupSet } from "../src/lib/backup-set";
import { updateBackupStatus } from "../src/lib/backup-status";

const root = fileURLToPath(new URL("../../../", import.meta.url));
if (existsSync(path.join(root, ".env"))) process.loadEnvFile(path.join(root, ".env"));
const env = process.env;
const arg = (name: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };

function capture(command: string, args: string[], extra: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: { ...env, ...extra }, stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("error", () => reject(new Error(`Could not start ${command}.`)));
    child.on("exit", (code) => (code === 0 ? resolve(out) : reject(new Error(`${command} failed with status ${code}.`))));
  });
}

const restoreUrl = arg("--restore-url") ?? env.PENNYATS_RESTORE_URL;
if (!restoreUrl) throw new Error("Pass --restore-url (or set PENNYATS_RESTORE_URL) for an empty, isolated database.");
const target = pgEnvFromUrl(restoreUrl);
if (!/_(restore|test)$/.test(target.PGDATABASE)) throw new Error("The restore database name must end in _restore or _test.");
if (env.DATABASE_URL) {
  const live = pgEnvFromUrl(env.DATABASE_URL);
  if (live.PGHOST === target.PGHOST && live.PGPORT === target.PGPORT && live.PGDATABASE === target.PGDATABASE) {
    throw new Error("The restore target is the live database. Refusing.");
  }
}

let archive = arg("--archive");
if (!archive) {
  const dir = arg("--dir") ?? env.PENNYATS_BACKUP_DEST_DIR;
  if (!dir) throw new Error("Pass --archive, or --dir (or PENNYATS_BACKUP_DEST_DIR) to use the newest backup there.");
  const newest = (await readdir(dir))
    .map((name) => ({ name, at: parseBackupFileName(name) }))
    .filter((x): x is { name: string; at: Date } => x.at !== null)
    .sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  if (!newest) throw new Error("No backup archives found.");
  archive = path.join(dir, newest.name);
}

const started = Date.now();
const work = await mkdtemp(path.join(tmpdir(), "pennyats-restorecheck-"));
const sql = postgres(restoreUrl, { max: 1, onnotice: () => {} });
try {
  const key = parseBackupKey(env.PENNYATS_BACKUP_KEY);
  const tarPath = path.join(work, "set.tar");
  await decryptBackupFile(path.resolve(archive), tarPath, key);
  const set = path.join(work, "set");
  await import("node:fs/promises").then((fs) => fs.mkdir(set));
  await capture("tar", ["-C", set, "--no-same-owner", "-xf", tarPath]);
  const manifest = await verifyBackupSet(set);
  console.log(`Checksums verified (set created ${manifest.createdAt}, migration ${manifest.codeSchemaMigration}).`);

  const [{ n }] = await sql<{ n: string }[]>`select count(*)::text as n from information_schema.tables where table_schema in ('public','drizzle')`;
  if (Number(n) !== 0) throw new Error("The restore database is not empty. Refusing to restore into it.");

  await capture(env.PENNYATS_PG_RESTORE?.trim() || "pg_restore", ["--no-owner", "--no-acl", "--exit-on-error", "-d", target.PGDATABASE, path.join(set, "database.dump")], target);

  const [counts] = await sql<{ candidates: string; applications: string; jobs: string }[]>`
    select (select count(*) from candidates)::text as candidates,
           (select count(*) from applications)::text as applications,
           (select count(*) from jobs)::text as jobs`;
  const [{ broken }] = await sql<{ broken: string }[]>`
    select count(*)::text as broken from applications a
    left join candidates c on c.id = a.candidate_id left join jobs j on j.id = a.job_id
    where c.id is null or j.id is null`;
  if (Number(broken) !== 0) throw new Error("Restored applications have broken relationships.");

  const journal = JSON.parse(await readFile(path.join(root, "packages/db/migrations/meta/_journal.json"), "utf8")) as { entries: unknown[] };
  const [{ applied }] = await sql<{ applied: string }[]>`select count(*)::text as applied from drizzle.__drizzle_migrations`;
  if (Number(applied) > journal.entries.length) throw new Error("The backup was taken by a newer version than this code. Restore with the matching release.");

  const archived = new Set((await capture("tar", ["-tzf", path.join(set, "uploads.tar.gz")])).split("\n").map((l) => l.replace(/^\.\//, "").trim()).filter(Boolean));
  const keys = await sql<{ resume_key: string }[]>`select resume_key from candidates where resume_key is not null`;
  const missing = keys.filter((k) => !archived.has(k.resume_key)).length;

  const ms = Date.now() - started;
  console.log(`Restore check passed: ${counts.candidates} candidates, ${counts.applications} applications, ${counts.jobs} jobs, ` +
    `${applied}/${journal.entries.length} migrations, ${keys.length - missing}/${keys.length} referenced resumes present, ${ms} ms.`);
  if (missing) console.log(`Warning: ${missing} referenced upload(s) are not in the archive (deleted or added during capture). Investigate if this is more than a handful.`);
  const statusFile = (env.PENNYATS_BACKUP_STATUS_FILE ?? "").trim();
  if (statusFile && !process.argv.includes("--no-record")) {
    await updateBackupStatus(statusFile, { lastVerifiedRestoreAt: new Date().toISOString() });
  }
} finally {
  await sql.end({ timeout: 5 });
  await rm(work, { recursive: true, force: true });
}
