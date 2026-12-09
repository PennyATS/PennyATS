/**
 * End-to-end test for the webhook "Send test" button (#275) and the HRIS webhook listener in
 * `examples/hris/push-hires.ts`: clicking "Send test" in Settings > API and webhooks delivers a
 * signed synthetic `hire.created` payload (`data.test: true`), the example listener verifies
 * `PennyATS-Signature` and acknowledges without calling Gusto, and the audit log records it.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { desc, eq } from "drizzle-orm";
import { auditLog, webhookDeliveries, webhooks } from "@pennyats/db";
import { expect, newClientContext, test } from "./fixtures";
import { newWebhookSecret, sealWebhookSecret } from "../../src/lib/webhooks";
import { db } from "./api-helpers";

const APP_URL = "http://127.0.0.1:3100";
const examplesDir = join(__dirname, "../../../../examples");

test("webhook Send test button delivers a signed synthetic hire.created event to the HRIS listener and audits it (#275)", async ({
  browser,
}) => {
  const secret = newWebhookSecret();
  let listenerStderr = "";

  const child: ChildProcess = spawn(
    process.execPath,
    ["--import", "tsx", "hris/push-hires.ts", "--provider", "gusto", "--port", "0"],
    {
      cwd: examplesDir,
      env: {
        ...process.env,
        PENNYATS_URL: APP_URL,
        PENNYATS_API_KEY: "pats_unused_on_synthetic_test",
        WEBHOOK_SECRET: secret,
        GUSTO_COMPANY_ID: "synthetic-company",
        GUSTO_ACCESS_TOKEN: "synthetic-token",
        GUSTO_BASE_URL: "http://127.0.0.1:1", // Unreachable: proves `data.test: true` never calls Gusto.
      },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );

  let hookId: string | null = null;
  let context: Awaited<ReturnType<typeof newClientContext>> | null = null;

  try {
    const boundPort = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`example hris listener did not start:\n${listenerStderr}`)), 30_000);
      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        clearTimeout(timer);
        reject(new Error(`example hris listener exited early (code=${code}, signal=${signal}):\n${listenerStderr}`));
      };
      const onError = (err: Error) => {
        clearTimeout(timer);
        reject(err);
      };
      child.once("exit", onExit);
      child.once("error", onError);
      child.stderr!.on("data", (chunk: Buffer) => {
        listenerStderr += chunk.toString();
        const match = /listening on http:\/\/127\.0\.0\.1:(\d+)\/webhooks/.exec(listenerStderr);
        if (match) {
          clearTimeout(timer);
          child.off("exit", onExit);
          child.off("error", onError);
          resolve(Number(match[1]));
        }
      });
    });

    const targetUrl = `http://127.0.0.1:${boundPort}/webhooks`;
    const [hook] = await db
      .insert(webhooks)
      .values({
        url: targetUrl,
        events: ["application.created"],
        secretEncrypted: sealWebhookSecret(secret),
      })
      .returning();
    hookId = hook.id;

    context = await newClientContext(browser, { viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    await page.goto("/login");
    await page.getByLabel("Email").fill("admin@example.com");
    await page.getByLabel("Password").fill("pennyats-demo");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).not.toHaveURL(/\/login/);

    await page.goto("/settings/api");
    const row = page.locator("tr", { hasText: targetUrl });
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "Send test" }).click();

    await expect
      .poll(
        async () => {
          const [delivery] = await db
            .select()
            .from(webhookDeliveries)
            .where(eq(webhookDeliveries.webhookId, hook.id))
            .orderBy(desc(webhookDeliveries.createdAt))
            .limit(1);
          return delivery?.status === "delivered" && delivery.event === "hire.created" && delivery.payload.test === true;
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    await expect.poll(() => listenerStderr.includes("verified synthetic test event"), { timeout: 10_000 }).toBe(true);

    const recentAudits = await db.select().from(auditLog).orderBy(desc(auditLog.createdAt)).limit(10);
    const tested = recentAudits.find((a) => a.action === "webhook_tested" && a.data.webhook_id === hook.id);
    expect(tested).toBeTruthy();
    expect(tested?.data.event).toBe("hire.created");
  } finally {
    child.kill();
    if (context) await context.close();
    if (hookId) await db.delete(webhooks).where(eq(webhooks.id, hookId));
  }
});
