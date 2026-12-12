# Workflow execution

The staff server drains the workflow queue every 15 seconds when connected through the restricted app role (`APP_DATABASE_URL`). Compose configures this connection. Each worker processes up to 100 steps per tick. Workers coordinate through Postgres, and pending work survives restarts.

The live hiring transaction matches the event against enabled rules and snapshots matching actions into the run log before commit. One database transaction covers the hiring change, its event/rule keys and its queued steps. Imports and integrity checks do not publish hiring events. The SLA producer is reserved for #310.

Admins can list rules through `GET /api/v1/workflow-rules` (`workflow:read`) and the MCP tool `list_workflow_rules`. Both are read only. They return the rule id, name, enabled state, scope, and trigger, and they follow the caller's job visibility. Webhook URLs, email addresses, template bodies, and run payloads are left out. Creating and editing rules stays in Admin.

Executions are attributed to the system. Access is bounded by the approving user's current permissions, the rule's job scope and the action's named permission. An organization-wide rule covers non-confidential jobs. Each change to a rule invalidates its previous generation. Workers finish the current transaction before a concurrent pause returns.

Transient failures retry up to five total attempts, with jittered backoff. Queue items expire after 24 hours and run records expire after 90 days. Actions run in order. A permanent failure remains visible while later independent steps can proceed. Database effects and their results commit together. Transport actions use a stable step ID for their delivery record and need a delivery-time check before sending.
