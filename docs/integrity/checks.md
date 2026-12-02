# Integrity checks: what each one can and cannot establish

Tracking: [#214](https://github.com/PennyATS/PennyATS/issues/214), Phase 1 [#215](https://github.com/PennyATS/PennyATS/issues/215). Design: [architecture.md](architecture.md).

An integrity finding is an **observation that needs a person to look**. It is not a determination that anyone did something wrong, and PennyATS never rejects a candidate, moves a stage, or contacts a candidate because of one. There is no score, probability, or ranking. Severity is only `info` (context) or `needs_review` (please look).

This page is generated from the same text the rules carry in code (`RuleMeta` in `packages/integrity/src/rules.ts`). It lists only checks that exist. Planned checks are in the architecture document.

## Shipped in the package

| Rule | Default severity | Can establish | Cannot establish |
| --- | --- | --- | --- |
| `phone.shared` | info | The same phone number was entered on two or more candidate records in this workspace. | That the records belong to the same person, or that anyone gave false information. Households, agencies, recruiters, and shared office lines legitimately share numbers. |
| `profile_url.shared` | needs_review | The same professional profile address was entered on two or more candidate records in this workspace. | Who owns the profile, or that any information is false. A person may have been added twice, or a recruiter may have entered a link for the wrong record. |

Status: the rules and normalizers are implemented and unit tested in `packages/integrity`. They are **not yet wired into the application**: there is no database table, no apply or import hook, and no UI. That arrives with the adapter PR under #215.

## How matching works

- **Phone numbers** are compared as digits after removing formatting, a leading `+1` or `1`, and an extension. Numbers that are too short or too long, all one digit, or obvious placeholders such as `1234567890` are ignored, because many unrelated people type them.
- **Profile URLs** are compared after ignoring the scheme, letter case, `www.` and `m.`, country subdomains of LinkedIn, trailing slashes, query strings, and fragments. For GitHub only the user segment is compared. A bare host such as `linkedin.com` is not a profile.
- **Email addresses** are unique per candidate in PennyATS, so the same email is the same record and is not a finding. A Gmail alias key (dots and plus tags folded) exists for later weak-signal rules.

## Deliberate non-findings

These are expected in normal hiring and never produce a finding by themselves:

- The same person applying again, or to another job.
- Shared contact details inside a household or agency (shown at most as `info`).
- A common resume template or similar wording.
- Overlapping employment dates.

## Idempotency

Each finding has a stable key built from the rule id, rule version, subject, related records, and a hash of the matched value. Running a check twice produces the same keys, so storing results can update a row instead of duplicating it. Evidence stores a short hash of the matched value, not the value itself.

## Storage, access, and retention (shipped in PR B)

- Each check is recorded as a run (`completed`, `partial` when a rule could not run, or `failed`). A run that did not complete is shown as "the check could not fully run", never as clean, and a rule that errored leaves its earlier findings untouched.
- A finding that a later run no longer observes becomes `not_observed`. It is kept, not deleted, so review history survives. A finding a person has reviewed, dismissed, or resolved keeps that decision.
- Evidence rows point at related records. Deleting that person removes the link instead of leaving their id behind. Matched values are stored only as a short hash.
- Who can see what: `integrity.view` to read, `integrity.review` to review or re-run, `integrity.configure` to change rule settings. Admin and Head of Talent have all three; TA Manager and Recruiter have view and review; Coordinator, Hiring Manager, Interviewer, and Executive have none, and no hiring team role grants any. Everything is limited to candidates the viewer can see, and another record's name appears only if the viewer can see that record too.
- The audit log records manual re-runs, runs that failed or opened something new, reviews, rule-setting changes, and submission-event purges. Entries hold ids and counts only: no names, contact details, matched values, or review notes.
- Submission events (reserved for the volume rule in a later PR) are purged after 90 days by `pnpm privacy:purge`.
- The candidate data export includes this candidate's runs, findings (with a count of related records, not who they are), reviews, document fingerprints, and submission events.

## What these checks do not do

No AI is involved. Nothing here detects AI-written resumes, infers protected characteristics, analyses faces, voices, or accents, or compares candidates across organizations.
