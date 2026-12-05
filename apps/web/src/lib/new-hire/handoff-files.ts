/**
 * CSV and JSON export and external-field import for Hire-to-Day-1 handoffs (#275).
 *
 * Pure module (no database or Next.js imports) so permissions, confidential-job scoping,
 * compensation exclusion (`docs/onboarding/architecture.md`), formula-injection escaping (`toCsv`),
 * and restricted HRIS column rejection are deterministically tested.
 */
import { toCsv } from "../csv";
import { can, isPermission, type Actor, type Permission } from "../permissions";
import { isUuid } from "../validation";
import { HANDOFF_CONTRACT_VERSION } from "../webhook-test-payloads";

export type HireExportStatus = "pending" | "preboarding" | "active" | "completed" | "cancelled" | "no_show";
export type HirePlanStatus = "draft" | "active" | "completed" | "cancelled" | null;
export type CanonicalHireType = "full_time" | "part_time" | "contractor" | "intern" | "temporary" | "other";
export type ExportHireType = CanonicalHireType | "contract" | "internship";
export type ExportWorkArrangement = "onsite" | "hybrid" | "remote";

export const CSV_MAX_BYTES = 2 * 1024 * 1024;
export const CSV_MAX_ROWS = 5_000;

export type ExportableHireRow = {
  id: string;
  applicationId: string;
  candidateId: string;
  fullName: string;
  contactEmail: string | null;
  workEmail?: string | null;
  externalRef?: string | null;
  jobId: string;
  jobTitle: string;
  jobConfidential?: boolean;
  status: HireExportStatus;
  hireType: ExportHireType | null;
  department: string | null;
  location: string | null;
  workArrangement: ExportWorkArrangement | null;
  startDate: string | null;
  managerUserId: string | null;
  managerName: string | null;
  managerEmail?: string | null;
  planStatus?: HirePlanStatus;
  tasksCompleted?: number | null;
  tasksTotal?: number | null;
  createdAt: Date | string;
  updatedAt: Date | string;
};

export type ExportedHireJsonRow = {
  id: string;
  application_id: string;
  candidate_id: string;
  full_name: string;
  contact_email: string | null;
  work_email: string | null;
  external_ref: string | null;
  job_id: string;
  job_title: string;
  status: HireExportStatus;
  hire_type: CanonicalHireType | null;
  department: string | null;
  location: string | null;
  work_arrangement: ExportWorkArrangement | null;
  start_date: string | null;
  manager_user_id: string | null;
  manager_name: string | null;
  manager_email: string | null;
  plan_status: HirePlanStatus;
  tasks_completed: number | null;
  tasks_total: number | null;
  created_at: string;
  updated_at: string;
};

export type HiresExportDocument = {
  format: "pennyats-hires-export";
  schema_version: string;
  exported_at: string;
  hires: ExportedHireJsonRow[];
};

