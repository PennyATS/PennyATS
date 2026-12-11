import { and, asc, eq, gt, isNotNull, isNull, or } from "drizzle-orm";
import { candidates } from "@pennyats/db";
import { db } from "./db";
import { asSystem } from "./db-context";
import { runIntegrityCheck, scheduleIntegrityCheck } from "./integrity";
import { refreshTextFingerprints } from "./integrity/text-fingerprints";
import { resumeDownloadAllowed, scanUpload, type ResumeScanStatus } from "./malware-scan";
import { checkResumeContent, isEncryptedDocx } from "./resume-content";
import {
  extractResumePrefill,
  parseResumeInWorker,
  parseStatusMessage,
  type ParseWorkerOptions,
  type ResumeParseReason,
  type ResumeParseResult,
  type ResumePrefill,
} from "./resume-parser";
import { storage } from "./storage";
import { checkResume, resumeMaxBytes } from "./validation";

// No Next.js imports in this file: scripts/resumes-backfill.mts uses it too.

const EMPTY_PREFILL: ResumePrefill = {
  fullName: null,
  email: null,
  phone: null,
  linkedinUrl: null,
  profileUrls: [],
};

export type PrefillParseResponse = {
  status: ResumeParseResult["status"];
  reason: ResumeParseReason | null;
  message: string | null;
  prefill: ResumePrefill;
};

/**
 * Parse bytes only after the secure-upload scan and quarantine path approves the file (#180, #315).
 * Quarantined or failed-scan files are never handed to the parser.
 */
export async function parseApprovedResume(
  fileName: string,
  bytes: Uint8Array,
  scanStatus: string | null | undefined,
  options?: ParseWorkerOptions,
): Promise<ResumeParseResult> {
  if (!resumeDownloadAllowed(scanStatus)) {
    return { status: "skipped", reason: "scan_blocked", text: null, links: [], pageCount: null };
  }
  return parseResumeInWorker(bytes, fileName, {
    maxFileBytes: resumeMaxBytes(),
    ...options,
  });
}

/**
 * Ephemeral prefill parse for the apply form and recruiter add-candidate form.
 * Runs the same validation, content signature check, and malware scan before invoking
 * the sandboxed worker. Stores nothing on disk or in the database.
 */
export async function parseResumeForPrefill(
  fileName: string,
  size: number,
  bytes: Uint8Array,
  options?: ParseWorkerOptions,
): Promise<PrefillParseResponse> {
  const maxBytes = options?.maxFileBytes ?? resumeMaxBytes();
  const basicError = checkResume(fileName, size, maxBytes);
  if (basicError) {
    const reason: ResumeParseReason = size > maxBytes ? "too_large" : "malformed";
    return { status: "failed", reason, message: basicError, prefill: EMPTY_PREFILL };
  }

  if (fileName.toLowerCase().endsWith(".docx") && isEncryptedDocx(bytes)) {
    return {
      status: "failed",
      reason: "password_protected",
      message: parseStatusMessage("failed", "password_protected"),
      prefill: EMPTY_PREFILL,
    };
  }

  const contentError = checkResumeContent(fileName, bytes);
  if (contentError) {
    return { status: "failed", reason: "malformed", message: contentError, prefill: EMPTY_PREFILL };
  }

  const verdict = await scanUpload(bytes, fileName);
  if (!resumeDownloadAllowed(verdict.status)) {
    return {
      status: "skipped",
      reason: "scan_blocked",
      message: parseStatusMessage("skipped", "scan_blocked"),
      prefill: EMPTY_PREFILL,
    };
  }

  const parsed = await parseResumeInWorker(bytes, fileName, { maxFileBytes: maxBytes, ...options });
  const prefill = parsed.status === "parsed" ? extractResumePrefill(parsed.text, parsed.links) : EMPTY_PREFILL;
  return {
    status: parsed.status,
    reason: parsed.reason,
    message: parseStatusMessage(parsed.status, parsed.reason),
    prefill,
  };
}

const MULTIPART_OVERHEAD_BYTES = 256 * 1024;

