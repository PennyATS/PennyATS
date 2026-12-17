# Agent instructions

These are the canonical development workflow rules for Codex, Claude Code, Cursor, Gemini, Antigravity, and GitHub Copilot. Agent-specific instruction files point here; preserve their project-specific guidance.

## Preserve and isolate work

- Before editing, inspect the current branch, worktrees, uncommitted and untracked files, unpushed commits, stashes, related PRs and CI, and existing instructions. Do not discard, overwrite, reset, or stash another contributor's work without authorization.
- Use a dedicated branch or worktree for each task. Inspect shared files before changing them. Do not force-push or rewrite another agent's commits, or silently take ownership of unfinished work.
- Never put secrets, credentials, real candidate data, database dumps, or unrelated changes in a commit or PR. Never push incomplete work directly to `main`.

## Incremental checkpoints

- Commit and push each coherent implementation milestone, or after about 10–15 minutes of active implementation, whichever comes first. Do not defer all commits until the task is done.
- Checkpoint before expensive tests, lengthy refactors, and additional implementation phases. Run relevant lightweight verification and inspect staged changes before committing.
- Label incomplete checkpoints clearly in commit messages and draft PR descriptions. Open a draft PR early.
- At every meaningful checkpoint, update the issue or PR with the branch, latest pushed commit SHA, completed and remaining acceptance criteria, tests and results, known failures or blockers, and recommended next action. Make each update usable as a final handoff if the agent stops unexpectedly.
- If work stops unfinished, leave a handoff comment and keep the issue In Progress.

## Definition of done

A task is complete only when its acceptance criteria are satisfied, required verification passes, changes are committed and pushed, its PR is merged, and the issue and project board reflect the result. Do not automatically close a broad parent issue when a PR completes only part of it; reference the parent and track remaining criteria separately.

## Merging

