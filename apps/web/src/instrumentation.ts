import { getOrigins } from "@/lib/origins";

/**
 * Validate the two origins when the server starts (#333). A malformed value stops the server with one
 * readable message instead of producing broken links later. Warnings (for example plain http in
 * production) are logged and shown on Settings > Domain.
 */
export async function register() {
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const origins = getOrigins();
  for (const warning of origins.warnings) console.warn(`[pennyats] ${warning}`);
  if (origins.errors.length > 0) {
    throw new Error(`Invalid origin configuration:\n- ${origins.errors.join("\n- ")}`);
  }
  if (process.env.NEXT_RUNTIME === "nodejs" && (process.env.APP_DATABASE_URL || process.env.DATABASE_URL)) {
    const { startWorkflowWorker } = await import("./lib/workflow-scheduler");
    startWorkflowWorker();
  }
}
