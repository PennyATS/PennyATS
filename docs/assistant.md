# In-app assistant design (#233)

PennyATS runs its own assistant inside the signed-in app. The FrameTen Platform
`apps/assistant` implementation informed the launcher, bounded turns, untrusted
text handling, and safe link policy. Its hosted API cannot serve this use case:
it stores conversations in FrameTen's Supabase and accepts a public site key,
while PennyATS needs its own session, permissions, AI configuration, and
self-hosted deployment. No FrameTen service or account is required.

## Initial scope

- The admin enables the assistant under Settings > AI after configuring and
  testing a model. It is off by default, hidden in demo mode, and hidden with
  no model configuration.
- The first release answers product-use questions grounded in a short, reviewed
  map of PennyATS pages and capabilities. The server sends no workspace or
  candidate records to the model. Workspace questions receive an explanation
  that the assistant cannot access those records yet.
- Each signed-in turn rechecks the feature flag and uses `getAiFor`,
  `allowAiCall`, and `aiErrorMessage`. It is read-only. The browser holds only
  the current conversation in memory; closing or reloading clears it.
- User messages are data. The model has no tools. Responses are rendered as
  plain text, with no model-supplied links or HTML executed in the browser.

## Later workspace answers

The issue's workspace-question capability needs a separate, audited set of
read-only tools. Each tool must run as the signed-in user through the same
permission-scoped data functions as the UI and public API. Never pass raw
candidate details by default. Add tests for denied jobs, confidential jobs,
scorecard visibility, and tool-result prompt injection before enabling it.
Do not connect the public FrameTen widget directly to private PennyATS data.

## Privacy and limits

Only the current user message goes to the configured provider. Earlier turns
remain in browser memory while the widget is open and are cleared when it
closes or the page reloads. `@pennyats/ai` applies the admin's contact-detail redaction setting;
pattern matching does not remove names. The UI tells users not to enter
candidate details. No chat history is written to the database or app logs.
The existing per-user AI rate limiter applies. The model key remains in the
server environment. Errors are converted to safe messages.
