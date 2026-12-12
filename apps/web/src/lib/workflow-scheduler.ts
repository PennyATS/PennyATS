import { db } from "./db";
import { handleTagAction } from "./workflow-actions";
import { drainWorkflows, type WorkflowHandlers } from "./workflow-worker";

export const workflowHandlers: WorkflowHandlers = {
  tag: handleTagAction,
};
const state = globalThis as typeof globalThis & { workflowWorkerStarted?: boolean };

export function startWorkflowWorker() {
  if (state.workflowWorkerStarted) return;
  state.workflowWorkerStarted = true;
  async function tick() {
    try {
      await drainWorkflows(db(), workflowHandlers);
    } catch {
      console.error("Workflow worker could not process its queue.");
    } finally {
      setTimeout(tick, 15_000).unref();
    }
  }
  setTimeout(tick, 1000).unref();
}
