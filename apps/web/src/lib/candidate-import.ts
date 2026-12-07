import { parseTags, normalizeTag } from "./candidate-review";
import { DEMO_LIMITS, isDemoMode } from "./demo";
import { isEmail, isHttpUrl, normalizeEmail } from "./validation";

export const CSV_MAX_BYTES = 2 * 1024 * 1024;
export const CSV_MAX_ROWS = 500;

export const IMPORT_PRESETS = ["greenhouse", "ashby", "lever", "generic"] as const;
export type ImportPreset = (typeof IMPORT_PRESETS)[number];

export const IMPORT_PRESET_LABELS: Record<ImportPreset, string> = {
  greenhouse: "Greenhouse (Essential Candidate Report)",
  ashby: "Ashby (Custom List CSV)",
  lever: "Lever (Opportunities Export CSV)",
  generic: "Generic / Custom CSV",
};

export const coreImportFields = [
  "fullName",
  "firstName",
  "lastName",
  "email",
  "phone",
  "linkedinUrl",
  "location",
  "source",
  "tags",
  "job",
  "stage",
  "status",
  "appliedAt",
] as const;

export const historyImportFields = [
  "rejectionReason",
  "rejectionNote",
  "stageChangedAt",
  "endedAt",
  "historyStage",
  "historyStageAt",
  "notes",
  "feedback",
  "scorecardAuthorEmail",
  "scorecardStage",
  "scorecardRecommendation",
  "scorecardRatings",
] as const;

export const importFields = [...coreImportFields, ...historyImportFields] as const;
export type ImportField = (typeof importFields)[number];
export type ImportMapping = Record<ImportField, string>;
export type ImportJob = { id: string; title: string };
export type ImportStage = { id: string; jobId: string; name: string; position: number };

export type ImportedStageTransition = {
  stageId: string;
  stageName: string;
  at: Date;
};

export type ImportedStructuredScorecard = {
  authorEmail: string;
  stageName: string;
  recommendation: "strong_no" | "no" | "yes" | "strong_yes";
  ratings: Record<string, number>;
  summary: string | null;
  submittedAt: Date | null;
};

export type ImportRow = {
  number: number;
  fullName: string;
  email: string;
  phone: string | null;
  linkedinUrl: string | null;
  location: string | null;
  source: string;
  tags?: string[];
  jobId: string;
  jobTitle: string;
  firstStageId?: string | null;
  stageId: string | null;
  stageName: string | null;
  status: "active" | "hired" | "rejected" | "withdrawn";
  appliedAt: Date | null;
  stageChangedAt?: Date | null;
  endedAt?: Date | null;
  rejectionReason?: string | null;
  stageTransitions?: ImportedStageTransition[];
  notes?: string[];
  scorecards?: ImportedStructuredScorecard[];
};

export type RowError = { number: number; message: string };

export type ImportWarning = {
  code:
    | "no_consent_recorded"
    | "unmapped_stage_defaulted"
    | "unknown_stage_defaulted"
    | "feedback_saved_as_note"
    | "formula_neutralized"
    | "non_linkedin_link_ignored";
  message: string;
  count: number;
  rows?: number[];
};

export type ImportPreviewCounts = {
  totalCsvRows: number;
  readyApplications: number;
  newCandidates: number;
  existingCandidates: number;
  duplicates: number;
  repeatedInFile: number;
  alreadyInWorkspace: number;
  skipped: number;
  mergedStageEvents: number;
  notesToCreate: number;
  scorecardsToCreate: number;
  warnings: number;
};

const key = (value: string) => value.trim().toLowerCase().replace(/[\s_-]+/g, " ");

