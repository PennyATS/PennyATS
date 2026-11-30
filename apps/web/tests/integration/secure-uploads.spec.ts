import { eq } from "drizzle-orm";
import { candidates } from "@pennyats/db";
import { expect, test } from "@playwright/test";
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
