import assert from "node:assert/strict";
import { mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { makeBackupManifest, verifyBackupSet } from "./backup-set";

test("backup set checksums detect corrupt, missing, and unexpected assets", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "pennyats-backup-test-"));
  try {
    await writeFile(path.join(directory, "database.dump"), "synthetic pg_dump bytes");
    await writeFile(path.join(directory, "uploads.tar.gz"), "synthetic upload archive bytes");
    await writeFile(path.join(directory, "config.sealed"), "synthetic encrypted config bytes");
    const manifest = await makeBackupManifest(directory, {
      appRevision: "test-commit",
      codeSchemaMigration: "0028_young_ultragirl",
    });
    await writeFile(path.join(directory, "manifest.json"), JSON.stringify(manifest));
    assert.deepEqual(await verifyBackupSet(directory), manifest);

    await writeFile(path.join(directory, "uploads.tar.gz"), "corrupted upload archive");
    await assert.rejects(verifyBackupSet(directory), /integrity verification/);
    await writeFile(path.join(directory, "uploads.tar.gz"), "synthetic upload archive bytes");

    await unlink(path.join(directory, "config.sealed"));
    await assert.rejects(verifyBackupSet(directory), /missing or unexpected/);
    await writeFile(path.join(directory, "config.sealed"), "synthetic encrypted config bytes");
    await writeFile(path.join(directory, "extra.txt"), "unexpected");
    await assert.rejects(verifyBackupSet(directory), /missing or unexpected/);
  } finally {
    if (path.dirname(directory) === tmpdir() && path.basename(directory).startsWith("pennyats-backup-test-")) {
      await rm(directory, { recursive: true, force: true });
    }
  }
});
