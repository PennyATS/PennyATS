# Integrity checks: what each one can and cannot establish

Tracking: [#214](https://github.com/PennyATS/PennyATS/issues/214), Phases 1 [#215](https://github.com/PennyATS/PennyATS/issues/215) and 2 [#217](https://github.com/PennyATS/PennyATS/issues/217). Design: [architecture.md](architecture.md).

An integrity finding is an **observation that needs a person to look**. It is not a determination that anyone did something wrong, and PennyATS never rejects a candidate, moves a stage, or contacts a candidate because of one. There is no score, probability, or ranking. Severity is only `info` (context) or `needs_review` (please look).

This page is generated from the same text the rules carry in code (`RuleMeta` in `packages/integrity/src/rules.ts`). It lists only checks that exist. Planned checks are in the architecture document.

## Shipped in the package

| Rule | Default severity | Can establish | Cannot establish |
| --- | --- | --- | --- |
| `phone.shared` | info | The same phone number was entered on two or more candidate records in this workspace. | That the records belong to the same person, or that anyone gave false information. Households, agencies, recruiters, and shared office lines legitimately share numbers. |
| `profile_url.shared` | needs_review | The same professional profile address was entered on two or more candidate records in this workspace. | Who owns the profile, or that any information is false. A person may have been added twice, or a recruiter may have entered a link for the wrong record. |

| `candidate.possible_duplicate` | needs_review (info for an email alias) | Another record has the same name (ignoring case, accents, and word order) and the same phone number or profile link, or an email address that differs only by Gmail dots or a plus tag. | That the duplicate is deliberate or that anything is untrue. People reapply, change email addresses, and get added by more than one recruiter. Two people can share a name and a household phone. An email alias alone is only context. |
| `document.identical` | info | A file with exactly the same bytes was uploaded on two candidate records that carry the same name. | Who wrote the document, or that anything is untrue. The same person may have been added twice or may have reapplied with another email address. A shared template alone does not match, because the bytes of two different resumes differ. |
| `document.identical_other_identity` | needs_review | A file with exactly the same bytes was uploaded on two candidate records that carry different names. | Intent, or that anyone acted in bad faith. A recruiter may have attached the same file to the wrong record, a sourcing agency may submit one document for several people, or a name may have been shortened or changed. |
| `submission.rate` | info | More applications arrived from this email address, or from one network address, than the configured limit within the window. | That the applicant is a bot or acted in bad faith. A person may apply to many roles, and offices, schools, and shared networks send many people from one address. Network addresses are stored only as a keyed hash. |
| `resume_text.identical` | needs_review (info for the same name) | After ignoring case, punctuation, spacing, and formatting, the resume text on two records is word for word the same. Only resumes of at least 60 words are compared. | Who wrote it, or that anyone acted in bad faith. The same person may have been added twice, or one resume may have been attached to the wrong record. Records that share the uploaded file are left to the `document.*` rules. |
| `resume_text.similar` | info | Most five-word phrases in this resume (85% by default, configurable from 70% to 99%) also appear in the resume on a record with a different name. The share is an estimate. | Copying, or who wrote either document. Templates, resume writers, bootcamps, and colleagues produce very similar text. Never more than info, and never reported between records with the same name. |
| `resume_text.shared_passage` | info | A line or bullet of at least 25 words appears word for word in the resume on a record with a different name. | Copying, or that the experience is untrue. Colleagues describe shared work in the same words, and job descriptions get reused. Never more than info. |

Status: the rules, normalizers, storage, permissions, and the apply, add-candidate, import, API, and resume-upload hooks are implemented and tested. The Integrity tab and review list ship in Phase 2 (see "Reviewing observations" below). Email confirmation is a separate flow and is not a rule (see "Email confirmation" below).

## How matching works

- **Phone numbers** are compared as digits after removing formatting, a leading `+1` or `1`, and an extension. Numbers that are too short or too long, all one digit, or obvious placeholders such as `1234567890` are ignored, because many unrelated people type them.
- **Profile URLs** are compared after ignoring the scheme, letter case, `www.` and `m.`, country subdomains of LinkedIn, trailing slashes, query strings, and fragments. For GitHub only the user segment is compared. A bare host such as `linkedin.com` is not a profile.
- **Email addresses** are unique per candidate in PennyATS, so the same email is the same record and is not a finding. For `gmail.com` and `googlemail.com` only, dots and a plus tag are folded into an alias key, and a match is `info`, never more. Other providers are not folded.
- **Names** are compared after ignoring case, accents, punctuation, and word order ("Ortega, Ana" equals "Ana Ortega"). A one-word name never matches, and a name alone is never a finding: it must come with the same phone number or profile link.
- **Documents** are compared by the SHA-256 of the uploaded file. Only identical bytes match, so two people who used the same template do not. The digest and size are stored; the file is never copied. Files uploaded before this shipped have no digest and are not compared. Evidence keeps a 16-character prefix of a hash of the digest, not the digest.
- **Submission volume** counts applications logged by the public apply form: per email address (one candidate record) and per network address within a window. Defaults: 24 hours, more than 8 per email, more than 20 per network address. Organizations can change all three under `integrity_rules` (the engine clamps them to a safe range). The network address is stored only as an HMAC keyed with `INTEGRITY_HASH_SECRET` (or `AUTH_SECRET`); with neither set, or when the address is unknown, nothing is stored. A reapplication is logged but is never a finding unless it crosses the limit. A workspace-wide surge is not a per-candidate observation and is not reported here.

## Resume text (Phase 2, #217)

The text checks compare the resume text PennyATS already stores (`candidates.resume_text`) with other records in the same workspace. Nothing leaves the server, no AI is involved, and no Postgres extension is needed.

- **How text is compared.** Text is lowercased, accents, punctuation, and zero-width characters are removed, and spacing is collapsed, so the same words in another file format or layout match. Three things are stored per candidate, as 16-character hashes only, never the text: one hash of the whole normalized text, 16 band hashes of a 64-value MinHash signature over five-word phrases, and one hash per line or bullet of 25 words or more (at most 200). They live in `candidate_text_fingerprints`, are rebuilt on every check, and are deleted with the candidate.
- **Finding candidates to compare.** Identical text and passages are looked up by hash. For similarity, any record sharing a band hash is a candidate; at most 50 such records (those sharing the most bands) have their signature recomputed from their text to estimate the share of phrases in common.
- **Limits.** Resumes under 60 words are never compared: short texts and templates look alike by chance (the synthetic seed's four-line resumes are below this on purpose). Input is cut at 200,000 characters and 20,000 distinct phrases before any work, so a huge or hostile document costs milliseconds.
- **What is left out.** Records with the same name are never reported as similar or sharing passages, because that is usually the same person reapplying with an updated resume. Identical text is reported only by `resume_text.identical`, and records that share the uploaded file only by the `document.*` rules.
- **Existing records.** Records added before this shipped have no text hashes until they are checked. After upgrading, run `pnpm integrity:backfill-text` once (add `--check` to also run a check for each record it indexes). It skips records already indexed, so it is safe to rerun.

### Decision record

- **pg_trgm is not used.** It is not enabled on every managed Postgres, row-level security and bring-your-own Postgres must keep working, and five-word phrases suit long documents better than character trigrams. The pure TypeScript path in `packages/integrity/src/text.ts` covers the need, so the optional accelerator was not built.
- **MinHash over SimHash.** MinHash estimates the share of phrases in common, which is easy to explain in a sentence ("about 90% of the five-word phrases") and to set a threshold on.
- **Not analyzed.** PennyATS stores no structured employment dates or answers about claimed experience, so overlapping-dates and claim-consistency checks have nothing to read and were not built. They need structured data first.

### Performance (measured on the seed)

Measured on the local seeded database (1,413 candidates; the 1,380 with resume text were temporarily given 350-word synthetic resumes, 1 in 50 a copy and 1 in 50 a near-copy of an earlier one, then restored):

| Measure | Result |
| --- | --- |
| Index all 1,380 resumes (`backfillTextFingerprints`) | 2.2 s, 23,460 hash rows |
| One full check, every rule, per candidate | median 77 ms, p95 83 ms, max 117 ms |
| Band lookup query | 0.25 ms, index scan on `(kind, value)` |
| Planted: 27 copies and 27 near-copies | 55 identical-text and 56 similar-text observations (each pair is observed on both records); no shared-passage observations |

## Deliberate non-findings

These are expected in normal hiring and never produce a finding by themselves:

- The same person applying again, or to another job.
- Shared contact details inside a household or agency (shown at most as `info`).
- A common resume template or similar wording (similar text under another name is at most `info`; under the same name it is nothing).
- Overlapping employment dates.

## Idempotency

Each finding has a stable key built from the rule id, rule version, subject, related records, and a hash of the matched value. Running a check twice produces the same keys, so storing results can update a row instead of duplicating it. Evidence stores a short hash of the matched value, not the value itself.

## Storage, access, and retention (shipped in PR B)

- Each check is recorded as a run (`completed`, `partial` when a rule could not run, or `failed`). A run that did not complete is shown as "the check could not fully run", never as clean, and a rule that errored leaves its earlier findings untouched.
- A finding that a later run no longer observes becomes `not_observed`. It is kept, not deleted, so review history survives. A finding a person has reviewed, dismissed, or resolved keeps that decision.
- Evidence rows point at related records. Deleting that person removes the link instead of leaving their id behind. Matched values are stored only as a short hash.
- Who can see what: `integrity.view` to read, `integrity.review` to review or re-run, `integrity.configure` to change rule settings. Admin and Head of Talent have all three; TA Manager and Recruiter have view and review; Hiring Manager has view only, which covers only the candidates on jobs they are on the hiring team for; Coordinator, Interviewer, and Executive have none, and no hiring team role grants any. These are defaults: under "Who can see observations" on Settings > Integrity, anyone with `integrity.configure` can turn see and review on or off for TA Manager, Recruiter, Coordinator, Hiring Manager, and Interviewer (stored as the `integrity_access` setting, audited, applied on each person's next request). Admin and Head of Talent always keep all three, and Executive is not offered because it has no access to candidate records. Everything is limited to candidates the viewer can see, and another record's name appears only if the viewer can see that record too.
- The audit log records manual re-runs, runs that failed or opened something new, reviews, rule-setting changes, and submission-event purges. Entries hold ids and counts only: no names, contact details, matched values, or review notes.
- Submission events (used by `submission.rate`) are purged after 90 days by `pnpm privacy:purge`. Document fingerprints are removed when the candidate is deleted.
- The candidate data export includes this candidate's runs, findings (with a count of related records, not who they are), reviews, document fingerprints, submission events, and email confirmation links (without the token hash).

## Email confirmation (shipped in PR D)

A candidate can be sent a one-time link that confirms the email address on their record is theirs. It is a status shown next to the observations, not a rule: an unconfirmed address is never a finding.

- **What it shows:** the person who opened the link and pressed Confirm controls that address.
- **What it does not show:** anything about a candidate who never confirmed. Most people are never sent a link, links land in spam, and people ignore email.
- The whole feature is **off by default**. An admin turns it on under Settings > Integrity; while it is off no link is sent and applying never needs a confirmed address. Sending also needs SMTP and `APP_URL`. With it on, a reviewer (`integrity.review`) can send a link for a candidate they can see, and admins can add an automatic link after each new application (also off by default, never to an existing candidate record). No second link goes to the same address within 10 minutes. The public demo never sends.
- Links work once and expire after 7 days. Only a SHA-256 of the token is stored. Opening the link shows a Confirm button and does nothing by itself, so mail scanners that fetch links cannot use it up. A link for an address the candidate no longer has does nothing.
- The email is recorded on the candidate's timeline with the link removed. Sending and confirming are audited with the candidate id only. Links are deleted with the candidate and included in their data export without the token hash.
- This flow lives in `apps/web/src/lib/email-verification.ts`, outside the integrity folder, because integrity modules must never send email.

## Settings, API, and MCP (shipped in PR D)

- **Settings > Integrity** (`integrity.configure`: Admin and Head of Talent) turns each check on or off, lowers a `needs_review` check to `info`, and sets thresholds within the range each rule allows. Only changes from the defaults are saved. Changes are audited and apply from the next check. A check can never be raised above its own default level.
- **API:** `GET /api/v1/candidates/{id}/integrity` with the `integrity:read` scope (`integrity.view`). Candidates and applications added through `/api/v1` are checked like the add-candidate form.
- **MCP:** the read-only `get_candidate_integrity` tool. Its description tells the assistant these are observations, not conclusions.

## Reviewing observations (Phase 2, #217)

- **Integrity tab** on each candidate (`/candidates/{id}/integrity`), next to Profile, for anyone with `integrity.view`. It shows each observation with its explanation, the other records involved (named only if the viewer can see them, otherwise counted), what the check can and cannot show, when it was first and last seen, and its review history. The tab shows the number of open observations.
- **Actions** (`integrity.review`): mark reviewed, resolve (with an optional note), dismiss as not an issue (a reason is required), and reopen. Recheck now runs the checks again; a person's decision survives a recheck. When email confirmation is on, reviewers can also send a confirmation link from here.
- **Integrity review list** (`/integrity`, under Candidates in the navigation): observations across every candidate the viewer can see, filtered by status (open by default), level, check, job, and first-seen date. Needs review comes first; there is no score to sort by. Links into a candidate carry the filters, and the tab has a Back to integrity review link.
- None of these screens changes an application, stage, or rejection. With the default access, interviewers, executives, and coordinators cannot open either page, and hiring managers see both read only, for their own jobs' candidates.

## What these checks do not do

No AI is involved. Nothing here detects AI-written resumes, infers protected characteristics, analyses faces, voices, or accents, or compares candidates across organizations.
