# Supported releases and maintenance policy

This document is the policy for [#197](https://github.com/PennyATS/PennyATS/issues/197), part of [#176](https://github.com/PennyATS/PennyATS/issues/176). It says what the maintainers intend to support and what they will publish as evidence. It is **not** a service level agreement, a support contract, a certification, or a promise of response times. PennyATS is pre-1.0 and maintained by a small team; where a commitment does not exist yet, this document says **planned**.

## Status vocabulary

The words match [ROADMAP.md](../ROADMAP.md#status-and-evidence-30-november-2026): **planned** (no merged implementation), **in progress**, **merged** (code or docs on `main`), **verified** (a stated passing test in a stated environment), and **production ready** (only after the applicable operational evidence is complete). Nothing here is **production ready**, and the drills in [Evidence](#evidence-for-each-release) are **planned**, not verified.

## Supported releases

| Line | Status | What that means |
| --- | --- | --- |
| `main` | Supported (pre-1.0) | Fixes land here first. Run the latest `main` or the latest tagged release. |
| Tagged releases `v0.x` | **No tagged release has been published yet.** Only a test tag exists. | Once one is, only the newest tag is supported; older pre-1.0 tags get no backports. Upgrade to the newest. |
| `1.x` and later | **Planned** | When 1.0 ships, this section will be rewritten to name which minor lines receive security fixes and for how long. No such commitment exists today. |

Pre-1.0, any release may include breaking changes to configuration, database schema, the public API, and webhooks. Breaking changes are called out in release notes. The open data format has its own, stricter [compatibility policy](schema/README.md#compatibility-policy) (semantic versioning; minor versions never break readers).

## Security fixes and disclosure

Reporting is private, through the repository's Security tab, as described in [SECURITY.md](../SECURITY.md#reporting-a-vulnerability).

What the maintainers do or intend today:

- Acknowledge a report. SECURITY.md says "within a few days"; that is a goal, not a guarantee.
- Fix on `main`, cut a release when a tagged release line exists, and credit the reporter unless they prefer otherwise.
- Intend to publish a GitHub Security Advisory for fixed issues that affect users. No advisory has been published yet.

What is **planned**, not committed:

- Target fix times by severity. No timeline is promised until the maintainers have handled enough reports to know what they can meet.
- A coordinated disclosure window (for example, a fixed number of days before publication). Today disclosure happens when a fix is available, or earlier by agreement with the reporter.
- A CVE request process for confirmed vulnerabilities.

**Backporting.** Pre-1.0 there is nothing to backport to: users are expected to move to the newest release. Backports to older minor lines are **planned** for 1.x and will be stated per line.

## Dependency maintenance

Merged today (see [`.github/dependabot.yml`](../.github/dependabot.yml) and [`.github/workflows/security.yml`](../.github/workflows/security.yml)):

- Dependabot proposes npm, GitHub Actions, and Docker base image updates weekly. Minor and patch npm updates are grouped. Actions are pinned to commit SHAs.
- Pull requests run dependency review (new dependencies with known high or critical vulnerabilities fail), CodeQL, and secret scanning. The security workflow also runs weekly.
- Updates are reviewed and merged by hand; auto-merge is off and CI must be green to merge.

Not yet true:

- There is no committed turnaround for reviewing Dependabot PRs, and no written policy for runtime end-of-life (Node, Postgres). Self-hosters should not assume the project tracks upstream support windows for them.
- A named maintenance owner and a failure path for stalled dependency or release automation are **planned**. Until then, the repository owner is the only maintainer and a failing release or Dependabot workflow may sit unattended.

## Upgrading, rolling back, and compatibility

**Upgrade.** Follow [Upgrades and migrations](deploy.md#upgrades-and-migrations): back up the database and uploads, pull the new code or image, run the stack. The `migrate` service applies pending migrations before the app starts and blocks startup on failure.

**Rollback.** Migrations are forward-only; there are no down migrations. Rolling back to an older version after a migration has run means restoring the backup you took before upgrading, then running the older code. Plan for that, and test the restore (see [backup and recovery](backup-recovery.md)) before you need it. Rolling back application code alone against a migrated database is unsupported.

**Compatibility.** Pre-1.0, assume nothing is stable except what is documented as versioned:

- The [open data format](schema/README.md#compatibility-policy) follows semantic versioning with a stated reader policy. Use it to move data between versions or instances.
- The public REST API (`/api/v1`) and its [OpenAPI document](api/openapi.json) are versioned by path, but pre-1.0 changes may still occur; read release notes.
- Webhook event shapes and MCP tools may change pre-1.0.

Upgrade one release at a time where practical, and read release notes for each. A tested multi-version upgrade path is **planned**.

## Incident response runbook outline

This is an outline for operators, not a completed runbook. The detailed, provider-specific version is **planned**. Self-hosters own their incident response; the maintainers cannot see or reach your instance.

1. **Detect.** Your monitoring ([operational readiness](operations-readiness.md), logs, provider alerts) or a user report.
2. **Contain.** Take the app offline or restrict network access if candidate data may be exposed. Revoke affected sessions and API keys, and rotate secrets (`AUTH_SECRET`, database credentials, integration secrets; see [encryption](encryption.md) for key rotation).
3. **Assess.** Use the audit log to see which accounts and API keys acted. Establish what data was reachable.
4. **Recover.** Restore from a known-good backup into an isolated instance first ([backup and recovery](backup-recovery.md)); never overwrite production blindly.
5. **Notify.** Candidate and regulator notification duties depend on your jurisdiction and role as data controller. See [compliance](compliance.md); this is not legal advice.
6. **Report upstream.** If the cause is a PennyATS vulnerability, report it privately through the Security tab.
7. **Review.** Write down what happened, what changed, and what you will test next time.

## What self-hosters are responsible for

The maintainers ship software. Operators run it. You are responsible for:

- applying upgrades and security fixes promptly, and subscribing to repository releases and security advisories;
- TLS, network exposure, firewalling, and private database and storage access;
- host, database, and storage encryption at rest, and custody of `AUTH_SECRET` and any `PENNYATS_SECRET_KEYS`;
- scheduled backups, off-host encrypted retention, and restore drills;
- monitoring and alerting, log retention, and capacity;
- supported runtimes (Node, Postgres, the container host) and their patching;
- scheduling `pnpm privacy:purge` and `pnpm webhooks:deliver`;
- incident response and any legal notification duties;
- verifying release artifacts before deploying them ([how](../SECURITY.md#verifying-a-release)).

## Evidence for each release

Merged today, via [`release.yml`](../.github/workflows/release.yml) on a `v*` tag: a signed container image and source archive (Sigstore keyless), build provenance, SPDX SBOMs, and `SHA256SUMS`, with a CI `verify` job that checks them. This has run only against a test tag. No real release has been verified by an operator.

**Planned** for each release, published with its notes:

- the commit, CI run, and test suites that passed (unit, integration, browser), with their environments;
- a disposable-installation upgrade from the previous release and a restore-based rollback, with the result recorded;
- the dependency and vulnerability scan results at release time;
- known limitations and breaking changes.

**Planned** and separate: a reproducible load-test scenario with environment, results, and limitations for stated deployment sizes. No performance or capacity figure is published, and none should be quoted until it is. Website and README support claims must match this document; until the evidence above exists, they should not claim long-term support, uptime, or capacity.

## Changing this policy

Edit this file in a pull request that also updates [ROADMAP.md](../ROADMAP.md) if the status of [#197](https://github.com/PennyATS/PennyATS/issues/197) changes. Move an item from planned to merged only when the thing exists, and to verified only with a stated passing test and environment.