export type BoundedResumeRead =
  | { ok: true; fileName: string; size: number; bytes: Uint8Array }
  | { ok: false; httpStatus: 400 | 413; reason: ResumeParseReason; message: string };

/**
 * Read a single `resume` file from a multipart Request with a hard streaming byte cap
 * before buffering in main-process memory. Protects Route Handlers from OOM DoS because
 * Next.js `serverActions.bodySizeLimit` does not apply to Route Handlers.
 */
export async function readBoundedResumeUpload(
  request: Request,
  maxFileBytes = resumeMaxBytes(),
): Promise<BoundedResumeRead> {
  const maxBodyBytes = maxFileBytes + MULTIPART_OVERHEAD_BYTES;
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("multipart/form-data")) {
    return { ok: false, httpStatus: 400, reason: "malformed", message: "Upload a resume file to prefill details." };
  }

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBodyBytes) {
      return {
        ok: false,
        httpStatus: 413,
        reason: "too_large",
        message: parseStatusMessage("failed", "too_large") ?? "Resume exceeds the maximum size limit.",
      };
    }
  }

  let bodyBytes: Uint8Array;
  if (request.body) {
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBodyBytes) {
          await reader.cancel().catch(() => {});
          return {
            ok: false,
            httpStatus: 413,
            reason: "too_large",
            message: parseStatusMessage("failed", "too_large") ?? "Resume exceeds the maximum size limit.",
          };
        }
        chunks.push(value);
      }
    } catch {
      return { ok: false, httpStatus: 400, reason: "malformed", message: "Could not read upload body." };
    }
    bodyBytes = Buffer.concat(chunks, total);
  } else {
    bodyBytes = new Uint8Array(0);
  }

  let form: FormData;
  try {
    const boundedReq = new Request("http://localhost/upload", {
      method: "POST",
      headers: { "content-type": contentType },
      body: Buffer.from(bodyBytes),
    });
    form = await boundedReq.formData();
  } catch {
    return { ok: false, httpStatus: 400, reason: "malformed", message: "Upload a resume file to prefill details." };
  }

  const file = form.get("resume");
  if (!(file instanceof File) || file.size === 0) {
    return { ok: false, httpStatus: 400, reason: "malformed", message: "Choose a non-empty resume file." };
  }
  if (file.size > maxFileBytes) {
    return {
      ok: false,
      httpStatus: 413,
      reason: "too_large",
      message: parseStatusMessage("failed", "too_large") ?? "Resume exceeds the maximum size limit.",
    };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  return { ok: true, fileName: file.name, size: file.size, bytes };
}

/**
 * Parse an already-stored resume in the background (e.g. via Next.js `after()` on public apply),
 * update the candidate row only if the resume key still matches, and refresh integrity checks
 * when text was extracted. Never throws.
 */
export async function parseAndPersistCandidateResume(input: {
  candidateId: string;
  resumeKey: string;
  fileName: string;
  bytes: Uint8Array;
  scanStatus: ResumeScanStatus | string | null | undefined;
  trigger?: "apply" | "add" | "manual";
  applicationId?: string | null;
  actorId?: string | null;
  options?: ParseWorkerOptions;
}): Promise<ResumeParseResult> {
  const parsed = await parseApprovedResume(input.fileName, input.bytes, input.scanStatus, input.options);
  try {
    const updated = await asSystem(() =>
      db()
        .update(candidates)
        .set({
          resumeText: parsed.status === "parsed" ? parsed.text : null,
          resumeParseStatus: parsed.status,
          resumeParseError: parsed.reason,
          resumeParsedAt: new Date(),
        })
        .where(and(eq(candidates.id, input.candidateId), eq(candidates.resumeKey, input.resumeKey)))
        .returning({ id: candidates.id }),
    );

    if (updated.length > 0 && parsed.status === "parsed" && parsed.text) {
      if (input.trigger === "manual") {
        await runIntegrityCheck(input.candidateId, "manual", { actorId: input.actorId ?? null });
      } else {
        await scheduleIntegrityCheck(input.candidateId, input.trigger ?? "apply", {
          applicationId: input.applicationId ?? null,
          actorId: input.actorId ?? null,
        });
      }
    }
  } catch {
    // Never propagate background parsing or DB errors into a completed apply flow.
  }
  return parsed;
}

