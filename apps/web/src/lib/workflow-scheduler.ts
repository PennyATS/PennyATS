import { db } from "./db";
import {
  handleAssignInterviewerAction,
  handleEmailAction,
  handleNotificationAction,
  handleTagAction,
  handleWebhookAction,
} from "./workflow-actions";
import { drainWorkflows, type WorkflowHandlers } from "./workflow-worker";

export const workflowHandlers: WorkflowHandlers = {
  tag: handleTagAction,
  email: handleEmailAction,
  notification: handleNotificationAction,
  webhook: handleWebhookAction,
  assign_interviewer: handleAssignInterviewerAction,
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