/** Preset-specific verified vendor header lists (checked 2026-12-07; see docs/migrating.md). */
const presetAliases: Record<ImportPreset, Record<ImportField, string[]>> = {
  greenhouse: {
    fullName: ["Full name", "Candidate name", "Candidate", "Name"],
    firstName: ["First name", "first_name", "firstname"],
    lastName: ["Last name", "last_name", "lastname"],
    email: ["Email (work)", "Email (home)", "Email (other)", "Email Address", "Email", "Candidate Email"],
    phone: ["Phone (mobile)", "Phone (work)", "Phone (home)", "Phone (other)", "Phone (Skype)", "Phone", "Phone Number"],
    linkedinUrl: ["Social Media", "LinkedIn", "LinkedIn URL", "LinkedIn Profile", "Website (personal)", "Website (portfolio)"],
    location: ["Address (home)", "Office location(s)", "Address (work)", "Address (other)", "Location", "Candidate Location"],
    source: ["Source", "Sourcing strategy", "Candidate Source", "Application Source"],
    tags: ["Tags", "Candidate Tags"],
    job: ["Applied for", "Job Title", "Job", "Opening", "Requisition"],
    stage: ["Stage", "Current Stage", "Application Stage"],
    status: ["Status", "Application Status"],
    appliedAt: ["Application date", "Applied At", "Applied On", "Applied Date"],
    stageChangedAt: ["Last Stage change", "Stage Changed At"],
    endedAt: ["Rejection date", "Start date", "Offer date"],
    rejectionReason: ["Rejection reason"],
    rejectionNote: ["Rejection note"],
    historyStage: ["History Stage"],
    historyStageAt: ["History Stage Date"],
    notes: ["Notes", "Note", "Candidate Notes"],
    feedback: ["Feedback", "Interview Feedback", "Scorecard Notes"],
    scorecardAuthorEmail: ["Scorecard Author Email", "Interviewer Email"],
    scorecardStage: ["Scorecard Stage"],
    scorecardRecommendation: ["Scorecard Recommendation"],
    scorecardRatings: ["Scorecard Ratings"],
  },
  ashby: {
    fullName: ["Name", "Candidate", "Candidate Name", "Full Name"],
    firstName: ["First Name", "first_name"],
    lastName: ["Last Name", "last_name"],
    email: [
      "Email Address (Primary, Personal)",
      "Email Address(es)",
      "Email Address",
      "Primary Email Address",
      "Email",
    ],
    phone: ["Phone Number (Primary, Personal)", "Primary Phone Number", "Phone Number", "Phone"],
    linkedinUrl: ["LinkedIn Profile URL", "LinkedIn URL", "LinkedIn"],
    location: ["Location", "Candidate Location"],
    source: ["Source", "Sources", "Source Site"],
    tags: ["Tags", "Candidate Tags"],
    job: ["Job", "Applied via Job Posting", "Job Title"],
    stage: [
      "Current Interview Stage Name",
      "Current Interview Stage Group",
      "Furthest Stage Group/Name Reached",
      "Current Stage",
      "Stage",
    ],
    status: ["Outcome with Archive Reason", "Outcome", "Current Interview Stage Type", "Status"],
    appliedAt: ["Started At", "Added At", "Applied At", "Application Date"],
    stageChangedAt: ["Offer Stage Entered Date", "Offer Stage Entered"],
    endedAt: ["Archived At", "Hired At", "Consideration Ended At", "Hired At Date"],
    rejectionReason: ["Archive Reason", "Archive Reasons", "Rejection Reason"],
    rejectionNote: ["Archive Reason Note", "Rejection Note"],
    historyStage: ["To Interview Stage Name"],
    historyStageAt: ["Entered At"],
    notes: ["Notes", "Note", "Candidate Notes"],
    feedback: ["Average Overall Recommendation", "Feedback", "Interview Feedback"],
    scorecardAuthorEmail: ["Scorecard Author Email", "Interviewer Email", "Submitted By Email"],
    scorecardStage: ["Interview Title", "Submitted in Stage Group", "Scorecard Stage"],
    scorecardRecommendation: ["Overall Recommendation", "Scorecard Recommendation"],
    scorecardRatings: ["Scorecard Ratings"],
  },
  lever: {
    fullName: ["Contact Name", "Candidate Name", "Full-Name", "Full Name", "Name"],
    firstName: ["First Name", "first_name"],
    lastName: ["Last Name", "last_name"],
    email: ["Emails", "Email", "Email Address"],
    phone: ["Phones", "Phone", "Phone Number"],
    linkedinUrl: ["Links", "LinkedIn", "LinkedIn URL"],
    location: ["Location", "Posting Location"],
    source: ["Sources", "Application Sources", "Origin", "Source"],
    tags: ["Tags"],
    job: ["Posting Title", "Posting", "Job Title", "Job"],
    stage: ["Current Stage Name", "Current Stage", "Stage"],
    status: ["Is Opportunity Archived", "Status"],
    appliedAt: ["Applied At (UTC)", "Created At (UTC)", "Date-Added", "Applied At"],
    stageChangedAt: ["Stage Entered At (UTC)", "Last Advanced (UTC)"],
    endedAt: ["Archived At (UTC)", "Hired At (UTC)", "Archive-Date"],
    rejectionReason: ["Archive Reason", "Archive-Reason", "Rejection Reason"],
    rejectionNote: ["Rejection Note"],
    historyStage: ["Stage Name"],
    historyStageAt: ["Entered Stage Event At (UTC)"],
    notes: ["Notes", "Note", "Candidate Notes"],
    feedback: ["Feedback", "Interview Feedback"],
    scorecardAuthorEmail: ["Scorecard Author Email", "Interviewer Email"],
    scorecardStage: ["Scorecard Stage", "Form Name"],
    scorecardRecommendation: ["Scorecard Recommendation"],
    scorecardRatings: ["Scorecard Ratings"],
  },
  generic: {
    fullName: ["full name", "candidate name", "candidate", "name", "contact name"],
    firstName: ["first name", "first_name", "firstname"],
    lastName: ["last name", "last_name", "lastname"],
    email: [
      "email",
      "email address",
      "email addresses",
      "emails",
      "candidate email",
      "email address (primary, personal)",
      "email (work)",
      "email (home)",
    ],
    phone: ["phone", "phone number", "mobile phone", "phones", "phone number (primary, personal)", "phone (mobile)"],
    linkedinUrl: ["linkedin", "linkedin url", "linkedin profile", "linkedin profile url"],
    location: ["location", "candidate location"],
    source: ["source", "candidate source", "application source", "sources"],
    tags: ["tags", "candidate tags"],
    job: ["job", "job title", "opening", "requisition", "applied for", "posting title"],
    stage: ["stage", "current stage", "application stage", "current interview stage name", "current stage name"],
    status: ["status", "application status", "outcome"],
    appliedAt: ["applied at", "application date", "applied on", "applied date", "started at", "applied at (utc)"],
    stageChangedAt: ["stage changed at", "last stage change", "stage entered at (utc)"],
    endedAt: ["ended at", "rejection date", "archived at", "hired at", "archived at (utc)", "hired at (utc)"],
    rejectionReason: ["rejection reason", "archive reason"],
    rejectionNote: ["rejection note", "archive reason note"],
    historyStage: ["history stage", "stage history"],
    historyStageAt: ["history stage at", "history stage date"],
    notes: ["notes", "note", "candidate notes", "comments"],
    feedback: ["feedback", "interview feedback", "scorecard feedback"],
    scorecardAuthorEmail: ["scorecard author email", "interviewer email"],
    scorecardStage: ["scorecard stage"],
    scorecardRecommendation: ["scorecard recommendation"],
    scorecardRatings: ["scorecard ratings"],
  },
};

export function emptyImportMapping(): ImportMapping {
  return Object.fromEntries(importFields.map((field) => [field, ""])) as ImportMapping;
}

export function csvMaxBytes(env: Record<string, string | undefined> = process.env): number {
  return isDemoMode(env) ? DEMO_LIMITS.resumeMaxBytes : CSV_MAX_BYTES;
}