/** Normalize any CSV header or JSON key (`"Social Security #"` / `routingNumber` -> `social_security` / `routing_number`). */
export function normalizeColumnKey(raw: string): string {
  return raw
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

const RESTRICTED_NORMALIZED_TOKEN_PATTERN =
  /(^|_)(ssn|social_security|tax_id|tin|ein|ni_number|sin|routing|account_number|bank_account|direct_deposit|iban|swift|passport|drivers_license|driver_s_license|license_number|national_id|government_id|i9|i_9|work_auth|work_authorization|comp_amount|comp_min|comp_max|compensation|salary|base_pay|pay_rate|wage|bonus|equity|eeo|gender|race|ethnicity|veteran|disability)(_|$)/;

const HIRE_TYPE_NORMALIZATION: Record<string, CanonicalHireType> = {
  full_time: "full_time",
  part_time: "part_time",
  contract: "contractor",
  contractor: "contractor",
  internship: "intern",
  intern: "intern",
  temporary: "temporary",
  other: "other",
};

const VALID_ARRANGEMENTS = new Set<string>(["onsite", "hybrid", "remote"]);
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SIMPLE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isRealIsoDate(value: string): boolean {
  const m = ISO_DATE.exec(value);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** Undo spreadsheet formula-injection prefix (`'=`, `'+`, `'-`, `'@`) added by `toCsv` on export. */
function unescapeSpreadsheetCell(value: string): string {
  return value.length >= 2 && value[0] === "'" && /^[=+\-@\t\r]/.test(value.slice(1)) ? value.slice(1) : value;
}

/**
 * Check whether `actor` may view a hire on `jobId`.
 * Uses `onboarding.view` once Phase 1 (#268) is present in `PERMISSIONS`. On `main` before #268
 * merges, checks `candidates.view_all` (Admin, Head of Talent, TA Manager, Recruiter, Coordinator)
 * or a hiring team role with `notes.phone_screen.read` on that job (Hiring Manager, Recruiter,
 * Coordinator), matching the exact Phase 0 matrix and blocking Interviewer, Viewer, and Executive.
 */
export function canActorViewHire(
  actor: Actor,
  row: Pick<ExportableHireRow, "jobId" | "jobConfidential" | "managerUserId">,
  opts: { visibleJobIds?: readonly string[] | null } = {},
): boolean {
  if (opts.visibleJobIds !== undefined && opts.visibleJobIds !== null && !opts.visibleJobIds.includes(row.jobId)) {
    return false;
  }
  if (row.jobConfidential && !can(actor, "jobs.view_confidential") && !actor.jobPermissions?.[row.jobId]) {
    return false;
  }
  if (isPermission("onboarding.view")) {
    return can(actor, "onboarding.view" as Permission, { jobId: row.jobId });
  }
  return (
    can(actor, "candidates.view_all") ||
    Boolean(actor.jobPermissions?.[row.jobId]?.includes("notes.phone_screen.read"))
  );
}

/**
 * Check whether `actor` may update hire logistics on `jobId` (#268 / #275).
 * Uses `onboarding.manage_hires` once #268 merges; on `main`, matches Admin, Head of Talent,
 * TA Manager, Recruiter globally, and the `recruiter` team role on that job.
 */
export function canActorManageHire(
  actor: Actor,
  jobId: string,
  opts: { visibleJobIds?: readonly string[] | null; jobConfidential?: boolean } = {},
): boolean {
  if (opts.visibleJobIds !== undefined && opts.visibleJobIds !== null && !opts.visibleJobIds.includes(jobId)) {
    return false;
  }
  if (opts.jobConfidential && !can(actor, "jobs.view_confidential") && !actor.jobPermissions?.[jobId]) {
    return false;
  }
  if (isPermission("onboarding.manage_hires")) {
    return can(actor, "onboarding.manage_hires" as Permission, { jobId });
  }
  return can(actor, "jobs.edit_compensation", { jobId }) && can(actor, "applications.hire", { jobId });
}

const iso = (d: Date | string) => (typeof d === "string" ? d : d.toISOString());

export function filterAndSerializeHiresForExport(
  actor: Actor,
  rows: readonly ExportableHireRow[],
  opts: { visibleJobIds?: readonly string[] | null } = {},
): ExportedHireJsonRow[] {
  return rows
    .filter((row) => canActorViewHire(actor, row, opts))
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((row) => ({
      id: row.id,
      application_id: row.applicationId,
      candidate_id: row.candidateId,
      full_name: row.fullName,
      contact_email: row.contactEmail,
      work_email: row.workEmail ?? null,
      external_ref: row.externalRef ?? null,
      job_id: row.jobId,
      job_title: row.jobTitle,
      status: row.status,
      hire_type: row.hireType ? (HIRE_TYPE_NORMALIZATION[row.hireType] ?? null) : null,
      department: row.department,
      location: row.location,
      work_arrangement: row.workArrangement,
      start_date: row.startDate,
      manager_user_id: row.managerUserId,
      manager_name: row.managerName,
      manager_email: row.managerEmail ?? null,
      plan_status: row.planStatus ?? null,
      tasks_completed: row.tasksCompleted ?? null,
      tasks_total: row.tasksTotal ?? null,
      created_at: iso(row.createdAt),
      updated_at: iso(row.updatedAt),
    }));
}

/**
 * Export visible hires and plan status as a versioned JSON document (`1.0.0`).
 * Never includes compensation, per `docs/onboarding/architecture.md`.
 */
export function exportHiresToJson(
  actor: Actor,
  rows: readonly ExportableHireRow[],
  opts: { visibleJobIds?: readonly string[] | null; exportedAt?: Date } = {},
): HiresExportDocument {
  return {
    format: "pennyats-hires-export",
    schema_version: HANDOFF_CONTRACT_VERSION,
    exported_at: (opts.exportedAt ?? new Date()).toISOString(),
    hires: filterAndSerializeHiresForExport(actor, rows, opts),
  };
}

/**
 * Export visible hires and plan status as RFC 4180 CSV with spreadsheet formula escaping.
 * Never includes compensation, per `docs/onboarding/architecture.md`.
 */
export function exportHiresToCsv(
  actor: Actor,
  rows: readonly ExportableHireRow[],
  opts: { visibleJobIds?: readonly string[] | null } = {},
): string {
  const serialized = filterAndSerializeHiresForExport(actor, rows, opts);
  const head = [
    "hire_id",
    "application_id",
    "candidate_id",
    "full_name",
    "contact_email",
    "work_email",
    "external_ref",
    "job_id",
    "job_title",
    "status",
    "hire_type",
    "department",
    "location",
    "work_arrangement",
    "start_date",
    "manager_user_id",
    "manager_name",
    "manager_email",
    "plan_status",
    "tasks_completed",
    "tasks_total",
    "created_at",
    "updated_at",
  ];
  const csvRows = serialized.map((r) => [
    r.id,
    r.application_id,
    r.candidate_id,
    r.full_name,
    r.contact_email,
    r.work_email,
    r.external_ref,
    r.job_id,
    r.job_title,
    r.status,
    r.hire_type,
    r.department,
    r.location,
    r.work_arrangement,
    r.start_date,
    r.manager_user_id,
    r.manager_name,
    r.manager_email,
    r.plan_status,
    r.tasks_completed,
    r.tasks_total,
    r.created_at,
    r.updated_at,
  ]);
  return toCsv(head, csvRows);
}

/* ---------- Import of external hire fields ---------- */

export type HireImportTarget = {
  hireId: string;
  applicationId: string;
  jobId: string;
  jobConfidential?: boolean;
};

export type HireImportPatch = {
  hireId: string;
  startDate?: string | null;
  managerUserId?: string | null;
  hireType?: CanonicalHireType | null;
  department?: string | null;
  location?: string | null;
  workArrangement?: ExportWorkArrangement | null;
  workEmail?: string | null;
  externalRef?: string | null;
};

export type HireImportResult =
  | { ok: true; updates: HireImportPatch[]; skippedNotFound: number }
  | { ok: false; error: string; row?: number };

export type ParsedHireCsv =
  | { ok: true; rawHeaders: string[]; headers: string[]; rows: Record<string, string>[] }
  | { ok: false; error: string };

/** Parse RFC 4180 CSV text with byte, row, quote, duplicate-header, and formula-prefix checks. */
export function parseHireCsvText(rawText: string): ParsedHireCsv {
  if (Buffer.byteLength(rawText, "utf8") > CSV_MAX_BYTES) {
    return { ok: false, error: "CSV file exceeds the 2 MB limit." };
  }
  const text = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  const grid: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell.length === 0) {
      quoted = true;
    } else if (ch === '"') {
      return { ok: false, error: "Malformed CSV: unescaped quote inside an unquoted cell." };
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      grid.push(row);
      row = [];
      cell = "";
      if (grid.length > CSV_MAX_ROWS + 1) {
        return { ok: false, error: `CSV exceeds the ${CSV_MAX_ROWS}-row limit.` };
      }
    } else {
      cell += ch;
    }
  }
  if (quoted) {
    return { ok: false, error: "Malformed CSV: unclosed double quote." };
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    grid.push(row);
  }

  const nonEmpty = grid.filter((r) => r.some((c) => c.trim().length > 0));
  if (nonEmpty.length === 0) return { ok: true, rawHeaders: [], headers: [], rows: [] };
  if (nonEmpty.length - 1 > CSV_MAX_ROWS) {
    return { ok: false, error: `CSV exceeds the ${CSV_MAX_ROWS}-row limit.` };
  }

  const rawHeaders = nonEmpty[0].map((h) => h.trim());
  const headers = rawHeaders.map(normalizeColumnKey);
  const seenHeaders = new Set<string>();
  for (let i = 0; i < headers.length; i++) {
    const h = headers[i];
    if (!h) return { ok: false, error: `Column ${i + 1} has an empty header.` };
    if (seenHeaders.has(h)) {
      return { ok: false, error: `Duplicate column header "${rawHeaders[i]}".` };
    }
    seenHeaders.add(h);
  }

  const rows = nonEmpty.slice(1).map((cells) =>
    Object.fromEntries(headers.map((h, idx) => [h, unescapeSpreadsheetCell(cells[idx] ?? "").trim()])),
  );
  return { ok: true, rawHeaders, headers, rows };
}

