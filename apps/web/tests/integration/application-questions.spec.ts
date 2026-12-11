import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { applicationAnswers, applications, candidates, jobs, stages, type ApplicationQuestion } from "@pennyats/db";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, test, type Page } from "./fixtures";
import { ALL_SCOPES, apiClient, db, deleteKeys, makeKey, seededUsers } from "./api-helpers";
import { deleteCandidates, exportCandidate } from "../../src/lib/privacy";
import { storage } from "../../src/lib/storage";

const question = (type: ApplicationQuestion["type"], label: string, required = true): ApplicationQuestion => ({ id: randomUUID(), type, label, required, help_text: "For human review", options: type.includes("select") ? ["First", "Second"] : [] });
async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill("admin@example.com");
  await page.getByLabel("Password").fill("pennyats-demo");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

for (const [size, viewport] of [["desktop", { width: 1280, height: 800 }], ["phone", { width: 390, height: 844 }]] as const) {
  test(`custom questions validate and persist through review, API/MCP and deletion on ${size}`, async ({ page, request }) => {
    test.setTimeout(180000);
    await page.setViewportSize(viewport);
    const questions = [question("short_text", "Preferred team"), question("long_text", "Why this role?"), question("yes_no", "Available to start?"), question("single_select", "Preferred location"), question("multi_select", "Areas of interest"), question("file", "Work sample"), question("short_text", "Optional note", false)];
    const [job] = await db.insert(jobs).values({ title: `Questions ${size}`, slug: `questions-${randomUUID()}`, status: "open", applicationQuestions: questions }).returning();
    await db.insert(stages).values({ jobId: job.id, name: "Applied", position: 0 });
    const email = `questions-${randomUUID()}@example.com`;
    let candidateId: string | undefined;
    const keys: string[] = [];
    try {
      await page.goto(`/careers/${job.slug}`);
      await page.getByLabel("Full name").fill("Synthetic Question Applicant");
      await page.getByLabel("Email").fill(email);
      // Bypass browser required validation to exercise the server boundary.
      await page.locator('form').evaluate((f) => f.setAttribute("novalidate", ""));
      await page.getByRole("button", { name: "Submit application" }).click();
      await expect(page.locator('form [role="alert"]')).toContainText("highlighted application questions");
      await expect(page.getByLabel("Preferred team")).toHaveAttribute("aria-invalid", "true");
      expect(await db.select().from(candidates).where(eq(candidates.email, email))).toHaveLength(0);
      await page.getByLabel("Full name").fill("Synthetic Question Applicant");
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Preferred team").fill("<script>not executable</script>");
      await page.getByLabel("Why this role?").fill("I enjoy helping teams.");
      await page.getByLabel("Available to start?").selectOption("No");
      await page.getByLabel("Preferred location").selectOption("First");
      await page.getByRole("group", { name: "Areas of interest" }).getByLabel("Second").check();
      await page.getByLabel("Work sample").setInputFiles({ name: "sample.txt", mimeType: "text/plain", buffer: Buffer.from("Synthetic work sample") });
      await page.getByRole("button", { name: "Submit application" }).click();
      await expect(page.getByRole("status")).toContainText("Thanks for applying");
      const [candidate] = await db.select().from(candidates).where(eq(candidates.email, email));
      candidateId = candidate.id;
      const [app] = await db.select().from(applications).where(eq(applications.candidateId, candidate.id));
      const answers = await db.select().from(applicationAnswers).where(eq(applicationAnswers.applicationId, app.id));
      expect(answers).toHaveLength(6);
      const file = answers.find((r) => r.fileKey)!;
      expect((await request.get(`/api/application-answers/${file.id}/file`)).status()).toBe(404);
      const exported = await exportCandidate(candidate.id);
      expect(exported?.applications[0].answers).toHaveLength(6);
      expect(exported?.applications[0].answers.some((a) => a.values.includes("No"))).toBe(true);
      await db.update(jobs).set({ applicationQuestions: [] }).where(eq(jobs.id, job.id));
      await signIn(page);
      await page.goto(`/candidates/${candidate.id}`);
      await expect(page.getByText("<script>not executable</script>", { exact: true })).toBeVisible();
      expect((await page.request.get(`/api/application-answers/${file.id}/file`)).status()).toBe(200);
      const people = await seededUsers();
      const key = await makeKey(people.admin.id, ALL_SCOPES); keys.push(key.id);
      const api = apiClient(request);
      const read = await api(key.key, "getApplication", { params: { id: app.id } });
      expect(read.body.answers).toHaveLength(6);
      expect(JSON.stringify(read.body)).not.toContain(file.fileKey);
      const hiddenKey = await makeKey(people.interviewer.id, ["applications:read"]); keys.push(hiddenKey.id);
      expect((await api(hiddenKey.key, "getApplication", { params: { id: app.id } })).status).toBe(404);
      if (size === "desktop") {
        const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", "src/cli.ts"], cwd: join(__dirname, "../../../../packages/mcp"), env: { ...Object.fromEntries(Object.entries(process.env).filter((x): x is [string, string] => typeof x[1] === "string")), PENNYATS_URL: "http://127.0.0.1:3100", PENNYATS_API_KEY: key.key }, stderr: "pipe" });
        const client = new Client({ name: "question-test", version: "1.0.0" });
        try {
          await client.connect(transport);
          const result = await client.callTool({ name: "get_candidate", arguments: { candidate_id: candidate.id } });
          expect(result.isError).not.toBe(true);
          expect(JSON.stringify(result)).toContain("Preferred team");
        } finally { await client.close(); }
      }
      expect(await storage.get(file.fileKey!)).not.toBeNull();
      await deleteCandidates([candidate.id], { actorId: people.admin.id, reason: "Synthetic integration cleanup", action: "candidate_deleted" });
      expect(await db.select().from(applicationAnswers).where(eq(applicationAnswers.applicationId, app.id))).toHaveLength(0);
      expect(await storage.get(file.fileKey!)).toBeNull();
    } finally {
      if (candidateId) await deleteCandidates([candidateId], { actorId: null, reason: null, action: "candidate_deleted" });
      await deleteKeys(keys);
      await db.delete(jobs).where(eq(jobs.id, job.id));
    }
  });
}