/** Validate file extension and byte size before parsing. */
export function validateImportFileMeta(
  name: string,
  size: number,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const lower = name.trim().toLowerCase();
  if (lower.endsWith(".xlsx") || lower.endsWith(".xls")) {
    return "Excel files (.xls, .xlsx) cannot be imported directly. Open the spreadsheet and save or export it as a UTF-8 .csv file first.";
  }
  if (lower.endsWith(".json")) {
    return "JSON files are not supported in the CSV importer. For a PennyATS workspace export, run pnpm data:import.";
  }
  if (!lower.endsWith(".csv")) {
    return "Unsupported file format. Choose a UTF-8 .csv file.";
  }
  const maxBytes = csvMaxBytes(env);
  if (!size) {
    return maxBytes < 1024 * 1024
      ? "Choose a non-empty CSV file no larger than 512 KB on the public demo."
      : "Choose a non-empty CSV file no larger than 2 MB.";
  }
  if (size > maxBytes) {
    return maxBytes < 1024 * 1024
      ? "CSV must be 512 KB or smaller on the public demo."
      : "CSV must be 2 MB or smaller. Split larger exports into batches of up to 500 rows.";
  }
  return null;
}

/**
 * Unambiguously detect a verified vendor preset from the header row.
 * Returns `{ preset: "generic", autoDetected: false }` when no vendor signature matches or when
 * headers match more than one vendor layout.
 */
export function detectImportPreset(headers: readonly string[]): { preset: ImportPreset; autoDetected: boolean } {
  const normalized = new Set(headers.map(key));
  const has = (...names: string[]) => names.some((name) => normalized.has(key(name)));
  const countOf = (...names: string[]) => names.filter((name) => normalized.has(key(name))).length;

  const isGreenhouse =
    (has("Applied for") && has("First name", "Email (home)", "Email (work)", "Last Stage change", "Application date")) ||
    countOf(
      "Applied for",
      "Email (home)",
      "Email (work)",
      "Email (other)",
      "Phone (mobile)",
      "Last Stage change",
      "Rejection note",
      "Prospect pool",
      "Linked Greenhouse user",
    ) >= 2;

  const isAshby =
    has(
      "Current Interview Stage Name",
      "Current Interview Stage Type",
      "Current Interview Stage Group",
      "Email Address (Primary, Personal)",
      "Phone Number (Primary, Personal)",
      "Outcome with Archive Reason",
      "Archive Reason Type",
      "Archive Reason Note",
      "Applied via Job Posting",
      "Average Overall Recommendation",
    ) ||
    (has("Started At") && has("Outcome") && has("Archive Reason", "Job", "Name", "Candidate"));

  const isLever =
    (has("Opportunity ID", "Posting Title", "Is Opportunity Archived", "Entered Stage Event At (UTC)") &&
      has("Contact Name", "Emails", "Current Stage Name", "Archive Reason", "Applied At (UTC)", "Created At (UTC)")) ||
    countOf(
      "Opportunity ID",
      "Contact Name",
      "Posting Title",
      "Is Opportunity Archived",
      "Current Stage Name",
      "Stage Entered At (UTC)",
      "Applied At (UTC)",
      "Archived At (UTC)",
      "Hired At (UTC)",
    ) >= 2;

  const matches: ImportPreset[] = [];
  if (isGreenhouse) matches.push("greenhouse");
  if (isAshby) matches.push("ashby");
  if (isLever) matches.push("lever");

  return matches.length === 1
    ? { preset: matches[0], autoDetected: true }
    : { preset: "generic", autoDetected: false };
}

export function buildImportBatchTag(preset: ImportPreset, now = new Date()): string {
  const slug = preset === "generic" ? "csv" : preset;
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `imported-${slug}-${year}-${month}`;
}

export function resolveImportBatchTag(
  raw: string | null | undefined,
  preset: ImportPreset,
  now = new Date(),
): string {
  const custom = raw ? normalizeTag(raw) : null;
  return custom || buildImportBatchTag(preset, now);
}

/** RFC 4180-style quoted fields, escaped quotes, BOM, and embedded line breaks. */
export function parseImportCsv(
  text: string,
  opts: { maxBytes?: number; maxRows?: number } = {},
): { headers: string[]; rows: string[][] } {
  const maxBytes = opts.maxBytes ?? CSV_MAX_BYTES;
  const maxRows = opts.maxRows ?? CSV_MAX_ROWS;
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw new Error(
      maxBytes < 1024 * 1024
        ? "CSV must be 512 KB or smaller on the public demo."
        : "CSV must be 2 MB or smaller.",
    );
  }
  if (text.startsWith("PK\u0003\u0004") || text.startsWith("%PDF-") || text.includes("\u0000")) {
    throw new Error(
      "This file looks like a binary or Excel (.xlsx) archive rather than plain-text UTF-8 CSV. Save it as UTF-8 CSV (.csv) and try again.",
    );
  }
  const source = text.replace(/^\uFEFF/, "");
  const records: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let closedQuote = false;

  function finishRow() {
    row.push(cell);
    if (row.some((value) => value.trim())) records.push(row);
    if (records.length > maxRows + 1) {
      throw new Error(`CSV has more than ${maxRows} data rows. Split larger exports into batches of up to ${maxRows} rows.`);
    }
    row = [];
    cell = "";
    closedQuote = false;
  }

  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
        closedQuote = true;
      } else {
        cell += char;
      }
    } else if (char === ",") {
      row.push(cell);
      cell = "";
      closedQuote = false;
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[i + 1] === "\n") i++;
      finishRow();
    } else if (char === '"' && cell === "" && !closedQuote) {
      quoted = true;
    } else if (char === '"' || closedQuote) {
      throw new Error(`Malformed CSV near record ${records.length + 1}.`);
    } else {
      cell += char;
    }
  }
  if (quoted) throw new Error("CSV has an unclosed quoted field.");
  if (cell || row.length || closedQuote) finishRow();
  const [headers, ...rows] = records;
  if (!headers?.length || !rows.length) throw new Error("CSV needs a header and at least one data row.");
  if (headers.some((header) => !header.trim())) throw new Error("Every CSV column needs a header.");
  if (new Set(headers.map(key)).size !== headers.length) throw new Error("CSV headers must be unique.");
  if (rows.some((entry) => entry.length !== headers.length)) {
    throw new Error("CSV rows do not all have the same number of columns.");
  }
  return { headers: headers.map((header) => header.trim()), rows };
}