/**
 * Validate and prepare external hire field updates from CSV or JSON (`{ hires: [...] }` or `[...]`).
 * Refuses any import containing SSN, tax, bank, government ID, I-9, EEO, or compensation columns.
 */
export function prepareHireFieldImport(opts: {
  actor: Actor;
  input: string | unknown;
  format: "csv" | "json";
  existingHires: readonly HireImportTarget[];
  usersByEmail?: ReadonlyMap<string, string>;
  visibleJobIds?: readonly string[] | null;
}): HireImportResult {
  let rawRows: Record<string, unknown>[] = [];
  const columnOriginalLabel = new Map<string, string>();

  if (opts.format === "csv") {
    if (typeof opts.input !== "string") return { ok: false, error: "CSV import expects text." };
    const parsed = parseHireCsvText(opts.input);
    if (!parsed.ok) return parsed;
    if (parsed.headers.length === 0) return { ok: false, error: "The CSV file is empty." };
    parsed.headers.forEach((norm, idx) => columnOriginalLabel.set(norm, parsed.rawHeaders[idx]));
    rawRows = parsed.rows;
  } else {
    if (typeof opts.input === "string" && Buffer.byteLength(opts.input, "utf8") > CSV_MAX_BYTES) {
      return { ok: false, error: "JSON import exceeds the 2 MB limit." };
    }
    let data = opts.input;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch {
        return { ok: false, error: "Invalid JSON syntax." };
      }
    }
    const list = Array.isArray(data)
      ? data
      : data && typeof data === "object" && Array.isArray((data as Record<string, unknown>).hires)
        ? ((data as Record<string, unknown>).hires as unknown[])
        : null;
    if (!list) return { ok: false, error: "JSON import expects an array of hires or an object with a `hires` array." };
    if (list.length > CSV_MAX_ROWS) {
      return { ok: false, error: `JSON import exceeds the ${CSV_MAX_ROWS}-row limit.` };
    }
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        return { ok: false, error: `Row ${i + 1} must be a JSON object.`, row: i + 1 };
      }
      const normalized: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
        const norm = normalizeColumnKey(k);
        if (!columnOriginalLabel.has(norm)) columnOriginalLabel.set(norm, k);
        normalized[norm] = v;
      }
      rawRows.push(normalized);
    }
  }

  for (const [normCol, rawLabel] of columnOriginalLabel.entries()) {
    if (RESTRICTED_NORMALIZED_TOKEN_PATTERN.test(normCol)) {
      return {
        ok: false,
        error: `Column "${rawLabel}" cannot be imported into PennyATS. Tax identifiers, banking details, government IDs, I-9 documents, EEO answers, and pay belong in your HRIS or offer records.`,
      };
    }
  }

  const hasLookupKey =
    columnOriginalLabel.has("hire_id") || columnOriginalLabel.has("id") || columnOriginalLabel.has("application_id");
  if (!hasLookupKey) {
    return { ok: false, error: "Include `hire_id` (or `application_id`) to match existing hires." };
  }

  const byHireId = new Map(opts.existingHires.map((h) => [h.hireId.toLowerCase(), h]));
  const byAppId = new Map(opts.existingHires.map((h) => [h.applicationId.toLowerCase(), h]));

  const updates: HireImportPatch[] = [];
  let skippedNotFound = 0;

  for (let idx = 0; idx < rawRows.length; idx++) {
    const r = rawRows[idx];
    const rowNum = idx + 1;
    const rawHireId = String(r.hire_id ?? r.id ?? "").trim();
    const rawAppId = String(r.application_id ?? "").trim();

    if (!rawHireId && !rawAppId) {
      return { ok: false, error: `Row ${rowNum}: missing hire_id or application_id.`, row: rowNum };
    }
    if (rawHireId && !isUuid(rawHireId)) {
      return { ok: false, error: `Row ${rowNum}: hire_id must be a UUID.`, row: rowNum };
    }
    if (rawAppId && !isUuid(rawAppId)) {
      return { ok: false, error: `Row ${rowNum}: application_id must be a UUID.`, row: rowNum };
    }

    const fromHireId = rawHireId ? byHireId.get(rawHireId.toLowerCase()) : undefined;
    const fromAppId = rawAppId ? byAppId.get(rawAppId.toLowerCase()) : undefined;
    if (rawHireId && rawAppId && fromHireId && fromAppId && fromHireId.hireId !== fromAppId.hireId) {
      return { ok: false, error: `Row ${rowNum}: hire_id and application_id refer to different hires.`, row: rowNum };
    }
    const target = rawHireId ? fromHireId : fromAppId;
    // Treat invisible or unauthorized jobs identically to unknown IDs so confidential hires never leak.
    if (
      !target ||
      !canActorManageHire(opts.actor, target.jobId, {
        visibleJobIds: opts.visibleJobIds,
        jobConfidential: target.jobConfidential,
      })
    ) {
      skippedNotFound++;
      continue;
    }

    const patch: HireImportPatch = { hireId: target.hireId };
    const hasField = (name: string) => name in r && r[name] !== undefined;
    const strOrNull = (val: unknown): string | null => {
      if (val === null || val === undefined) return null;
      const s = String(val).trim();
      return s === "" ? null : s;
    };

    if (hasField("start_date")) {
      const v = strOrNull(r.start_date);
      if (v !== null && !isRealIsoDate(v)) {
        return { ok: false, error: `Row ${rowNum}: start_date must be YYYY-MM-DD.`, row: rowNum };
      }
      patch.startDate = v;
    }

    if (hasField("manager_user_id") || hasField("manager_id")) {
      const v = strOrNull(r.manager_user_id ?? r.manager_id);
      if (v !== null && !isUuid(v)) {
        return { ok: false, error: `Row ${rowNum}: manager_user_id must be a UUID.`, row: rowNum };
      }
      patch.managerUserId = v;
    } else if (hasField("manager_email")) {
      const email = strOrNull(r.manager_email);
      if (email === null) {
        patch.managerUserId = null;
      } else {
        const resolved = opts.usersByEmail?.get(email.toLowerCase());
        if (!resolved) {
          return { ok: false, error: `Row ${rowNum}: unknown active user for manager_email "${email}".`, row: rowNum };
        }
        patch.managerUserId = resolved;
      }
    }

    if (hasField("hire_type")) {
      const v = strOrNull(r.hire_type);
      if (v !== null && !(v in HIRE_TYPE_NORMALIZATION)) {
        return { ok: false, error: `Row ${rowNum}: unsupported hire_type "${v}".`, row: rowNum };
      }
      patch.hireType = v === null ? null : HIRE_TYPE_NORMALIZATION[v];
    }

    if (hasField("work_arrangement")) {
      const v = strOrNull(r.work_arrangement);
      if (v !== null && !VALID_ARRANGEMENTS.has(v)) {
        return { ok: false, error: `Row ${rowNum}: work_arrangement must be onsite, hybrid, or remote.`, row: rowNum };
      }
      patch.workArrangement = v as ExportWorkArrangement | null;
    }

    for (const [col, prop] of [
      ["department", "department"],
      ["location", "location"],
      ["external_ref", "externalRef"],
    ] as const) {
      if (hasField(col)) {
        const v = strOrNull(r[col]);
        if (v !== null && v.length > 200) {
          return { ok: false, error: `Row ${rowNum}: ${col} must be 200 characters or fewer.`, row: rowNum };
        }
        patch[prop] = v;
      }
    }

    if (hasField("work_email")) {
      const v = strOrNull(r.work_email);
      if (v !== null && (v.length > 254 || !SIMPLE_EMAIL.test(v))) {
        return { ok: false, error: `Row ${rowNum}: work_email must be a valid email address.`, row: rowNum };
      }
      patch.workEmail = v;
    }

    updates.push(patch);
  }

  return { ok: true, updates, skippedNotFound };
}
