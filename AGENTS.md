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

When your PR is ready, enable auto-merge on it (`gh pr merge <number> --auto --merge`) and stop; do not wait for CI or poll it. GitHub merges it when the required checks pass. If the repository has auto-merge turned off, say so in your final message instead of using `--admin` or any other way around the checks, and leave the PR open for the owner. Never merge a PR you have not read, never merge another agent's PR on its behalf, and never bypass a failing check. The browser and database integration suite runs nightly and on PRs labelled `run-integration` (#241): add that label to a PR that touches auth, permissions, the pipeline, or the apply flow.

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