export function guessImportMapping(headers: string[], preset?: ImportPreset): ImportMapping {
  const effective = preset ?? detectImportPreset(headers).preset;
  const table = presetAliases[effective];
  return Object.fromEntries(
    importFields.map((field) => [
      field,
      headers.find((header) => table[field].some((alias) => key(header) === key(alias))) ?? "",
    ]),
  ) as ImportMapping;
}

export function parseImportDate(raw: string): Date | null {
  const value = raw.trim();
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) {
    const instant = new Date(value);
    return Number.isNaN(instant.getTime()) ? null : instant;
  }
  const utcDateTime = /^(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:\s*(?:UTC|Z))?$/i.exec(value);
  if (utcDateTime) {
    const [, y, m, d, hh, mm, ss] = utcDateTime;
    const year = Number(y);
    const month = Number(m);
    const day = Number(d);
    const hour = Number(hh);
    const minute = Number(mm);
    const second = Number(ss ?? "0");
    if (hour > 23 || minute > 59 || second > 59) return null;
    const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
      ? date
      : null;
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(value);
  const year = Number(iso?.[1] ?? us?.[3]);
  const month = Number(iso?.[2] ?? us?.[1]);
  const day = Number(iso?.[3] ?? us?.[2]);
  const hour = Number(us?.[4] ?? "0");
  const minute = Number(us?.[5] ?? "0");
  const second = Number(us?.[6] ?? "0");
  if (!year || !month || !day || hour > 23 || minute > 59 || second > 59) return null;
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? date
    : null;
}

const FORMULA_TEXT_RE = /^(?:[\t\r\n]+|\s*[=+\-@])/;

function sanitizeTextCell(raw: string): { value: string; neutralized: boolean } {
  if (!raw) return { value: "", neutralized: false };
  if (FORMULA_TEXT_RE.test(raw)) {
    const cleaned = raw.replace(/^[\t\r\n]+/, "").trim();
    return { value: `'${cleaned}`, neutralized: true };
  }
  return { value: raw, neutralized: false };
}

function extractFirstEmail(raw: string): string {
  if (!raw) return "";
  const parts = raw.split(/[,;\n\s]+/).map((part) => normalizeEmail(part.replace(/^<|>$/g, ""))).filter(Boolean);
  return parts.find(isEmail) ?? normalizeEmail(raw);
}

function extractFirstPhone(raw: string): string {
  if (!raw) return "";
  const first = raw.split(/[;\n]+|,\s*(?=\+?\d|\(\d)/)[0]?.trim() ?? "";
  // Neutralize formula-like non-phone payloads (e.g. =CMD(), +SUM(), @IMPORT) while preserving +1 555-0100.
  if (/^(?:[\t\r\n]|\s*[=@]|\s*[+-][A-Za-z])/.test(first)) return "";
  return first;
}

const MULTI_LINK_HEADERS = new Set(["links", "social media", "website (personal)", "website (portfolio)", "website (other)"]);

function extractLinkedinUrl(
  raw: string,
  mappedHeader: string,
): { url: string | null; invalid: boolean; ignoredNonLinkedin: boolean } {
  if (!raw) return { url: null, invalid: false, ignoredNonLinkedin: false };
  const isMultiLink = MULTI_LINK_HEADERS.has(key(mappedHeader));
  if (!isMultiLink) {
    return raw.length <= 500 && isHttpUrl(raw)
      ? { url: raw, invalid: false, ignoredNonLinkedin: false }
      : { url: null, invalid: true, ignoredNonLinkedin: false };
  }
  const tokens = raw
    .split(/[\s,;|\n]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  for (const token of tokens) {
    if (token.length <= 500 && isHttpUrl(token)) {
      try {
        const host = new URL(token).hostname.toLowerCase();
        if (host === "linkedin.com" || host.endsWith(".linkedin.com")) {
          return { url: token, invalid: false, ignoredNonLinkedin: false };
        }
      } catch {
        // Ignore unparseable token in multi-link field.
      }
    }
  }
  return { url: null, invalid: false, ignoredNonLinkedin: tokens.length > 0 };
}

function isFictionalDemoEmail(email: string): boolean {
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  return (
    domain === "example.com" ||
    domain === "example.org" ||
    domain === "example.net" ||
    domain.endsWith(".example")
  );
}

const WITHDRAWN_REASON_RE = /\b(withdrew|withdrawn|declined\s+offer|rejected\s+by\s+candidate|candidate\s+withdrew)\b/i;

function resolveApplicationStatus(input: {
  rawStatus: string;
  mappedStatusHeader: string;
  archiveReasonType: string;
  rejectionReason: string;
  hiredAtRaw: string;
  archivedAtRaw: string;
}): { status: ImportRow["status"] } | { error: string } {
  const statusKey = key(input.rawStatus);
  const headerKey = key(input.mappedStatusHeader);
  const archiveTypeKey = key(input.archiveReasonType);

  if (input.hiredAtRaw && (!statusKey || headerKey === "is opportunity archived")) {
    return { status: "hired" };
  }
  if (headerKey === "is opportunity archived") {
    if (!statusKey || ["false", "no", "0", "n", "active", "open"].includes(statusKey)) {
      return input.archivedAtRaw
        ? { status: WITHDRAWN_REASON_RE.test(input.rejectionReason) ? "withdrawn" : "rejected" }
        : { status: "active" };
    }
    if (["true", "yes", "1", "y", "archived"].includes(statusKey)) {
      if (key(input.rejectionReason) === "hired") return { status: "hired" };
      return { status: WITHDRAWN_REASON_RE.test(input.rejectionReason) ? "withdrawn" : "rejected" };
    }
  }

  if (!statusKey || ["active", "open", "lead", "application review", "in progress", "new"].includes(statusKey)) {
    if (!statusKey && input.hiredAtRaw) return { status: "hired" };
    if (!statusKey && input.archivedAtRaw) {
      if (archiveTypeKey === "rejected by candidate" || WITHDRAWN_REASON_RE.test(input.rejectionReason)) {
        return { status: "withdrawn" };
      }
      return { status: "rejected" };
    }
    return { status: "active" };
  }
  if (statusKey === "hired") return { status: "hired" };
  if (statusKey === "withdrawn" || statusKey === "rejected by candidate") return { status: "withdrawn" };
  if (["rejected", "archived", "rejected by org", "rejected other"].includes(statusKey)) {
    if (archiveTypeKey === "rejected by candidate") return { status: "withdrawn" };
    return { status: "rejected" };
  }
  return { error: `Status “${input.rawStatus}” is not supported.` };
}

function parseRecommendation(raw: string): ImportedStructuredScorecard["recommendation"] | null {
  const normalized = key(raw);
  if (normalized === "1" || normalized === "strong no" || normalized === "definitely not") return "strong_no";
  if (normalized === "2" || normalized === "no") return "no";
  if (normalized === "3" || normalized === "yes") return "yes";
  if (normalized === "4" || normalized === "strong yes" || normalized === "definitely") return "strong_yes";
  return null;
}

/** Attribute names that would pollute Object.prototype if assigned as object keys. */
const DANGEROUS_RATING_KEYS = new Set(["__proto__", "prototype", "constructor"]);

function isSafeRatingKey(name: string): boolean {
  return Boolean(name) && !DANGEROUS_RATING_KEYS.has(name);
}

/** Parse vendor scorecard ratings JSON or `attr=1;attr=2` text into a plain map (no prototype keys). */
export function parseStructuredRatings(raw: string): Record<string, number> | null {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      const out = Object.create(null) as Record<string, number>;
      for (const [attr, score] of Object.entries(parsed as Record<string, unknown>)) {
        const name = attr.trim();
        const num = Number(score);
        if (!isSafeRatingKey(name) || !Number.isInteger(num) || num < 1 || num > 4) return null;
        out[name] = num;
      }
      return { ...out };
    } catch {
      return null;
    }
  }
  const out = Object.create(null) as Record<string, number>;
  for (const entry of trimmed.split(/[;\n]+/)) {
    if (!entry.trim()) continue;
    const match = /^([^:=]+)[:=]\s*([1-4])$/.exec(entry.trim());
    if (!match) return null;
    const attr = match[1].trim();
    if (!isSafeRatingKey(attr)) return null;
    out[attr] = Number(match[2]);
  }
  return { ...out };
}

