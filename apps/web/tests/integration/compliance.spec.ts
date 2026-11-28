import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { candidates, createDb, privacyRequests } from "@pennyats/db";
import { expect, test } from "@playwright/test";

const db = createDb(process.env.TEST_DATABASE_URL);

test("privacy request tracks a deadline and deletion disposition without retaining identity", async ({ page }) => {
  const [candidate] = await db.insert(candidates).values({ fullName: "Request Test", email: `request-${randomUUID()}@example.com` }).returning({ id: candidates.id });
  let requestId = "";
  try {
    await page.goto("/compliance/requests");
    await expect(page).toHaveURL(/\/login$/);
    await page.getByLabel("Email").fill("admin@example.com");
    await page.getByLabel("Password").fill("pennyats-demo");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Home", level: 1 })).toBeVisible();
    await page.goto("/compliance/requests");
    await expect(page.getByRole("heading", { name: "Candidate data requests" })).toBeVisible();
    await page.getByLabel("Candidate ID").fill(candidate.id);
    await page.getByLabel("Type").selectOption("deletion");
    const tomorrow = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    await page.getByLabel("Due date (UTC)").fill(tomorrow);
    await page.getByRole("button", { name: "Record request" }).click();
    await expect(page.getByRole("status")).toContainText("Request recorded");
    const [request] = await db.select().from(privacyRequests).where(eq(privacyRequests.candidateId, candidate.id));
    requestId = request.id;
    expect(request.kind).toBe("deletion");
    expect(request.status).toBe("open");
    expect(request.dueAt.toISOString().slice(0, 10)).toBe(tomorrow);
    await page.locator(`[data-request-id="${requestId}"]`).getByRole("button", { name: "Save" }).click();
    await expect(page.locator(`[data-request-id="${requestId}"]`).getByRole("alert")).toContainText("Delete the candidate first");
    await db.delete(candidates).where(eq(candidates.id, candidate.id));
    await page.reload();
    await expect(page.locator(`[data-request-id="${requestId}"]`)).toContainText("Record deleted");
    await page.locator(`[data-request-id="${requestId}"]`).getByRole("button", { name: "Save" }).click();
    await expect.poll(async () => (await db.select().from(privacyRequests).where(eq(privacyRequests.id, request.id)))[0].status).toBe("completed");
  } finally {
    await db.delete(candidates).where(eq(candidates.id, candidate.id));
    if (requestId) await db.delete(privacyRequests).where(eq(privacyRequests.id, requestId));
  }
});
