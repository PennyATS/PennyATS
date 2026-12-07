# Contributing to PennyATS

Thanks for helping. PennyATS is an open source applicant tracking system for founders and small teams, so the bar is: simple to self-host, easy to understand, and careful with candidate data.

## Before you start

- Planned work lives in [issues](https://github.com/PennyATS/PennyATS/issues) on the [roadmap board](https://github.com/orgs/PennyATS/projects/1). Comment on an issue before starting something big, so work isn't duplicated.
- Security problems: don't open an issue. See [SECURITY.md](SECURITY.md).

## Where to start

- **Developers:** Read the [README](README.md), run the app with synthetic seed data, and pick a focused issue. Possible first contributions include [more README screenshots and a demo GIF](https://github.com/PennyATS/PennyATS/issues/9), [a hiring manager field when creating a job](https://github.com/PennyATS/PennyATS/issues/22), or [a light/dark theme toggle](https://github.com/PennyATS/PennyATS/issues/30). Discuss the scope on the issue before starting.
- **Recruiters:** Try the hiring flow with made-up candidates and [report a bug](https://github.com/PennyATS/PennyATS/issues/new/choose) or [suggest an improvement](https://github.com/PennyATS/PennyATS/issues/new/choose). Tell us what you were trying to do, what you expected, and where you got stuck. Keep real candidate details out of reports and screenshots.

## Setup

You need Node 22+ and pnpm (`corepack enable` installs the right version), plus any Postgres database.

```bash
pnpm install
cp .env.example .env        # set DATABASE_URL
pnpm db:migrate
pnpm db:seed                # demo data and login: admin@example.com / pennyats-demo
pnpm dev
```

## Checks to run

Every pull request must pass the **fast gate** CI runs on every PR ([#295](https://github.com/PennyATS/PennyATS/issues/295)):

```bash
pnpm typecheck
pnpm test
pnpm build
```

If you change something users can see, also try it in the browser and say what you tested in the pull request.

### Deep CI and browser/database integration tests

Use a disposable local Postgres database whose name ends in `_test`. For example, start a temporary container with `docker run --rm -e POSTGRES_USER=pennyats -e POSTGRES_PASSWORD=pennyats -e POSTGRES_DB=pennyats_test -p 127.0.0.1:5432:5432 postgres:18`, then set `TEST_DATABASE_URL` to `postgres://pennyats:pennyats@127.0.0.1:5432/pennyats_test`.

Run `pnpm --filter @pennyats/web exec playwright install chromium` once, then `pnpm test:integration`. The test command applies migrations, adds synthetic seed data, starts the app, and checks the sign-in, application, pipeline, and scorecard flow in Chromium. Never point it at a real instance.

Pre-launch ([#241](https://github.com/PennyATS/PennyATS/issues/241), [#289](https://github.com/PennyATS/PennyATS/issues/289), [#295](https://github.com/PennyATS/PennyATS/issues/295)): Docker, demo, one-click deploy, backup restore, and the full Playwright suite run **nightly**, on demand (Actions → CI → Run workflow), on push to `main`, or on a ready (non-draft) PR labelled `run-deep-ci` or `run-integration`. CodeQL stays on every PR (required on `main`). Add a deep label only for auth, permissions, RLS, pipeline, apply, privacy, or encryption changes. Keep the PR draft while iterating; mark it ready when the suite should run. Ordinary UI PRs should not carry those labels.

## How the project works

- **Postgres only**, through Drizzle. Change `packages/db/src/schema.ts`, run `pnpm db:generate`, and commit the generated migration.
- **Minimal dependencies.** Prefer a small, typed helper over a new package. Explain any new dependency in the pull request.
- **Every page, server action, and API route checks access itself.** Use `requireUser()` and the role helpers in `apps/web/src/lib/permissions.ts`. Interviewers only see jobs they're on the hiring team for; use the helpers in `lib/hiring.ts` for any query that lists jobs, candidates, or applications.
- **Candidate data.** New tables holding candidate data must be deleted with the candidate (`onDelete: "cascade"`) and included in the data export in `lib/privacy.ts`.
- **AI is optional.** The app must work fully without an AI key. AI features go through `lib/ai.ts`, hide themselves when AI is off, and never send names they don't need.
- **Logic in pure functions** where possible (`lib/*.ts`), with tests next to them (`*.test.ts`, run with Node's built-in test runner).
- **No real candidate data** anywhere: code, tests, screenshots, or issues. Use made-up names and `example.com` addresses.

## Pull requests

- Keep them focused on one change, and reference the issue (`Closes #123`).
- Write commit messages that explain why, not just what.
- User-facing text should be plain and short.
