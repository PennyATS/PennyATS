/** Webhook event names. Kept apart from webhooks.ts so pure code (the API schemas) can import them. */
export const WEBHOOK_EVENT_NAMES = ["application.created", "application.stage_changed", "scorecard.submitted", "hire.created", "hire.updated", "hire.started", "hire.completed", "hire.no_show", "hire.cancelled", "candidate.merged"] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENT_NAMES)[number];

export const WEBHOOK_EVENT_DESCRIPTIONS: Record<WebhookEvent, string> = {
  "application.created": "Someone applied, or a candidate was added to a job.",
  "application.stage_changed": "An application moved to another stage.",
  "scorecard.submitted": "A scorecard was submitted or edited.",
  "hire.created": "An application was hired and its hire record was created.",
  "hire.updated": "A hire's details changed, or it was reopened.",
  "hire.started": "Day 1 was confirmed for a hire.",
  "hire.completed": "A hire was marked completed.",
  "hire.no_show": "A hire did not show up.",
  "hire.cancelled": "A hire was cancelled. The application stays hired until someone changes it.",
  "candidate.merged": "Two candidate profiles were merged. The payload has the surviving and the merged-away candidate ids only.",
};
