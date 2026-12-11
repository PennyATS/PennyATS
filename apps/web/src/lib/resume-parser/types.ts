import { RESUME_MAX_BYTES } from "../validation";

export const RESUME_PARSE_STATUSES = ["pending", "parsed", "unparsed", "failed", "skipped"] as const;
export type ResumeParseStatus = (typeof RESUME_PARSE_STATUSES)[number];

export const RESUME_PARSE_REASONS = [
  "no_text_layer",
  "unsupported_format",
  "password_protected",
  "malformed",
  "too_large",
  "too_many_pages",
  "decompression_limit",
  "timeout",
  "scan_blocked",
  "worker_error",
] as const;
export type ResumeParseReason = (typeof RESUME_PARSE_REASONS)[number];

export type ResumeParseLimits = {
  /** Maximum uploaded file size accepted by the parser (bytes). */
  maxFileBytes: number;
  /** Maximum PDF page count before aborting. */
  maxPages: number;
  /** Maximum decompressed bytes for any single stream or ZIP entry. */
  maxStreamBytes: number;
  /** Maximum cumulative decompressed bytes across the entire file. */
  maxTotalDecompressedBytes: number;
  /** Maximum ZIP entries allowed inside a DOCX container. */
  maxZipEntries: number;
  /** Maximum extracted plain-text characters retained. */
  maxTextChars: number;
  /** Hard wall-clock timeout (ms) before terminating the sandboxed worker. */
  timeoutMs: number;
  /** V8 heap cap (MB) for the sandboxed worker thread. */
  workerMaxOldGenMb: number;
};

export const DEFAULT_PARSE_LIMITS: ResumeParseLimits = {
  maxFileBytes: RESUME_MAX_BYTES,
  maxPages: 25,
  maxStreamBytes: 2 * 1024 * 1024,
  maxTotalDecompressedBytes: 12 * 1024 * 1024,
  maxZipEntries: 500,
  maxTextChars: 100_000,
  timeoutMs: 3_000,
  workerMaxOldGenMb: 128,
};

export type ResumeParseResult = {
  status: Exclude<ResumeParseStatus, "pending">;
  reason: ResumeParseReason | null;
  text: string | null;
  /** Hyperlinks extracted from PDF annotations or DOCX relationship targets. */
  links: string[];
  pageCount: number | null;
};

export type ResumePrefill = {
  fullName: string | null;
  email: string | null;
  phone: string | null;
  linkedinUrl: string | null;
  profileUrls: string[];
};

/** Plain-language summary of a parse outcome for candidate profiles and upload forms. */
export function parseStatusMessage(
  status: string | null | undefined,
  reason: string | null | undefined,
): string | null {
  if (!status || status === "parsed") return null;
  if (status === "pending") return "Resume text extraction is in progress.";
  if (status === "skipped") {
    return "Resume text extraction was skipped because the file is held for security review.";
  }
  if (status === "unparsed") {
    if (reason === "no_text_layer") {
      return "No selectable text was found in this file. Scanned image PDFs are stored as unparsed (OCR is not included).";
    }
    if (reason === "unsupported_format") {
      return "Automatic text extraction supports PDF, DOCX, and TXT files. This file is kept for download.";
    }
    return "No text could be extracted from this resume.";
  }
  switch (reason) {
    case "password_protected":
      return "Resume text could not be extracted because the file is password-protected.";
    case "too_large":
      return "Resume text could not be extracted because the file exceeds the size limit.";
    case "too_many_pages":
      return "Resume text could not be extracted because the PDF exceeds the 25-page limit.";
    case "decompression_limit":
      return "Resume text could not be extracted because the file exceeded decompression safety limits.";
    case "timeout":
      return "Resume text extraction timed out before finishing.";
    case "malformed":
      return "Resume text could not be extracted because the file structure is malformed.";
    default:
      return "Resume text could not be extracted safely.";
  }
}