The owner does not review code, so the safeguards are the fast gate, your own review, and the nightly deep suite (#295). Merging is your job, not the owner's.

1. **Review your own diff before you merge.** Read the whole diff as a skeptical reviewer. For changes to auth, permissions, row-level security, encryption, migrations, the apply flow, or anything that handles candidate data, also run a code review (the `code-review` skill, or a subagent with no stake in the code) and fix what it finds. State in the PR what you reviewed and what you ran. Never claim a check you did not run.
2. **When the PR is ready, merge it on the fast gate.** That gate is typecheck, unit tests, build, plus the required security checks (dependency review, CodeQL, secret scan). Enable auto-merge (`gh pr merge <number> --auto --merge`) and **stop**; do not poll CI or burn the session waiting. If auto-merge is off, merge yourself once those checks are green. Do not leave a finished PR waiting for the owner.
3. **Never bypass a failing fast-gate check.** No `--admin`, no weakening or skipping scanners to get green. A failing check is a problem to fix. If a failure is unrelated to your change, show the evidence in the PR and comment on the issue tracking the flake.
4. **Only merge your own PR.** Do not merge another agent's PR on its behalf unless the owner asked you to.
5. **After merging**, update the issue and the roadmap board, and note any follow-up work as a new issue.

### Deep CI (not every PR)

The browser/database integration suite runs on every ready (non-draft), non-docs-only PR, nightly, and on `workflow_dispatch` (#241). Docker Compose, demo smoke, one-click deploy smoke, and backup restore run **nightly**, on `workflow_dispatch`, or on ready PRs labelled `run-deep-ci` (#289, #295, #301). None run on drafts or on every push to `main`. CodeQL stays on every PR because it is a required check on `main`.

- **Do not auto-add** `run-integration` or `run-deep-ci`. Default is the fast gate plus nightly. Labelling re-burns the deep suite and often fails for unrelated flakes (#298 on #253).
- Add a deep label only when a human explicitly asks, or when Nightwatch / a fixer is deliberately re-running coverage. Topic alone (auth, pipeline, apply, etc.) is **not** enough to self-label.
- Prefer running the affected integration specs locally when you care about coverage before merge.
- Do not babysit deep CI. Unattended reds on nightly / labelled runs are for Nightwatch (or a morning fixer), not a coding-agent wait loop.
- Do not put wall-clock timing thresholds in integration tests: shared GitHub runners are too noisy for them.
- **One fix attempt per failure signature.** When a check you are waiting on fails, read the log and fix once. If the same error appears twice, stop, comment on the PR and issue with the log excerpt, add `blocked`, and move on. Do not re-run hoping for a pass or re-dispatch against the same red job (#304).
- A test that fails twice with no real bug is quarantined to the nightly suite under its own issue; it does not stay in the fast gate.
- A red nightly or labelled deep run should leave exactly one `ci-red` issue per failure signature, closed by the next green run. Fix from that issue.
- Timing benchmarks go in `*.benchmark.spec.ts`: the normal run skips them, and the non-required nightly `benchmark` job runs them (`PLAYWRIGHT_BENCHMARK=1`), recording timings and failing only well past a recorded baseline (about 2x).
- Nightwatch (`.github/workflows/nightwatch.yml`) turns a red nightly into one `ci-red` issue per failure signature and closes it on the next green run. No paid service; add an LLM monitor only if script triage proves too weak.
- Playwright in CI uses `retries: 2`, a timeout on every step, and uploads traces on failure.
- Remove `run-integration` and `run-deep-ci` from a PR after one green deep run, and never leave them on a draft PR.

## Issue tracking

Create a detailed GitHub issue for every user prompt about this repository, including fixes, features, design changes, questions, and follow-up requests. Create separate issues when one prompt contains distinct requests. Do this before starting implementation whenever GitHub is available.

Each issue must capture the user's request and context, the intended scope, concrete acceptance criteria, and how the result will be verified. Update the issue with material decisions and the final outcome. If issue creation is temporarily unavailable, prepare the issue details and create it as soon as access returns. Link the issue in the response to the user.

## Board status

Move the issue to **In Progress** on the PennyATS roadmap project board as soon as you are assigned it or start on it, before you write any code. Never leave an issue in Todo while you are working on it. Move it to **Done** when its pull request merges and the issue closes. The board statuses are Todo, In Progress, and Done.

If you cannot update the board, comment "Starting work" on the issue and say so in your reply. If you stop before finishing, leave a handoff comment on the issue and keep it In Progress, so the next agent or person knows it was started.

## Commit attribution

When ChatGPT Codex materially contributes to a commit, keep the human contributor as the primary Git author and add this trailer at the end of the commit message, after a blank line:

`Co-authored-by: ChatGPT Codex <199175422+chatgpt-codex-connector[bot]@users.noreply.github.com>`

Add the trailer only to commits containing ChatGPT Codex work. Preserve any other applicable co-author trailers. Do not rewrite existing commits solely to add attribution.

## Roadmap

Read [ROADMAP.md](ROADMAP.md) before planning or proposing work. It holds the long-term direction, including the agent-ready API and MCP server, security and compliance goals, and careers-page parity, with links to the GitHub issues. The issues and the GitHub project board are the live source of truth for status. When a request changes the direction, update ROADMAP.md in the same pull request.

## Agent-owned migrations (mandatory)

- Never require Allen to manually execute database migrations, SQL scripts, schema pushes, or data backfills. The implementing agent owns generating, executing through approved tooling or automation, verifying, and reporting migrations.
- Include committed migration files, compatibility safeguards, repeatable execution where feasible, and verification. Prefer automated deployment-time execution with explicit failure handling; deployment alone is not proof of migration.
- Preserve data. Obtain Allen's explicit approval before destructive production changes; plan backups and recovery where warranted.

- **Check Composio explicitly before asking Allen to perform a migration manually.** Composio is an available integration/orchestration option for accessing authorized database, hosting, and deployment services. Discover its connected actions and permissions, and use it when appropriate to execute or coordinate the migration. Do not assume Composio has a particular connection or capability without checking; if unavailable, try other approved direct integrations and automation paths.
- Do not bypass permissions or invent credentials. If access is unavailable, automate everything possible and clearly mark the migration blocked, identifying the authorization needed rather than delegating commands to Allen.
- Do not claim completion until the intended environment is migrated and verified.
