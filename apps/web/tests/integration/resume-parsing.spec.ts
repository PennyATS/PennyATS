import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import {
  applications,
  candidates,
  candidateTextFingerprints,
  createDb,
  jobs,
} from "@pennyats/db";
import { expect, test } from "./fixtures";
import { buildDocx, buildPdf } from "../../src/lib/resume-parser/test-fixtures";
import { backfillParsedResumes } from "../../src/lib/resume-parsing";
import { storage } from "../../src/lib/storage";

test.describe.configure({ mode: "serial" });

const db = createDb(process.env.TEST_DATABASE_URL);
const createdCandidateIds: string[] = [];
const storedKeys: string[] = [];

async function seededJob() {
  const [job] = await db
    .select({ id: jobs.id, slug: jobs.slug, title: jobs.title })
    .from(jobs)
    .where(eq(jobs.slug, "senior-software-engineer"));
  if (!job) throw new Error("Synthetic seed job is missing. Run pnpm test:integration from the repo root.");
  return job;
}

async function signInAsAdmin(page: import("@playwright/test").Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill("admin@example.com");
  await page.getByLabel("Password").fill("pennyats-demo");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

test.afterAll(async () => {
  if (createdCandidateIds.length) {
    const rows = await db
      .select({ resumeKey: candidates.resumeKey })
      .from(candidates)
      .where(inArray(candidates.id, createdCandidateIds));
    for (const r of rows) if (r.resumeKey) storedKeys.push(r.resumeKey);
    await db.delete(applications).where(inArray(applications.candidateId, createdCandidateIds));
    await db.delete(candidates).where(inArray(candidates.id, createdCandidateIds));
  }
  for (const key of new Set(storedKeys)) {
    await storage.delete(key).catch(() => {});
  }
});

test("careers apply prefills empty fields from PDF without overwriting typed values, and extracts searchable text asynchronously", async ({ page }) => {
  const job = await seededJob();
  const tag = randomUUID().slice(0, 8);
  const typedName = `Typed Applicant ${tag}`;
  const pdfEmail = `pdf-${tag}@example.com`;
  const uniqueSkill = `QuantumFlux${tag}`;

  // Include enough words for integrity text fingerprinting (>= 40 tokens) too.
  const longExperience = Array.from(
    { length: 45 },
    (_, i) => `Distributed storage engine milestone ${i + 1} with ${uniqueSkill} replication.`,
  ).join(" ");

  const pdfBuffer = buildPdf({
    pages: [
      {
        compress: true,
        lines: [
          "Resume Header Name",
          `${pdfEmail} | +1 (415) 555-0192`,
          `Summary: Built ${uniqueSkill} systems.`,
          longExperience,
        ],
        uriLinks: [`https://www.linkedin.com/in/applicant-${tag}`],
      },
    ],
  });

  await page.goto(`/careers/${job.slug}`);

  // Candidate types their preferred Full name first — prefill must NOT overwrite it.
  await page.getByLabel("Full name").fill(typedName);
  await page.getByLabel(/Upload a file/i).setInputFiles({
    name: `resume-${tag}.pdf`,
    mimeType: "application/pdf",
    buffer: pdfBuffer,
  });

  // Wait for prefill status to confirm empty fields were filled.
  await expect(page.getByRole("status")).toContainText("Prefilled", { timeout: 10_000 });
  await expect(page.getByLabel("Full name")).toHaveValue(typedName);
  await expect(page.getByLabel("Email")).toHaveValue(pdfEmail);
  await expect(page.getByLabel("Phone")).toHaveValue("+1 (415) 555-0192");
  await expect(page.getByLabel("LinkedIn URL")).toHaveValue(`https://www.linkedin.com/in/applicant-${tag}`);

  // Prefilled fields remain editable.
  await page.getByLabel("Phone").fill("+1 415-555-0100");
  await expect(page.getByLabel("Phone")).toHaveValue("+1 415-555-0100");

  await page.getByRole("button", { name: "Submit application" }).click();
  await expect(page.getByRole("heading", { name: "Application received", level: 3 })).toBeVisible({ timeout: 20_000 });

  // Verify async `after()` extraction persisted searchable text + integrity fingerprints.
  await expect
    .poll(
      async () => {
        const [c] = await db
          .select({
            id: candidates.id,
            fullName: candidates.fullName,
            phone: candidates.phone,
            resumeParseStatus: candidates.resumeParseStatus,
            resumeText: candidates.resumeText,
          })
          .from(candidates)
          .where(eq(candidates.email, pdfEmail));
        if (c && !createdCandidateIds.includes(c.id)) createdCandidateIds.push(c.id);
        return c?.resumeParseStatus ?? null;
      },
      { timeout: 15_000 },
    )
    .toBe("parsed");

  const [saved] = await db
    .select({
      id: candidates.id,
      fullName: candidates.fullName,
      phone: candidates.phone,
      resumeText: candidates.resumeText,
    })
    .from(candidates)
    .where(eq(candidates.email, pdfEmail));
  expect(saved.fullName).toBe(typedName);
  expect(saved.phone).toBe("+1 415-555-0100");
  expect(saved.resumeText).toContain(uniqueSkill);

  // Integrity text fingerprints are built from the extracted resume text.
  await expect
    .poll(async () => {
      const prints = await db
        .select({ kind: candidateTextFingerprints.kind })
        .from(candidateTextFingerprints)
        .where(eq(candidateTextFingerprints.candidateId, saved.id));
      return prints.length;
    }, { timeout: 10_000 })
    .toBeGreaterThan(0);

  // Boolean candidate search finds the applicant by the keyword that only appeared inside the PDF.
  await signInAsAdmin(page);
  await page.goto(`/candidates?q=${encodeURIComponent(uniqueSkill)}`);
  await expect(page.getByRole("link", { name: typedName })).toBeVisible({ timeout: 10_000 });
});

test("careers apply with a DOCX resume and a scanned PDF behave safely and visibly", async ({ page }) => {
  const job = await seededJob();
  const tag = randomUUID().slice(0, 8);
  const docxEmail = `docx-${tag}@example.com`;
  const docxSkill = `HyperMesh${tag}`;

  const docxBuffer = buildDocx({
    headerLines: [`Sora Tanaka`, `${docxEmail} | (206) 555-0177`],
    paragraphs: [`Lead engineer experienced with ${docxSkill} observability and TypeScript.`],
    hyperlinks: [`https://www.linkedin.com/in/sora-tanaka-${tag}`],
  });

  await page.goto(`/careers/${job.slug}`);
  await page.getByLabel(/Upload a file/i).setInputFiles({
    name: `sora-${tag}.docx`,
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: docxBuffer,
  });

  await expect(page.getByRole("status")).toContainText("Prefilled", { timeout: 10_000 });
  await expect(page.getByLabel("Full name")).toHaveValue("Sora Tanaka");
  await expect(page.getByLabel("Email")).toHaveValue(docxEmail);
  await expect(page.getByLabel("LinkedIn URL")).toHaveValue(`https://www.linkedin.com/in/sora-tanaka-${tag}`);

  await page.getByRole("button", { name: "Submit application" }).click();
  await expect(page.getByRole("heading", { name: "Application received", level: 3 })).toBeVisible({ timeout: 20_000 });

  await expect
    .poll(
      async () => {
        const [c] = await db
          .select({ id: candidates.id, status: candidates.resumeParseStatus, text: candidates.resumeText })
          .from(candidates)
          .where(eq(candidates.email, docxEmail));
        if (c && !createdCandidateIds.includes(c.id)) createdCandidateIds.push(c.id);
        return c?.status === "parsed" && c.text?.includes(docxSkill);
      },
      { timeout: 15_000 },
    )
    .toBe(true);

  // Scanned PDF (no text layer): calm unparsed status, apply still succeeds.
  const scanTag = randomUUID().slice(0, 8);
  const scanEmail = `scan-${scanTag}@example.com`;
  const scannedPdf = buildPdf({
    pages: [{ rawStream: "q 612 0 0 792 0 0 cm /Im0 Do Q" }],
  });

  await page.goto(`/careers/${job.slug}`);
  await page.getByLabel(/Upload a file/i).setInputFiles({
    name: `scanned-${scanTag}.pdf`,
    mimeType: "application/pdf",
    buffer: scannedPdf,
  });
  await expect(page.getByRole("status")).toContainText(/OCR is not included|No selectable text/i, { timeout: 10_000 });
  await page.getByLabel("Full name").fill(`Scanned Applicant ${scanTag}`);
  await page.getByLabel("Email").fill(scanEmail);
  await page.getByRole("button", { name: "Submit application" }).click();
  await expect(page.getByRole("heading", { name: "Application received", level: 3 })).toBeVisible({ timeout: 20_000 });

  await expect
    .poll(
      async () => {
        const [c] = await db
          .select({ id: candidates.id, status: candidates.resumeParseStatus, err: candidates.resumeParseError })
          .from(candidates)
          .where(eq(candidates.email, scanEmail));
        if (c && !createdCandidateIds.includes(c.id)) createdCandidateIds.push(c.id);
        return c ? `${c.status}:${c.err}` : null;
      },
      { timeout: 15_000 },
    )
    .toBe("unparsed:no_text_layer");
});

test("recruiter add-candidate prefill, password-protected failure visibility, and staff auth boundary", async ({ page, request }) => {
  // Unauthenticated call to staff prefill route is rejected with 401.
  const unauth = await request.post("/api/resumes/parse");
  expect(unauth.status()).toBe(401);

  const job = await seededJob();
  const tag = randomUUID().slice(0, 8);
  const recEmail = `rec-${tag}@example.com`;
  const recSkill = `VectorEngine${tag}`;

  const pdfBuffer = buildPdf({
    pages: [
      {
        compress: true,
        lines: ["Nadia Hassan", recEmail, "+1 212-555-0144", `Experience with ${recSkill} search.`],
        uriLinks: [`https://www.linkedin.com/in/nadia-hassan-${tag}`],
      },
    ],
  });

  await signInAsAdmin(page);
  await page.goto(`/jobs/${job.id}/add-candidate`);

  // Password-protected PDF fails visibly on prefill.
  const lockedPdf = buildPdf({ encrypt: true, pages: [{ lines: ["Locked"] }] });
  await page.getByLabel("Resume").setInputFiles({
    name: "locked.pdf",
    mimeType: "application/pdf",
    buffer: lockedPdf,
  });
  await expect(page.getByRole("status")).toContainText(/password-protected/i, { timeout: 10_000 });

  // Uploading a real PDF prefills empty fields without overwriting a typed email.
  const customEmail = `custom-${tag}@example.com`;
  await page.getByLabel("Email").fill(customEmail);
  await page.getByLabel("Resume").setInputFiles({
    name: `nadia-${tag}.pdf`,
    mimeType: "application/pdf",
    buffer: pdfBuffer,
  });
  await expect(page.getByRole("status")).toContainText("Prefilled", { timeout: 10_000 });
  await expect(page.getByLabel("Full name")).toHaveValue("Nadia Hassan");
  await expect(page.getByLabel("Email")).toHaveValue(customEmail);
  await expect(page.getByLabel("Phone")).toHaveValue("+1 212-555-0144");

  await page.getByRole("button", { name: new RegExp(`Add to ${job.title}`) }).click();
  await expect(page).toHaveURL(/\/candidates\/[0-9a-f-]+$/i, { timeout: 20_000 });
  await expect(page.getByText(recSkill)).toBeVisible();

  const [saved] = await db.select({ id: candidates.id }).from(candidates).where(eq(candidates.email, customEmail));
  if (saved) createdCandidateIds.push(saved.id);

  // Replacing with a password-protected PDF on the profile saves the file and displays the failure visibly.
  await page.getByLabel("Resume file").setInputFiles({
    name: "locked-profile.pdf",
    mimeType: "application/pdf",
    buffer: lockedPdf,
  });
  await page.getByRole("button", { name: "Replace resume" }).click();
  await expect(page.getByText(/password-protected/i).first()).toBeVisible({ timeout: 15_000 });
});

test("backfill parses existing unparsed uploads, skips quarantined files, and is idempotent", async () => {
  const tag = randomUUID().slice(0, 8);
  const keyword = `BackfillToken${tag}`;
  const pdf = buildPdf({ pages: [{ compress: true, lines: ["Backfill Candidate", `backfill-${tag}@example.com`, keyword] }] });
  const keyClean = await storage.put(pdf, ".pdf");
  const keyQuarantined = await storage.put(pdf, ".pdf");
  storedKeys.push(keyClean, keyQuarantined);

  const [cleanRow] = await db
    .insert(candidates)
    .values({
      fullName: `Backfill Clean ${tag}`,
      email: `backfill-clean-${tag}@example.com`,
      resumeKey: keyClean,
      resumeName: "legacy.pdf",
      resumeScanStatus: "clean",
    })
    .returning({ id: candidates.id });
  const [quarantinedRow] = await db
    .insert(candidates)
    .values({
      fullName: `Backfill Quarantined ${tag}`,
      email: `backfill-quarantined-${tag}@example.com`,
      resumeKey: keyQuarantined,
      resumeName: "held.pdf",
      resumeScanStatus: "quarantined",
    })
    .returning({ id: candidates.id });
  createdCandidateIds.push(cleanRow.id, quarantinedRow.id);

  const first = await backfillParsedResumes();
  expect(first.ids).toContain(cleanRow.id);

  const [cleanAfter] = await db
    .select({ text: candidates.resumeText, status: candidates.resumeParseStatus })
    .from(candidates)
    .where(eq(candidates.id, cleanRow.id));
  expect(cleanAfter.status).toBe("parsed");
  expect(cleanAfter.text).toContain(keyword);

  const [quarantinedAfter] = await db
    .select({ text: candidates.resumeText, status: candidates.resumeParseStatus, err: candidates.resumeParseError })
    .from(candidates)
    .where(eq(candidates.id, quarantinedRow.id));
  expect(quarantinedAfter.status).toBe("skipped");
  expect(quarantinedAfter.err).toBe("scan_blocked");
  expect(quarantinedAfter.text).toBeNull();

  // Rerunning backfill skips both already-processed rows.
  const second = await backfillParsedResumes();
  expect(second.ids).not.toContain(cleanRow.id);
});
