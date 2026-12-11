# Local resume parsing

Pure-local plain-text extraction and contact prefill for PDF, DOCX, and TXT resumes ([#315](https://github.com/PennyATS/PennyATS/issues/315)).

## How it works

- **Pure local, no network, no AI.** Parsing runs inside the PennyATS server using Node built-ins only (`node:zlib` and `node:worker_threads`). No third-party parsing API or AI key is required or called.
- **Scan before parse.** Every upload passes extension, size, file-signature, and container checks plus the optional malware scanner ([#180](https://github.com/PennyATS/PennyATS/issues/180)) before bytes ever reach the parser. Files marked `quarantined` or `failed` by the scanner are never parsed and are recorded as `skipped` (`scan_blocked`).
- **Non-blocking apply submit.** On the public careers apply form, choosing a resume starts an optional, non-blocking prefill request (`/careers/parse-resume`) that fills empty contact fields (`Full name`, `Email`, `Phone`, `LinkedIn URL`) without ever overwriting what the applicant typed or blocking submission. When the applicant submits, plain-text extraction runs after the HTTP response via Next.js `after()`, populates `candidates.resume_text` for boolean search ([#70](https://github.com/PennyATS/PennyATS/issues/70)), and refreshes integrity text checks ([#217](https://github.com/PennyATS/PennyATS/issues/217)).
- **Recruiter add & profile uploads.** The recruiter Add Candidate form prefills empty contact fields via `POST /api/resumes/parse` (permission-checked) and stores extracted text on save. Uploading or replacing a resume on a candidate profile extracts text immediately and reports the parse status visibly.

## Sandboxed worker and hard limits

Untrusted PDF and DOCX bytes are parsed inside an isolated `node:worker_threads` worker with:

- An empty environment (`env: {}`) so worker code cannot read host secrets (`DATABASE_URL`, `AUTH_SECRET`, `AI_API_KEY`, `S3_*`).
- Bounded V8 heap limits (`maxOldGenerationSizeMb: 128`, `maxYoungGenerationSizeMb: 32`, `stackSizeMb: 4`).
- Hard wall-clock termination (`3,000 ms` default via `worker.terminate()`).
- Hard structural limits:
  - File size: `5 MB` (`512 KB` in public demo mode)
  - PDF page count: `25` pages
  - Single decompressed stream / ZIP entry: `2 MB`
  - Cumulative decompressed bytes per file: `12 MB` (enforced inside `zlib` via `maxOutputLength`)
  - DOCX ZIP entries: `500`
  - Retained text length: `100,000` characters
  - Password-protected PDFs (`/Encrypt`) and Word files (`EncryptedPackage` / encrypted ZIP entries) fail safely and visibly without attempting decryption.
  - DOCX XML `<!ENTITY>` declarations (XXE / entity expansion) and macro projects (`word/vbaProject.bin`) are rejected.

## Scanned PDFs and OCR (out of scope)

Scanned image-only PDFs that have no embedded text layer are recorded with `resume_parse_status = 'unparsed'` (`no_text_layer`) rather than as an error. The original file remains stored and downloadable, and the candidate profile notes that no selectable text was found.

**Optical character recognition (OCR) is out of scope** for local resume parsing to keep self-hosted deployments lightweight and free of native OCR binaries or external APIs. Legacy `.doc` and `.rtf` files are also stored for download and recorded as `unparsed` (`unsupported_format`).

## Backfilling existing uploads

After upgrading an existing PennyATS database that already holds uploaded resumes, run:

```bash
pnpm resumes:backfill
```

Options:

- `--all`: re-parse candidates that already have a final parse status (default skips already-parsed rows and only processes `null` or `pending` rows).
- `--check`: also run candidate integrity checks for each candidate whose resume text was newly extracted.
- `--limit N`: process at most `N` candidates in one run.

Quarantined and failed-scan files are always skipped by the backfill command.