export type BackfillResumesResult = {
  scanned: number;
  parsed: number;
  unparsed: number;
  failed: number;
  skipped: number;
  missing: number;
  errors: number;
  ids: string[];
};

/**
 * Backfill extracted resume text for existing stored uploads (#315).
 * Skips quarantined/failed-scan uploads and (unless `all` is set) rows that already have a final parse status.
 * Also refreshes integrity text fingerprints when text is extracted.
 */
export async function backfillParsedResumes(
  opts: {
    all?: boolean;
    check?: boolean;
    limit?: number;
    pageSize?: number;
    options?: ParseWorkerOptions;
  } = {},
): Promise<BackfillResumesResult> {
  const pageSize = Math.max(1, opts.pageSize ?? 50);
  const maxRows = opts.limit && opts.limit > 0 ? opts.limit : Number.POSITIVE_INFINITY;

  const summary: BackfillResumesResult = {
    scanned: 0,
    parsed: 0,
    unparsed: 0,
    failed: 0,
    skipped: 0,
    missing: 0,
    errors: 0,
    ids: [],
  };

  let after = "00000000-0000-0000-0000-000000000000";

  for (;;) {
    if (summary.scanned >= maxRows) break;
    const take = Number.isFinite(maxRows) ? Math.min(pageSize, maxRows - summary.scanned) : pageSize;
    const page = await asSystem(() =>
      db()
        .select({
          id: candidates.id,
          resumeKey: candidates.resumeKey,
          resumeScanStatus: candidates.resumeScanStatus,
        })
        .from(candidates)
        .where(
          and(
            gt(candidates.id, after),
            isNotNull(candidates.resumeKey),
            opts.all
              ? undefined
              : or(isNull(candidates.resumeParseStatus), eq(candidates.resumeParseStatus, "pending")),
          ),
        )
        .orderBy(asc(candidates.id))
        .limit(take),
    );
    if (page.length === 0) break;

    for (const row of page) {
      after = row.id;
      if (!row.resumeKey) continue;
      summary.scanned++;

      try {
        if (!resumeDownloadAllowed(row.resumeScanStatus)) {
          await asSystem(() =>
            db()
              .update(candidates)
              .set({
                resumeText: null,
                resumeParseStatus: "skipped",
                resumeParseError: "scan_blocked",
                resumeParsedAt: new Date(),
              })
              .where(and(eq(candidates.id, row.id), eq(candidates.resumeKey, row.resumeKey!))),
          );
          summary.skipped++;
          continue;
        }

        const bytes = await storage.get(row.resumeKey);
        if (!bytes) {
          summary.missing++;
          continue;
        }

        // Always dispatch by resumeKey (<uuid>.<ext>) so filenames truncated at 200 chars never lose their extension.
        const parsed = await parseResumeInWorker(bytes, row.resumeKey, opts.options);
        const updated = await asSystem(async () => {
          const rows = await db()
            .update(candidates)
            .set({
              resumeText: parsed.status === "parsed" ? parsed.text : null,
              resumeParseStatus: parsed.status,
              resumeParseError: parsed.reason,
              resumeParsedAt: new Date(),
            })
            .where(and(eq(candidates.id, row.id), eq(candidates.resumeKey, row.resumeKey!)))
            .returning({ id: candidates.id });
          if (rows.length > 0 && parsed.status === "parsed" && parsed.text) {
            await refreshTextFingerprints(row.id, parsed.text);
          }
          return rows;
        });

        // If a newer upload replaced resumeKey while parsing, skip counting or re-checking stale data.
        if (updated.length === 0) continue;

        if (parsed.status === "parsed") {
          summary.parsed++;
          summary.ids.push(row.id);
          if (opts.check) {
            await runIntegrityCheck(row.id, "manual", { actorId: null, refreshRelated: false });
          }
        } else if (parsed.status === "unparsed") {
          summary.unparsed++;
        } else if (parsed.status === "skipped") {
          summary.skipped++;
        } else {
          summary.failed++;
        }
      } catch {
        summary.errors++;
      }
    }
  }

  return summary;
}