/**
 * Isolated structured scorecard parser: only emits a Scorecard when author email, 1–4 or standard
 * recommendation, and valid 1–4 integer ratings (if provided) are all verified. Any unstructured
 * or aggregate vendor feedback falls back to a candidate note with an explicit preview warning.
 */
export function parseStructuredScorecard(input: {
  authorEmailRaw: string;
  stageRaw: string;
  recommendationRaw: string;
  ratingsRaw: string;
  feedbackRaw: string;
  defaultStageName: string | null;
  submittedAt: Date | null;
  jobTitle: string;
  mappedFeedbackHeader: string;
}):
  | { kind: "none" }
  | { kind: "scorecard"; scorecard: ImportedStructuredScorecard }
  | { kind: "note"; note: string } {
  const hasAny =
    Boolean(input.authorEmailRaw) ||
    Boolean(input.recommendationRaw) ||
    Boolean(input.ratingsRaw) ||
    Boolean(input.feedbackRaw);
  if (!hasAny) return { kind: "none" };

  const authorEmail = normalizeEmail(input.authorEmailRaw);
  const recommendation = parseRecommendation(input.recommendationRaw);
  const ratings = parseStructuredRatings(input.ratingsRaw);

  if (isEmail(authorEmail) && recommendation && ratings !== null) {
    return {
      kind: "scorecard",
      scorecard: {
        authorEmail,
        stageName: input.stageRaw || input.defaultStageName || "Imported",
        recommendation,
        ratings,
        summary: input.feedbackRaw || null,
        submittedAt: input.submittedAt,
      },
    };
  }

  const parts: string[] = [];
  if (input.mappedFeedbackHeader && key(input.mappedFeedbackHeader) === "average overall recommendation" && input.feedbackRaw) {
    parts.push(`Average overall recommendation ${input.feedbackRaw}`);
  } else {
    if (input.stageRaw) parts.push(`Stage: ${input.stageRaw}`);
    if (input.authorEmailRaw) parts.push(`Reviewer: ${input.authorEmailRaw}`);
    if (input.recommendationRaw) parts.push(`Recommendation: ${input.recommendationRaw}`);
    if (input.ratingsRaw) parts.push(`Ratings: ${input.ratingsRaw}`);
    if (input.feedbackRaw) parts.push(input.feedbackRaw);
  }
  const text = parts.join(" · ").trim();
  return text ? { kind: "note", note: `Imported interview feedback (${input.jobTitle}): ${text}` } : { kind: "none" };
}