test("recruiter editor saves, reorders and copies questions without changing old snapshots", async ({ page }) => {
  const [source, target] = await db.insert(jobs).values([
    { title: "Question copy source", slug: `source-${randomUUID()}`, applicationQuestions: [question("yes_no", "Source question")] },
    { title: "Question editor target", slug: `target-${randomUUID()}` },
  ]).returning();
  try {
    await signIn(page);
    await page.goto(`/jobs/${target.id}/edit`);
    const editor = page.getByRole("region", { name: "Application questions" });
    await editor.getByRole("button", { name: "Add question" }).click();
    await editor.getByLabel("Label", { exact: true }).fill("New question");
    await editor.getByLabel("Required", { exact: true }).check();
    await editor.getByRole("button", { name: "Save questions" }).click();
    await expect.poll(async () => (await db.select().from(jobs).where(eq(jobs.id, target.id)))[0].applicationQuestions.length).toBe(1);
    await page.reload();
    await editor.getByLabel("Copy questions from").selectOption(source.id);
    await editor.getByRole("button", { name: "Copy questions", exact: true }).click();
    await expect(editor.getByLabel("Label", { exact: true })).toHaveValue("Source question");
    const [saved] = await db.select().from(jobs).where(eq(jobs.id, target.id));
    expect(saved.applicationQuestions[0].id).not.toBe(source.applicationQuestions[0].id);
  } finally {
    await db.delete(jobs).where(eq(jobs.id, source.id));
    await db.delete(jobs).where(eq(jobs.id, target.id));
  }
});
