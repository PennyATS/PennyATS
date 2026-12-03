/**
 * Integrated security and recovery evidence for #178.
 * Covers authorization, sealed EEO/files, quarantine gating, and backup-set
 * integrity without depending on #125 hiring-cycle screenshots.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq, notInArray } from "drizzle-orm";
import { applications, candidateEeoResponses, candidates } from "@pennyats/db";
import { expect, test, newClientContext } from "./fixtures";
import { makeBackupManifest, verifyBackupSet } from "../../src/lib/backup-set";
import { isEncryptedFile } from "../../src/lib/file-encryption";
import { openSensitiveField, sealSensitiveField } from "../../src/lib/field-encryption";
import { exportCandidate } from "../../src/lib/privacy";
import { sealSecret } from "../../src/lib/secret-encryption";
import { storage } from "../../src/lib/storage";
import { db, seededUsers } from "./api-helpers";

test.describe.configure({ mode: "serial" });

test("synthetic candidate: sealed EEO and resume stay opaque at rest, export and authorized download work, interviewer is denied", async ({
  browser,
}) => {
  if (!process.env.AUTH_SECRET || process.env.AUTH_SECRET.length < 16) {
    throw new Error("AUTH_SECRET must be set for security-recovery evidence.");
  }

  const people = await seededUsers();
  const [app] = await db
    .select({ candidateId: applications.candidateId })
    .from(applications)
    .where(notInArray(applications.jobId, people.interviewerJobIds))
    .limit(1);
  if (!app) throw new Error("Need an application outside the interviewer job set.");

  const gender = sealSensitiveField("Woman", { candidateId: app.candidateId, field: "eeo.gender" });
  const race = sealSensitiveField("Asian", {
    candidateId: app.candidateId,
    field: "eeo.raceEthnicity",
  });
  await db.insert(candidateEeoResponses).values({
    candidateId: app.candidateId,
    gender,
    raceEthnicity: race,
  }).onConflictDoUpdate({
    target: candidateEeoResponses.candidateId,
    set: { gender, raceEthnicity: race, submittedAt: new Date() },
  });

  const [rawEeo] = await db.select().from(candidateEeoResponses)
    .where(eq(candidateEeoResponses.candidateId, app.candidateId));
  expect(rawEeo.gender).toMatch(/^pae1\./);
  expect(rawEeo.gender).not.toContain("Woman");
  expect(openSensitiveField(rawEeo.gender!, { candidateId: app.candidateId, field: "eeo.gender" }))
    .toBe("Woman");

  const exported = await exportCandidate(app.candidateId);
  expect(exported?.voluntaryEeo).toMatchObject({ gender: "Woman", raceEthnicity: "Asian" });

  const previous = await db.select({
    resumeKey: candidates.resumeKey,
    resumeName: candidates.resumeName,
    resumeScanStatus: candidates.resumeScanStatus,
  }).from(candidates).where(eq(candidates.id, app.candidateId)).then((rows) => rows[0]);

  const plaintext = Buffer.from("%PDF-1.7\nsynthetic recovery resume\n%%EOF");
  const key = await storage.put(plaintext, ".pdf");
  const onDisk = await readFile(path.join(process.env.STORAGE_DIR ?? ".data/uploads", key));
  expect(isEncryptedFile(onDisk)).toBe(true);
  expect(onDisk.includes(plaintext)).toBe(false);

  await db.update(candidates).set({
    resumeKey: key,
    resumeName: "recovery-resume.pdf",
    resumeScanStatus: "clean",
    resumeScannedAt: new Date(),
  }).where(eq(candidates.id, app.candidateId));

  try {
    const adminContext = await newClientContext(browser);
    const admin = await adminContext.newPage();
    await admin.goto("/login");
    await admin.getByLabel("Email").fill("admin@example.com");
    await admin.getByLabel("Password").fill("pennyats-demo");
    await admin.getByRole("button", { name: "Sign in" }).click();
    await expect(admin).not.toHaveURL(/\/login/);

    const allowed = await admin.request.get(`/api/resumes/${app.candidateId}`);
    expect(allowed.status()).toBe(200);
    expect(Buffer.from(await allowed.body())).toEqual(plaintext);

    await db.update(candidates).set({ resumeScanStatus: "quarantined" })
      .where(eq(candidates.id, app.candidateId));
    expect((await admin.request.get(`/api/resumes/${app.candidateId}`)).status()).toBe(404);

    await db.update(candidates).set({ resumeScanStatus: "clean" })
      .where(eq(candidates.id, app.candidateId));

    const interviewerContext = await newClientContext(browser);
    const interviewer = await interviewerContext.newPage();
    await interviewer.goto("/login");
    await interviewer.getByLabel("Email").fill("dana.interviewer@example.com");
    await interviewer.getByLabel("Password").fill("pennyats-demo");
    await interviewer.getByRole("button", { name: "Sign in" }).click();
    await expect(interviewer).not.toHaveURL(/\/login/);
    expect((await interviewer.request.get(`/api/resumes/${app.candidateId}`)).status()).toBe(404);

    await adminContext.close();
    await interviewerContext.close();
  } finally {
    await db.update(candidates).set({
      resumeKey: previous?.resumeKey ?? null,
      resumeName: previous?.resumeName ?? null,
      resumeScanStatus: previous?.resumeScanStatus ?? null,
      resumeScannedAt: null,
    }).where(eq(candidates.id, app.candidateId));
    await storage.delete(key).catch(() => {});
    await db.delete(candidateEeoResponses).where(eq(candidateEeoResponses.candidateId, app.candidateId));
  }
});

test("backup set pack/verify and sealed secret/file fixtures stay consistent", async () => {
  if (!process.env.AUTH_SECRET || process.env.AUTH_SECRET.length < 16) {
    throw new Error("AUTH_SECRET must be set for security-recovery evidence.");
  }

  const sealedSecret = sealSecret("whsec_recovery", { purpose: "webhook.signing" });
  expect(sealedSecret.startsWith("pas1.")).toBe(true);
  expect(sealedSecret.includes("whsec_recovery")).toBe(false);

  const dir = await mkdtemp(path.join(tmpdir(), "pennyats-recovery-"));
  try {
    const dump = path.join(dir, "database.dump");
    const uploads = path.join(dir, "uploads.tar.gz");
    const config = path.join(dir, "config.sealed");
    const out = path.join(dir, "set");
    await writeFile(dump, `synthetic-dump-${randomUUID()}`);
    await writeFile(uploads, randomBytes(64));
    await writeFile(config, sealedSecret);
    await writeFile(path.join(dir, "staging-note"), "unused");

    // Mimic backup:pack without shelling out: copy parts + manifest.
    const { mkdir, copyFile } = await import("node:fs/promises");
    await mkdir(out);
    await copyFile(dump, path.join(out, "database.dump"));
    await copyFile(uploads, path.join(out, "uploads.tar.gz"));
    await copyFile(config, path.join(out, "config.sealed"));
    const manifest = await makeBackupManifest(out, {
      appRevision: `test:${randomUUID().slice(0, 8)}`,
      codeSchemaMigration: "synthetic",
    });
    await writeFile(path.join(out, "manifest.json"), JSON.stringify(manifest, null, 2));

    const verified = await verifyBackupSet(out);
    expect(verified.files["config.sealed"].sha256)
      .toBe(createHash("sha256").update(sealedSecret).digest("hex"));

    await writeFile(path.join(out, "database.dump"), "tampered");
    let integrityError = "";
    try {
      await verifyBackupSet(out);
    } catch (error) {
      integrityError = error instanceof Error ? error.message : String(error);
    }
    expect(integrityError).toMatch(/failed integrity verification/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
