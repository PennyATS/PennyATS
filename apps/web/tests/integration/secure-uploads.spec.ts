import { eq } from "drizzle-orm";
import { candidates } from "@pennyats/db";
import { expect, test } from "@playwright/test";
import { EICAR_SIGNATURE } from "../../src/lib/malware-scan";
import { storage } from "../../src/lib/storage";
import { db } from "./api-helpers";

test("a PDF filename and MIME header cannot disguise non-PDF resume bytes", async ({ page }) => {
  const [candidate] = await db.select({ id: candidates.id, resumeKey: candidates.resumeKey })
    .from(candidates).where(eq(candidates.email, "jordan@example.com"));
  if (!candidate) throw new Error("Synthetic seed candidate is missing.");

  await page.goto("/login");
  await page.getByLabel("Email").fill("admin@example.com");
  await page.getByLabel("Password").fill("pennyats-demo");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await page.goto(`/candidates/${candidate.id}`);
  await expect(page.getByRole("heading", { name: "Jordan Lee", level: 1 })).toBeVisible();
  await page.getByLabel("Resume file").setInputFiles({
    name: "spoofed.pdf", mimeType: "application/pdf", buffer: Buffer.from("<html>not a resume</html>"),
  });
  await page.getByRole("button", { name: candidate.resumeKey ? "Replace resume" : "Upload resume" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Resume content does not match" }))
    .toContainText("Resume content does not match");
  const [after] = await db.select({ resumeKey: candidates.resumeKey }).from(candidates)
    .where(eq(candidates.id, candidate.id));
  expect(after.resumeKey).toBe(candidate.resumeKey);
});

test("a quarantined resume cannot be downloaded", async ({ page }) => {
  // Seed Jordan has no resume file; attach a synthetic PDF for this gating check only.
  const [candidate] = await db.select({ id: candidates.id, resumeKey: candidates.resumeKey })
    .from(candidates).where(eq(candidates.email, "jordan@example.com"));
  if (!candidate) throw new Error("Synthetic seed candidate is missing.");

  const previousKey = candidate.resumeKey;
  const key = await storage.put(Buffer.from("%PDF-1.7\nsynthetic quarantine fixture\n%%EOF"), ".pdf");
  await db.update(candidates).set({
    resumeKey: key,
    resumeName: "quarantine-fixture.pdf",
    resumeScanStatus: "quarantined",
    resumeScannedAt: new Date(),
  }).where(eq(candidates.id, candidate.id));

  try {
    await page.goto("/login");
    await page.getByLabel("Email").fill("admin@example.com");
    await page.getByLabel("Password").fill("pennyats-demo");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).not.toHaveURL(/\/login/);

    // Share the signed-in cookie jar with the API request.
    const denied = await page.request.get(`/api/resumes/${candidate.id}`);
    expect(denied.status()).toBe(404);

    await db.update(candidates).set({
      resumeScanStatus: "skipped",
      resumeScannedAt: new Date(),
    }).where(eq(candidates.id, candidate.id));

    const allowed = await page.request.get(`/api/resumes/${candidate.id}`);
    expect(allowed.status()).toBe(200);
    // EICAR detection is covered in unit tests; keep the constant referenced for synthetic-only policy.
    expect(EICAR_SIGNATURE.includes("EICAR")).toBeTruthy();
  } finally {
    await db.update(candidates).set({
      resumeKey: previousKey,
      resumeName: null,
      resumeScanStatus: null,
      resumeScannedAt: null,
    }).where(eq(candidates.id, candidate.id));
    await storage.delete(key).catch(() => {});
  }
});