export function planCandidateImport(input: {
  csv: { headers: string[]; rows: string[][] };
  mapping: Partial<ImportMapping> & Pick<ImportMapping, "email" | "fullName" | "firstName" | "lastName" | "job">;
  preset?: ImportPreset;
  fallbackJobId: string;
  jobs: ImportJob[];
  stages: ImportStage[];
  existingEmails?: ReadonlySet<string>;
  existingApplications?: ReadonlySet<string>;
  demoMode?: boolean;
}): {
  rows: ImportRow[];
  errors: RowError[];
  duplicateRows: number[];
  existingDuplicateRows: number[];
  warnings: ImportWarning[];
  counts: ImportPreviewCounts;
} {
  const { csv, fallbackJobId, jobs, stages } = input;
  const mapping: ImportMapping = { ...emptyImportMapping(), ...input.mapping };
  if (importFields.some((field) => mapping[field] && !csv.headers.includes(mapping[field]))) {
    throw new Error("A mapped column is missing from the CSV.");
  }
  if (!mapping.email || (!mapping.fullName && !mapping.firstName && !mapping.lastName)) {
    throw new Error("Map Email and either Full name or First/Last name.");
  }
  if (!mapping.job && !fallbackJobId) throw new Error("Choose a destination job or map a Job column.");

  const preset = input.preset ?? detectImportPreset(csv.headers).preset;
  const headerIndexByKey = new Map(csv.headers.map((header, idx) => [key(header), idx]));
  const indexes = Object.fromEntries(
    importFields.map((field) => [field, mapping[field] ? csv.headers.indexOf(mapping[field]) : -1]),
  ) as Record<ImportField, number>;

  const cellByHeaderKeys = (raw: string[], ...names: string[]): string => {
    for (const name of names) {
      const idx = headerIndexByKey.get(key(name));
      if (idx !== undefined && raw[idx]?.trim()) return raw[idx].trim();
    }
    return "";
  };

  const planned: ImportRow[] = [];
  const plannedByKey = new Map<string, ImportRow>();
  const seenExactRowKeys = new Set<string>();
  const seenStageEventKeys = new Set<string>();
  const errors: RowError[] = [];
  const duplicateRows: number[] = [];
  let mergedStageEvents = 0;

  const formulaRows: number[] = [];
  const unmappedStageRows: number[] = [];
  const unknownStageRows: { row: number; stage: string; job: string; fallback: string }[] = [];
  const feedbackNoteRows: number[] = [];
  const ignoredLinkRows: number[] = [];

  for (const [index, raw] of csv.rows.entries()) {
    const number = index + 2;
    const getRaw = (field: ImportField) => (indexes[field] < 0 ? "" : (raw[indexes[field]] ?? "").trim());

    // Vendor-aware multi-column fallbacks when mapped to the vendor's primary column and it is blank on this row.
    let rawEmail = getRaw("email");
    if (!rawEmail && ["email (work)", "email (home)", "email (other)"].includes(key(mapping.email))) {
      rawEmail = cellByHeaderKeys(raw, "Email (work)", "Email (home)", "Email (other)");
    }

    let rawPhone = getRaw("phone");
    if (
      !rawPhone &&
      ["phone (mobile)", "phone (work)", "phone (home)", "phone (other)", "phone (skype)"].includes(key(mapping.phone))
    ) {
      rawPhone = cellByHeaderKeys(raw, "Phone (mobile)", "Phone (work)", "Phone (home)", "Phone (other)", "Phone (Skype)");
    }

    let rawSource = getRaw("source");
    if (!rawSource && key(mapping.source) === "sources") {
      rawSource = cellByHeaderKeys(raw, "Application Sources", "Origin");
    }

    let rawAppliedAt = getRaw("appliedAt");
    if (!rawAppliedAt && key(mapping.appliedAt) === "applied at (utc)") {
      rawAppliedAt = cellByHeaderKeys(raw, "Created At (UTC)");
    }

    const hiredAtSibling = cellByHeaderKeys(raw, "Hired At (UTC)", "Hired At", "Hired At Date");
    const archivedAtSibling = cellByHeaderKeys(raw, "Archived At (UTC)", "Archived At", "Rejection date", "Consideration Ended At");
    const archiveReasonTypeSibling = cellByHeaderKeys(raw, "Archive Reason Type");
    const rawEndedAt = getRaw("endedAt") || hiredAtSibling || archivedAtSibling;

    let rowFormulaNeutralized = false;
    const cleanText = (value: string) => {
      const res = sanitizeTextCell(value);
      if (res.neutralized) rowFormulaNeutralized = true;
      return res.value;
    };

    const rawName = (getRaw("fullName") || `${getRaw("firstName")} ${getRaw("lastName")}`.trim()).replace(/\s+/g, " ");
    const fullName = cleanText(rawName);
    const email = extractFirstEmail(rawEmail);
    const phone = extractFirstPhone(rawPhone);
    const linkedin = extractLinkedinUrl(getRaw("linkedinUrl"), mapping.linkedinUrl);
    const location = cleanText(getRaw("location"));
    const source = cleanText(rawSource);
    const tags = parseTags(getRaw("tags"));

    const mappedJob = getRaw("job");
    const jobMatches = mappedJob
      ? jobs.filter((job) => key(job.title) === key(mappedJob))
      : jobs.filter((job) => job.id === fallbackJobId);
    const job = jobMatches.length === 1 ? jobMatches[0] : null;
    const jobStages = job ? stages.filter((stage) => stage.jobId === job.id).sort((a, b) => a.position - b.position) : [];
    const firstStage = jobStages[0] ?? null;

    const stageValue = getRaw("stage");
    const stageMatches = stageValue && job ? jobStages.filter((stage) => key(stage.name) === key(stageValue)) : [];

    const rejectionReasonRaw = cleanText(getRaw("rejectionReason"));
    const rejectionNoteRaw = cleanText(getRaw("rejectionNote"));
    const combinedRejectionReason =
      rejectionReasonRaw && rejectionNoteRaw
        ? `${rejectionReasonRaw} — ${rejectionNoteRaw}`.slice(0, 500)
        : (rejectionReasonRaw || rejectionNoteRaw || "").slice(0, 500);

    const statusResolved = resolveApplicationStatus({
      rawStatus: getRaw("status"),
      mappedStatusHeader: mapping.status,
      archiveReasonType: archiveReasonTypeSibling,
      rejectionReason: combinedRejectionReason,
      hiredAtRaw: hiredAtSibling,
      archivedAtRaw: archivedAtSibling,
    });

    const appliedAt = parseImportDate(rawAppliedAt);
    const stageChangedAtRaw = getRaw("stageChangedAt");
    const stageChangedAt = parseImportDate(stageChangedAtRaw);
    const endedAt = parseImportDate(rawEndedAt);
    const historyStageRaw = getRaw("historyStage");
    const historyStageAtRaw = getRaw("historyStageAt");
    const historyStageAt = parseImportDate(historyStageAtRaw);

    let problem: string | null = null;
    if (!fullName || fullName.length > 200) problem = "Name is required and must be 200 characters or fewer.";
    else if (!isEmail(email)) problem = "A valid email is required for safe duplicate matching.";
    else if (input.demoMode && !isFictionalDemoEmail(email)) {
      problem = "On the public demo, CSV imports only accept fictional @example.com, @example.org, or @example.net addresses.";
    } else if (phone.length > 50 || location.length > 200 || source.length > 100) {
      problem = "Phone, location, or source is too long.";
    } else if (linkedin.invalid) {
      problem = "LinkedIn URL must be a valid HTTP(S) URL.";
    } else if (!job) {
      problem = mappedJob ? `Job “${mappedJob}” was not found uniquely.` : "Choose a valid destination job.";
    } else if (stageMatches.length > 1) {
      problem = `Stage “${stageValue}” matched more than one stage on this job.`;
    } else if ("error" in statusResolved) {
      problem = statusResolved.error;
    } else if (rawAppliedAt && !appliedAt) {
      problem = "Applied date must be YYYY-MM-DD, MM/DD/YYYY, or an ISO/UTC timestamp.";
    } else if (stageChangedAtRaw && !stageChangedAt) {
      problem = "Stage changed date must be YYYY-MM-DD, MM/DD/YYYY, or an ISO/UTC timestamp.";
    } else if (getRaw("endedAt") && !parseImportDate(getRaw("endedAt"))) {
      problem = "Ended / archived date must be YYYY-MM-DD, MM/DD/YYYY, or an ISO/UTC timestamp.";
    } else if (historyStageAtRaw && !historyStageAt) {
      problem = "Stage history event date must be YYYY-MM-DD, MM/DD/YYYY, or an ISO/UTC timestamp.";
    }

    if (problem) {
      errors.push({ number, message: problem });
      continue;
    }

    const status = "status" in statusResolved ? statusResolved.status : "active";

    // Parse stage history transitions (either single event from historyStage column or 'Stage A > Stage B' list).
    const rowTransitions: ImportedStageTransition[] = [];
    if (historyStageRaw) {
      const parts = historyStageRaw.includes(">") || historyStageRaw.includes("->")
        ? historyStageRaw.split(/\s*(?:->|>)\s*/).filter(Boolean)
        : [historyStageRaw];
      const baseTime = historyStageAt ?? appliedAt ?? new Date();
      for (const [partIdx, part] of parts.entries()) {
        const atParts = part.split("@");
        const stageLabel = atParts[0].trim();
        const explicitDate = atParts[1] ? parseImportDate(atParts[1]) : null;
        const matched = jobStages.find((s) => key(s.name) === key(stageLabel));
        if (matched) {
          rowTransitions.push({
            stageId: matched.id,
            stageName: matched.name,
            at: explicitDate ?? new Date(baseTime.getTime() + partIdx * 1000),
          });
        }
      }
    }

    const appKey = `${email}\0${job!.id}`;
    const existingPlanned = plannedByKey.get(appKey);
    if (existingPlanned) {
      // Multi-row stage event exports (e.g. Lever Visual Insights Opportunities with Stage Name + Entered Stage Event At):
      // merge distinct stage events onto the same application rather than dropping them, while still skipping repeated rows.
      const eventSignature = rowTransitions.length
        ? `${appKey}\0${rowTransitions.map((t) => `${t.stageId}@${t.at.toISOString()}`).join("|")}`
        : "";
      if (eventSignature && !seenStageEventKeys.has(eventSignature)) {
        seenStageEventKeys.add(eventSignature);
        existingPlanned.stageTransitions = [...(existingPlanned.stageTransitions ?? []), ...rowTransitions];
        mergedStageEvents++;
        if (rowFormulaNeutralized) formulaRows.push(number);
        continue;
      }
      duplicateRows.push(number);
      continue;
    }

    seenExactRowKeys.add(appKey);
    for (const t of rowTransitions) {
      seenStageEventKeys.add(`${appKey}\0${t.stageId}@${t.at.toISOString()}`);
    }

    const lastHistoryStage = rowTransitions.at(-1);
    let resolvedStage: { id: string; name: string } | null = null;
    if (stageMatches.length === 1) {
      resolvedStage = { id: stageMatches[0].id, name: stageMatches[0].name };
    } else if (stageValue) {
      const fallback = lastHistoryStage
        ? { id: lastHistoryStage.stageId, name: lastHistoryStage.stageName }
        : firstStage
          ? { id: firstStage.id, name: firstStage.name }
          : null;
      resolvedStage = fallback;
      unknownStageRows.push({
        row: number,
        stage: stageValue,
        job: job!.title,
        fallback: fallback?.name ?? "First stage",
      });
    } else {
      resolvedStage = lastHistoryStage
        ? { id: lastHistoryStage.stageId, name: lastHistoryStage.stageName }
        : firstStage
          ? { id: firstStage.id, name: firstStage.name }
          : null;
      if (!lastHistoryStage) unmappedStageRows.push(number);
    }

    const rowNotes: string[] = [];
    const noteBody = cleanText(getRaw("notes"));
    if (noteBody) rowNotes.push(noteBody);
    if (status !== "rejected" && rejectionNoteRaw) {
      rowNotes.push(`Archive note (${job!.title}): ${rejectionNoteRaw}`);
    }

    const rowScorecards: ImportedStructuredScorecard[] = [];
    const parsedFeedback = parseStructuredScorecard({
      authorEmailRaw: getRaw("scorecardAuthorEmail"),
      stageRaw: cleanText(getRaw("scorecardStage")),
      recommendationRaw: getRaw("scorecardRecommendation"),
      ratingsRaw: getRaw("scorecardRatings"),
      feedbackRaw: cleanText(getRaw("feedback")),
      defaultStageName: resolvedStage?.name ?? null,
      submittedAt: stageChangedAt ?? endedAt ?? appliedAt,
      jobTitle: job!.title,
      mappedFeedbackHeader: mapping.feedback,
    });
    if (parsedFeedback.kind === "scorecard") {
      rowScorecards.push(parsedFeedback.scorecard);
    } else if (parsedFeedback.kind === "note") {
      rowNotes.push(parsedFeedback.note);
      feedbackNoteRows.push(number);
    }

    if (rowFormulaNeutralized) formulaRows.push(number);
    if (linkedin.ignoredNonLinkedin) ignoredLinkRows.push(number);

    const defaultSource =
      preset === "greenhouse"
        ? "Imported from Greenhouse"
        : preset === "ashby"
          ? "Imported from Ashby"
          : preset === "lever"
            ? "Imported from Lever"
            : "Imported CSV";

    const plannedRow: ImportRow = {
      number,
      fullName,
      email,
      phone: phone || null,
      linkedinUrl: linkedin.url,
      location: location || null,
      source: source || defaultSource,
      tags,
      jobId: job!.id,
      jobTitle: job!.title,
      firstStageId: firstStage?.id ?? null,
      stageId: resolvedStage?.id ?? null,
      stageName: resolvedStage?.name ?? null,
      status,
      appliedAt,
      stageChangedAt,
      endedAt,
      rejectionReason: status === "rejected" ? combinedRejectionReason || null : null,
      stageTransitions: rowTransitions,
      notes: rowNotes,
      scorecards: rowScorecards,
    };

    planned.push(plannedRow);
    plannedByKey.set(appKey, plannedRow);
  }

  const existingEmails = input.existingEmails ?? new Set<string>();
  const existingApplications = input.existingApplications ?? new Set<string>();

  const existingDuplicateRows: number[] = [];
  const freshRows: ImportRow[] = [];
  for (const row of planned) {
    if (existingApplications.has(`${row.email}\0${row.jobId}`)) {
      existingDuplicateRows.push(row.number);
    } else {
      freshRows.push(row);
    }
  }

  const freshCandidateEmails = new Set(freshRows.map((row) => row.email));
  let newCandidates = 0;
  let existingCandidates = 0;
  for (const email of freshCandidateEmails) {
    if (existingEmails.has(email)) existingCandidates++;
    else newCandidates++;
  }

  const warnings: ImportWarning[] = [];
  if (planned.length > 0) {
    warnings.push({
      code: "no_consent_recorded",
      count: freshCandidateEmails.size || new Set(planned.map((r) => r.email)).size,
      message:
        "Imported candidates have no recorded privacy-notice consent timestamp (consented_at is empty). Retention rules still apply based on each candidate's historical activity dates.",
    });
  }
  if (unknownStageRows.length > 0) {
    const sample = unknownStageRows
      .slice(0, 3)
      .map((item) => `Row ${item.row} (“${item.stage}” → ${item.fallback})`)
      .join(", ");
    warnings.push({
      code: "unknown_stage_defaulted",
      count: unknownStageRows.length,
      rows: unknownStageRows.map((item) => item.row),
      message: `${unknownStageRows.length} ${unknownStageRows.length === 1 ? "row uses" : "rows use"} a stage name not found on the destination job and will be placed in its starting stage (${sample}${unknownStageRows.length > 3 ? ", …" : ""}).`,
    });
  } else if (!mapping.stage && unmappedStageRows.length > 0) {
    warnings.push({
      code: "unmapped_stage_defaulted",
      count: unmappedStageRows.length,
      rows: unmappedStageRows,
      message: `No stage column is mapped; ${unmappedStageRows.length} ${unmappedStageRows.length === 1 ? "application" : "applications"} will start in the destination job's first stage.`,
    });
  }
  if (feedbackNoteRows.length > 0) {
    warnings.push({
      code: "feedback_saved_as_note",
      count: feedbackNoteRows.length,
      rows: feedbackNoteRows,
      message: `${feedbackNoteRows.length} ${feedbackNoteRows.length === 1 ? "row has" : "rows have"} interview feedback without structured 1–4 scorecard ratings and interviewer email; this text will be preserved as candidate notes.`,
    });
  }
  if (formulaRows.length > 0) {
    warnings.push({
      code: "formula_neutralized",
      count: formulaRows.length,
      rows: formulaRows,
      message: `Neutralized spreadsheet formula prefixes (=, +, -, @) on ${formulaRows.length} ${formulaRows.length === 1 ? "row" : "rows"} (rows: ${formulaRows.slice(0, 10).join(", ")}).`,
    });
  }
  if (ignoredLinkRows.length > 0) {
    warnings.push({
      code: "non_linkedin_link_ignored",
      count: ignoredLinkRows.length,
      rows: ignoredLinkRows,
      message: `${ignoredLinkRows.length} ${ignoredLinkRows.length === 1 ? "row had" : "rows had"} non-LinkedIn links in the multi-link column that were skipped for LinkedIn URL.`,
    });
  }

  const notesToCreate = freshRows.reduce((sum, row) => sum + (row.notes?.length ?? 0), 0);
  const scorecardsToCreate = freshRows.reduce((sum, row) => sum + (row.scorecards?.length ?? 0), 0);

  return {
    rows: planned,
    errors,
    duplicateRows,
    existingDuplicateRows,
    warnings,
    counts: {
      totalCsvRows: csv.rows.length,
      readyApplications: freshRows.length,
      newCandidates,
      existingCandidates,
      duplicates: duplicateRows.length + existingDuplicateRows.length,
      repeatedInFile: duplicateRows.length,
      alreadyInWorkspace: existingDuplicateRows.length,
      skipped: errors.length,
      mergedStageEvents,
      notesToCreate,
      scorecardsToCreate,
      warnings: warnings.length,
    },
  };
}
