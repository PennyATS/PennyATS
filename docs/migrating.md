# Migrating to and from PennyATS

This guide walks a founder, recruiter, or admin through moving hiring history into PennyATS from **Greenhouse**, **Ashby**, **Lever**, or a spreadsheet—and moving everything out of PennyATS whenever you choose.

- Comparing costs and hosting tradeoffs first? Read [Why PennyATS, and how to start](why-pennyats.md).
- Starting without an existing ATS? Read [Starting from scratch](getting-started-hiring.md).
- Moving between two PennyATS servers? Jump to [Moving out or between PennyATS instances](#moving-out-or-between-pennyats-instances).

---

## Before you start

1. **Keep a full archive of your old ATS.** CSV reports cover tabular candidate and application history, not binary resume attachments or full email threads. Download a complete backup from your outgoing vendor while your contract is active and store it in encrypted, access-controlled storage.
2. **Create your jobs and pipeline stages in PennyATS first.** Open **Jobs → New job** and set up each active or historical job you plan to import into, along with its pipeline stages (for example `Applied`, `Recruiter Screen`, `Technical Interview`, `Onsite`, `Offer`). Stage and job names match case-insensitively during import.
3. **Back up PennyATS before a large import.** If your instance already holds live hiring data, run a [database and uploads backup](backup-recovery.md) first. CSV imports have no one-click undo, though every created candidate receives a batch tag so you can filter the batch immediately.

---

## What transfers via CSV import

| Data | Greenhouse CSV | Ashby CSV | Lever CSV | Notes |
| --- | --- | --- | --- | --- |
| Candidate name, email, phone, location | Yes | Yes | Yes | Matched on lowercase email; existing candidate profiles are reused rather than overwritten. |
| LinkedIn profile URL | Yes (`Social Media` / `Website`) | Yes (`LinkedIn Profile URL`) | Yes (extracted from `Links`) | Must be a valid `http://` or `https://` URL. |
| Source & tags | Yes (`Source`, `Tags`) | Yes (`Source`, `Tags`) | Yes (`Sources` / `Origin`, `Tags`) | Merged with an automatic batch tag such as `#imported-ashby-2026-12`. |
| Job, current stage, status, applied date | Yes | Yes | Yes | Unmapped stages fall back to the job's first stage with a preview warning. |
| Rejection / archive reason & note | Yes (`Rejection reason`, `Rejection note`) | Yes (`Archive Reason`, `Archive Reason Note`) | Yes (`Archive Reason`) | Stored on the application and recorded as a `rejected` timeline event. |
| Stage transition history | Partial (`Last Stage change`, `Rejection date`) | Partial (`Started At`, `Archived At`, `Hired At`, or stage transition columns) | Yes (`Stage Name` + `Entered Stage Event At (UTC)` rows, `Stage Entered At (UTC)`) | Populates the candidate timeline and funnel / time-in-stage reports. |
| Candidate notes | Optional mapped column | Not in Custom List CSV (API / PDF only); optional mapped column | Not in CSV (JSON export / API only); optional mapped column | Deterministic IDs prevent duplicate notes on re-run. |
| Interview scorecards | Not in Essential Candidate Report (Harvest API only) | `Average Overall Recommendation` saved as note; structured scorecards require 1–4 ratings + author email | Separate dynamic-form `Feedback` CSV; unverified columns saved as notes if mapped | PennyATS never invents ratings; unstructured feedback is saved as a note with a preview warning. |
| Binary resume files & email threads | Not in CSV | Not in CSV | Not in CSV | Upload active candidates' resumes on their PennyATS profile as needed. |

---

## Step-by-step vendor guides

### 1. Moving from Greenhouse

**Verified against official documentation on December 7, 2026:**
- [Essential candidate report – Greenhouse Support](https://support.greenhouse.io/hc/en-us/articles/360042740232-Essential-candidate-report) (updated November 30, 2026)
- [Greenhouse Harvest API Reference](https://docs.greenhouse.io/harvest.html)

#### How to export from Greenhouse
1. In Greenhouse Recruiting, click **Candidates** in the top navigation bar (requires Job Admin permissions to view and edit candidates).
2. **Important filter check:** By default, Greenhouse's All Candidates view shows **only active applications on open jobs**. In the left filter panel, include **Rejected** / **Hired** statuses and **Closed** jobs if you want your full hiring history.
3. Click **Generate Report** at the top of the list and choose **Email as XLS**, then confirm **Email Export**.
   - *Why Email as XLS?* Viewing in-app caps at 1,000 applications and omits custom candidate fields and custom rejection questions; the emailed `.xlsx` spreadsheet includes them.
4. Open the emailed spreadsheet in Excel, Numbers, or Google Sheets and export/save a working copy as **UTF-8 CSV (`.csv`)**. If you have more than 500 rows, split the CSV into 500-row batches (keeping the header row at the top of each file).

#### Verified Greenhouse columns recognized by the `Greenhouse` preset
Greenhouse's Essential candidate report outputs one row per candidate application with these documented default headers:

- **Name:** `First name`, `Last name`
- **Email:** `Email (work)`, `Email (home)`, `Email (other)` *(PennyATS checks the mapped email column first and automatically falls back across Greenhouse's work/home/other email columns when one is blank)*
- **Phone:** `Phone (mobile)`, `Phone (work)`, `Phone (home)`, `Phone (other)`, `Phone (Skype)` *(with automatic fallback across phone columns)*
- **Links & Location:** `Social Media`, `Website (personal)`, `Website (portfolio)` (extracts LinkedIn URL when present); `Address (home)`, `Address (work)`, `Office location(s)`
- **Job & Attribution:** `Applied for`, `Source` (also `Sourcing strategy`, `Credited to`), `Tags`
- **Pipeline & Outcome:** `Stage`, `Status`, `Application date`, `Last Stage change`, `Rejection date`, `Rejection reason`, `Rejection note`, `Offer date`, `Start date`

*Not in Greenhouse's spreadsheet:* Interview scorecards and general activity-feed notes live only in the [Greenhouse Harvest API](https://docs.greenhouse.io/harvest.html) (`GET /v1/candidates`, `GET /v1/applications`, `GET /v1/applications/{id}/scorecards`, `GET /v1/candidates/{id}/activity_feed`). If you flatten notes into an extra `Notes` column before importing, you can map it in Step 2 of the importer.

---

### 2. Moving from Ashby

**Verified against official documentation on December 7, 2026:**
- [How do I export candidate data? – Ashby Knowledge Base](https://docs.ashbyhq.com/how-do-i-export-candidate-data)
- [Ashby Subject & Field Definitions – Ashby Analytics Glossary](https://docs.ashbyhq.com/ashby-subject-and-field-definitions)
- [Ashby Developer API Reference](https://developers.ashbyhq.com/reference/introduction) (`candidate.list`, `application.list`, [`application.listHistory`](https://developers.ashbyhq.com/reference/applicationlisthistory), [`applicationFeedback.list`](https://developers.ashbyhq.com/reference/applicationfeedbacklist), [`candidate.listNotes`](https://developers.ashbyhq.com/reference/candidatelistnotes))

#### Plan and format availability
- **Custom List CSV reports** require Ashby **Legacy Plus, Plus, or Enterprise**. Ashby's documentation marks Custom Reports as **unavailable on the Foundations plan**. (On Foundations, contact Ashby support for an offboarding export or export via an Ashby API key if enabled on your plan.)
- **Individual profile exports** (**Candidate Profile → More → Export Candidate Data**) download a **PDF** for single data-subject requests, not a bulk CSV.
- **Bulk resumes** cannot be exported in-app in Ashby; contact Ashby support if you need a bulk resume archive.

#### How to export from Ashby
1. In Ashby, go to **Reports → Build → Custom List**.
2. Choose **`Job Consideration`** as the report subject so each row represents one candidate's application to one job (choose `Candidates` only if you are importing into a single fallback job in PennyATS).
3. Under **Fields to Show**, add the documented fields you want to carry over:
   - From **Candidate**: `Name`, `Email Address (Primary, Personal)` (or `Email Address(es)`), `Phone Number (Primary, Personal)`, `LinkedIn Profile URL`, `Location`, `Tags`
   - From **Job Consideration**: `Job` (or `Applied via Job Posting`), `Current Interview Stage Name`, `Current Interview Stage Type`, `Outcome` (or `Outcome with Archive Reason`), `Source`, `Started At`, `Archive Reason`, `Archive Reason Type`, `Archive Reason Note`, `Archived At`, `Hired At`, `Average Overall Recommendation`
4. Clear restrictive date or active-only filters so historical archived and hired considerations are included.
5. Scroll to **Results** and click **Export CSV**. Split files above 500 data rows into batches, keeping the header row.

#### Verified Ashby columns recognized by the `Ashby` preset
- **Identity & Contact:** `Name` / `Candidate`, `Email Address (Primary, Personal)` / `Email Address(es)` / `Email Address`, `Phone Number (Primary, Personal)`, `LinkedIn Profile URL`, `Location`, `Tags`
- **Pipeline & Dates:** `Job` / `Applied via Job Posting`, `Current Interview Stage Name`, `Source` / `Sources`, `Started At` / `Added At`
- **Outcome & Dispositions:**
  - `Outcome` (`Lead`, `Active`, `Archived`, `Hired`) and `Outcome with Archive Reason` (`Lead`, `Active`, `Rejected by Org`, `Rejected by Candidate`, `Rejected Other`, `Hired`)
  - `Current Interview Stage Type` (`Lead`, `Application Review`, `Active`, `Hired`, `Archived`)
  - `Archive Reason Type`: `Rejected by candidate` maps automatically to PennyATS status **`withdrawn`**; `Rejected by org` and `Other` (when archived) map to **`rejected`**.
  - `Archive Reason` + `Archive Reason Note` populate the application's rejection reason and timeline event at `Archived At` (or `Hired At` for hires).
- **Stage transitions & feedback:**
  - Ashby's `Interview Stage Transition` report subject (`From Interview Stage Name`, `To Interview Stage Name`, `Entered At`, `Left At`, `Outcome`, `Archive Reason`) is a separate report subject from `Job Consideration`.
  - Ashby's `Average Overall Recommendation` on `Job Consideration` is an aggregate number across interviewers rather than one interviewer's scorecard; when mapped to **Interview feedback**, PennyATS preserves it as a candidate note and warns you in the preview rather than fabricating a single-author scorecard.

---

### 3. Moving from Lever

**Verified against official documentation on December 7, 2026:**
- [Visual Insights: Exports – Lever Help Center](https://help.lever.co/hc/en-us/articles/20087364938013-Visual-Insights-Exports)
- [Lever Data Exports – Lever Help Center](https://help.lever.co/s/article/Lever-Data-Exports)
- [Lever Postings & Data API Documentation](https://hire.lever.co/developer/documentation)

#### How to export from Lever
1. Sign in to Lever as a **Super Admin** or **Admin** with Visual Insights export permissions.
2. Open **Visual Insights → Exports** (or open the **Opportunities** export template / dashboard tile menu **⠇ → Download data → CSV**).
3. Select the **Opportunities** data export, choose your full date range (including archived and hired opportunities), and download the **CSV**.
4. If the file has more than 500 data rows, split it into 500-row batches while keeping all rows for the same `Opportunity ID` in the same batch so multi-stage history stays together.

#### Verified Lever columns recognized by the `Lever` preset
Lever's **Opportunities Data Export** CSV uses these documented headers:

- **Identity & Contact:** `Contact Name`, `Emails` *(first valid email used)*, `Phones` *(first phone used)*, `Location`, `Links` *(first `http(s)://...linkedin.com/...` URL extracted automatically)*, `Tags`
- **Posting & Attribution:** `Posting Title`, `Sources` (falling back to `Application Sources` or `Origin`), `Applied At (UTC)` (falling back to `Created At (UTC)` for sourced candidates)
- **Current Stage & Stage History:**
  - `Current Stage Name` and `Stage Entered At (UTC)`
  - `Stage Name` and `Entered Stage Event At (UTC)`: when Lever exports one row per stage event for the same `Opportunity ID` (or candidate email + `Posting Title`), PennyATS merges those rows into a single application with ordered `stage_changed` events on the timeline!
- **Status & Archive Reasons:**
  - `Hired At (UTC)` present (or `Archive Reason` = `Hired`) → **`hired`** (with a `hired` timeline event at `Hired At (UTC)`).
  - `Is Opportunity Archived` (`true` / `yes` / `1`) or `Archived At (UTC)` present → **`withdrawn`** when `Archive Reason` indicates candidate withdrawal (for example `Candidate withdrew` or `Declined offer`), otherwise **`rejected`** with `Archive Reason` saved on the application and timeline.

*Not in Lever's Opportunities CSV:* Per Lever's [Lever Data Exports](https://help.lever.co/s/article/Lever-Data-Exports) specification, **profile notes cannot be exported to CSV** (Lever exports notes only in **JSON** format during full data backups, or via `GET /v1/opportunities/:id/notes`). Interview feedback exports as a separate **Feedback** CSV (`Form ID`, `Form Name`, `Opportunity ID`, `Contact Name`, `Created at (UTC)`, `Opportunity Owner Name`, `Posting ID`, plus custom per-form columns).

---

### 4. Importing and verifying in PennyATS

1. Open **Candidates → Import** (`/candidates/import`).
2. **Choose your CSV file** (up to **2 MB** and **500 data rows** per file).
3. **Check the detected preset and column map.** PennyATS auto-detects **Greenhouse**, **Ashby**, or **Lever** when the header row matches a verified vendor layout unambiguously, or selects **Generic CSV** when headers are ambiguous. You can switch presets or remap any column by hand, and pick a fallback destination job for files without a job column.
4. **Review the dry-run preview before writing anything:**
   - **New candidates** — email addresses not yet in PennyATS (will be created and tagged with the batch tag, e.g. `#imported-ashby-2026-12`).
   - **Existing candidates** — email addresses already in PennyATS (their profile is reused; only new applications or new notes are added).
   - **Duplicates (skipped)** — rows repeated inside the CSV or applications already imported for that candidate and job.
   - **Skipped (invalid)** — rows missing a name or valid email, pointing at an unknown job or stage, or carrying an unreadable date, with exact row numbers and plain-language fixes.
   - **Warnings** — plain-language notices when unmapped stages default to a job's first stage, when unstructured feedback is saved as candidate notes, when formula-prefixed cells (`=`, `+`, `-`, `@`) will be neutralized on CSV re-export, and that imported records have no recorded privacy consent timestamp.
5. **Click Import ready rows** and check the final summary:
   - Click the batch tag link (for example `#imported-greenhouse-2026-12`) to open the exact imported candidates list and compare counts per job against your old ATS.
   - Open two or three imported profiles to spot-check current stage, timeline events, rejection reasons, and notes.
   - Re-running the same file is safe: duplicates are skipped automatically, and every import is recorded in **Admin → Audit log**.

---

## Privacy consent and data retention for imported candidates

- **No fabricated consent:** Exported CSVs from Greenhouse, Ashby, and Lever do not carry verifiable PennyATS privacy-notice consent timestamps (Ashby's glossary explicitly notes that application-form checkbox consent is not reflected in its consent report column). Imported candidates therefore have `consented_at = null`, and their profile displays *"No privacy notice consent recorded."*
- **If an imported candidate applies again later:** When they submit your public PennyATS apply form with consent enabled, PennyATS merges onto their existing email record and records their new `consented_at` timestamp.
- **How retention purge handles imported records:** PennyATS's retention rule (**Admin → Privacy**, or scheduled `pnpm privacy:purge`) never deletes candidates who have an **active** or **hired** application. For **rejected** and **withdrawn** candidates, retention measures inactivity from the latest historical timestamp on their record (imported application date, stage change, timeline event, note, or scorecard)—regardless of whether `consented_at` is set. If you have a 12-month retention policy and import a rejected candidate whose last activity was two years ago, they will appear immediately in the expired-candidates count on **Admin → Privacy** so you can review your retention setting before clicking **Delete now**.

---

## Documented vendor export gaps & synthetic samples needed for future importers

PennyATS does not guess vendor export formats that are not verified in public documentation. The following vendor-specific formats are isolated from the current CSV presets and would require a small **synthetic** sample file (using `@example.com` emails and fictional names only) before native parsing is added:

1. **Ashby Custom List joined-column prefixes & Feedback Form CSV:**
   - Verify whether a live Ashby tenant prefixes joined `Candidate` columns when exporting from the `Job Consideration` subject (for example `Candidate - Email Address (Primary, Personal)` vs `Email Address (Primary, Personal)`). Manual column mapping already handles any prefix today.
   - Verify exact headers and cell values of an Ashby `Feedback Form` Custom List CSV (specifically whether `Submitted By` exports an email address or display name only, and whether per-attribute 1–4 ratings can be included alongside `Overall Recommendation`).
2. **Lever Feedback CSV & full-backup Notes JSON:**
   - Verify exact headers beyond `Form ID`, `Form Name`, `Opportunity ID`, `Contact Name`, `Created at (UTC)`, `Opportunity Owner Name`, `Posting ID` in a synthetic Lever `Feedback` CSV, and provide a synthetic `notes.json` snippet from a Lever full data export if JSON note import is desired.
3. **Greenhouse Harvest API JSON archive:**
   - If direct import of Greenhouse scorecards and activity-feed notes is prioritized in a follow-up issue, provide a synthetic JSON sample matching `GET /v1/applications/{id}/scorecards` and `GET /v1/candidates/{id}/activity_feed`.

---

## Moving out or between PennyATS instances

Your hiring data is never locked into PennyATS. For backups, server migrations, or leaving PennyATS altogether, use the **open, versioned workspace export** ([`docs/schema/README.md`](schema/README.md)):

### Export everything
- **In the browser (Admin):** Go to **Admin → Privacy → Download all hiring data** (`/api/export/workspace`) to download `pennyats-export-YYYY-MM-DD.json`.
- **From a terminal:**
  ```bash
  pnpm data:export --out pennyats-export.json
  ```

### Import into a fresh PennyATS instance
Run database migrations on the new server, then import the JSON file in a single transaction:
```bash
pnpm db:migrate
pnpm data:import pennyats-export.json
```

### What round-trips in open format v1.1
- **Included and verified by automated round-trip tests:** Teammates (`people`, created deactivated without passwords on a fresh server until an admin reactivates them), jobs, pipeline stages, hiring teams and team roles, candidates (contact details, tags, resume filename and extracted text, consent timestamp), applications, stage history and lifecycle `events`, phone screen notes, interviews and panels, structured scorecards (1–4 ratings, recommendation, summary), and candidate profile notes.
- **Not in open format v1.1 (handle separately during server moves):**
  - **Uploaded resume binary files on disk** (`STORAGE_DIR`) — copy the uploads volume or use [`pnpm backup:capture`](backup-recovery.md) for full database + attachment disaster-recovery sets (portable attachment bundle tracked in [#291](https://github.com/PennyATS/PennyATS/issues/291)).
  - **Workspace configuration & ancillary tables** — email history, job interview plan templates (`interview_templates`), and hire/onboarding records (`hires`, `onboarding_events`) are tracked for a minor `1.x` expansion in [#292](https://github.com/PennyATS/PennyATS/issues/292); custom role definitions (`roles`), organization lists, and email templates are tracked in [#293](https://github.com/PennyATS/PennyATS/issues/293). Voluntary EEO responses are intentionally excluded from workspace transfers (included only in per-candidate data-access exports), and instance-local operational logs (audit log, API keys, webhooks, integrity run logs) stay on their originating server.

---

## Walkthrough screenshots (synthetic data)

The screenshots below use fictional `@example.com` candidates from the automated migration verification suite (`apps/web/tests/integration/candidate-import.spec.ts`):

| Step | Screenshot |
| --- | --- |
| **1. Auto-detected Ashby CSV & dry-run preview** (new vs. duplicate counts, batch tag, and unstructured-feedback/consent warnings) | ![Ashby dry-run preview with synthetic candidate data](screenshots/migration-253/01-ashby-dry-run-preview.png) |
| **2. Post-import summary & one-click batch tag filter** | ![Completed Ashby import summary showing counts and batch tag link](screenshots/migration-253/02-ashby-import-summary.png) |
| **3. Imported candidate timeline** (stage transition, rejection reason, preserved notes, and privacy consent notice) | ![Candidate profile timeline showing imported stage move, rejection reason, and notes](screenshots/migration-253/03-imported-candidate-timeline.png) |
