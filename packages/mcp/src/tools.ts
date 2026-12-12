/**
 * The tools an agent gets. Each one calls the PennyATS API with the configured key, so the key's
 * scopes and its user's role decide what actually works.
 *
 * Safety:
 * - kind "read" tools are always available. "write" and "destructive" tools exist only when the
 *   server runs in read-write mode (off by default).
 * - "destructive" tools (reject, send email, delete) do nothing unless called with confirm: true.
 *   Without it they return a preview of exactly what would happen, so the agent can show the
 *   person and ask first.
 */
import { z } from "zod";
import { PennyApiError, PennyClient, seg } from "./client.js";

const HIRE_TYPE = z.enum(["full_time", "part_time", "contract", "internship", "temporary"]);

export type ToolKind = "read" | "write" | "destructive";

export type ToolDef = {
  name: string;
  title: string;
  description: string;
  kind: ToolKind;
  input: z.ZodRawShape;
  run: (client: PennyClient, args: any) => Promise<unknown>;
  /** Destructive tools only: what would happen, shown when confirm isn't true. */
  preview?: (client: PennyClient, args: any) => Promise<unknown>;
};

const id = (what: string) =>
  z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "Must be a UUID.").describe(`The ${what} id (a UUID from another tool's result).`);
const confirm = z
  .boolean()
  .optional()
  .describe("Must be true to actually do this. Call once without it to get a preview, show it to the person, and only confirm after they agree.");

const REPORT_TABLES = ["funnel", "jobs", "trend", "stages", "sources", "reasons", "interviewers", "apply"] as const;

/** Rows as objects keyed by the table's column names, which is easier for a model to read. */
function tableRows(report: { head: string[]; rows: unknown[][] }) {
  return report.rows.map((row) => Object.fromEntries(report.head.map((h, i) => [h, row[i]])));
}

function slimCandidate(c: any) {
  return {
    id: c.id,
    full_name: c.full_name,
    email: c.email,
    location: c.location,
    source: c.source,
    tags: c.tags,
    added: c.created_at,
    match_reasons: c.match_reasons,
  };
}

async function optional<T>(load: () => Promise<T>, label: string): Promise<T | string> {
  try {
    return await load();
  } catch (err: any) {
    if (err?.status === 403) return `Not available: ${label} needs a scope this key doesn't have.`;
    throw err;
  }
}

export const TOOLS: ToolDef[] = [
  {
    name: "whoami",
    title: "Who am I",
    kind: "read",
    description: "Show the PennyATS user this connection acts as, their role, and the key's scopes. Call this first if a tool says something is missing or forbidden.",
    input: {},
    run: async (client) => client.get("/me"),
  },
  {
    name: "search_candidates",
    title: "Search candidates",
    kind: "read",
    description:
      'Search candidates by relevance for positive search terms, otherwise newest first. `query` supports AND, OR, NOT, and "quoted phrases" across profile, tags, resume text, notes, and history. Combine with filters. Returns up to `limit` results and a `next_cursor` for more.',
    input: {
      query: z.string().max(200).optional().describe('Boolean search, e.g. "rust OR go" NOT intern'),
      sort: z.enum(["relevance", "newest"]).optional(),
      job_id: id("job").optional(),
      stage: z.string().max(200).optional().describe("Stage name, e.g. Onsite. Case-insensitive, across jobs."),
      status: z.enum(["active", "hired", "rejected", "withdrawn"]).optional(),
      tag: z.string().max(60).optional(),
      added_since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("YYYY-MM-DD"),
      limit: z.number().int().min(1).max(100).default(20),
      cursor: z.string().optional().describe("next_cursor from a previous call"),
    },
    run: async (client, a) => {
      const page = await client.get("/candidates", {
        q: a.query,
        sort: a.sort,
        job_id: a.job_id,
        stage: a.stage,
        status: a.status,
        tag: a.tag,
        created_from: a.added_since,
        limit: a.limit ?? 20,
        cursor: a.cursor,
      });
      return { candidates: page.data.map(slimCandidate), next_cursor: page.next_cursor };
    },
  },
  {
    name: "get_candidate",
    title: "View a candidate",
    kind: "read",
    description: "A candidate's profile, every application you can see (job, stage, status, rejection reason, submitted question answers), tags, and their most recent notes.",
    input: { candidate_id: id("candidate") },
    run: async (client, a) => {
      const candidate = await client.get(`/candidates/${seg(a.candidate_id)}`);
      const notes = await optional(() => client.get(`/candidates/${seg(a.candidate_id)}/notes`, { limit: 10 }).then((p) => p.data), "notes");
      return { ...candidate, recent_notes: notes };
    },
  },
  {
    name: "list_jobs",
    title: "List jobs",
    kind: "read",
    description: "Jobs you can see, with their pipeline stages in order (ids and names). Use stage ids with move_candidate_stage.",
    input: { status: z.enum(["draft", "open", "closed"]).optional().describe("Defaults to all statuses.") },
    run: async (client, a) => {
      const jobs: any[] = [];
      let cursor: string | null = null;
      do {
        const page: any = await client.get("/jobs", { status: a.status, limit: 100, cursor });
        jobs.push(...page.data);
        cursor = page.next_cursor;
      } while (cursor && jobs.length < 500);
      return jobs.map((j) => ({
        id: j.id,
        title: j.title,
        status: j.status,
        department: j.department,
        location: j.location,
        stages: j.stages.map((s: any) => ({ id: s.id, name: s.name })),
      }));
    },
  },
  {
    name: "suggest_past_candidates",
    title: "Suggest past candidates for a job",
    kind: "read",
    description:
      "Find consented, unhired past applicants from other jobs you can see who may fit a job, with plain reasons and no numeric fit score. Read-only; mirrors GET /api/v1/jobs/{id}/rediscovery and honors the key's scopes.",
    input: {
      job_id: id("job"),
      prior_job_id: id("prior job").optional(),
      stage: z.string().max(120).optional().describe("Stage name reached on a prior job (case-insensitive)."),
      silver_medalists_only: z.boolean().optional().describe("Return only silver medalists."),
      source: z.string().max(120).optional(),
      tag: z.string().max(60).optional(),
      location: z.string().max(120).optional(),
      window_months: z.number().int().min(1).max(120).optional().describe("Look-back window in months (default 24)."),
      limit: z.number().int().min(1).max(50).default(25),
      offset: z.number().int().min(0).max(250).default(0),
    },
    run: async (client, a) => {
      const res = await client.get(`/jobs/${seg(a.job_id)}/rediscovery`, {
        prior_job_id: a.prior_job_id,
        stage: a.stage,
        silver_medalists_only: a.silver_medalists_only ? "true" : undefined,
        source: a.source,
        tag: a.tag,
        location: a.location,
        window_months: a.window_months,
        limit: a.limit ?? 25,
        offset: a.offset ?? 0,
      });
      return { candidates: res.data };
    },
  },
  {
    name: "list_applications",
    title: "List applications",
    kind: "read",
    description: "Applications, newest first, filtered by job, stage, status, or candidate. Use it to find who is in a stage or who applied recently.",
    input: {
      job_id: id("job").optional(),
      stage_id: id("stage").optional(),
      candidate_id: id("candidate").optional(),
      status: z.enum(["active", "hired", "rejected", "withdrawn"]).optional(),
      limit: z.number().int().min(1).max(100).default(50),
      cursor: z.string().optional(),
    },
    run: async (client, a) => {
      const page = await client.get("/applications", {
        job_id: a.job_id,
        stage_id: a.stage_id,
        candidate_id: a.candidate_id,
        status: a.status,
        limit: a.limit ?? 50,
        cursor: a.cursor,
      });
      return { applications: page.data, next_cursor: page.next_cursor };
    },
  },
  {
    name: "get_scorecards",
    title: "Read scorecards",
    kind: "read",
    description:
      "Interview scorecards on one application: recommendation, 1 to 4 ratings, and summary. Interviewer connections only see others' scorecards after submitting their own; hidden_count says how many are hidden.",
    input: { application_id: id("application") },
    run: async (client, a) => client.get(`/applications/${seg(a.application_id)}/scorecards`),
  },
  {
    name: "get_candidate_integrity",
    title: "Read integrity observations",
    kind: "read",
    description:
      "Integrity observations for one candidate (for example the same phone or resume file on another record), their review status, recent check runs, and whether the candidate confirmed their email. These are prompts for a person to look, never conclusions: there is no score, and you must not describe a candidate as fraudulent or fake. Related records the key's user cannot see are only counted.",
    input: { candidate_id: id("candidate") },
    run: async (client, a) => client.get(`/candidates/${seg(a.candidate_id)}/integrity`),
  },
  {
    name: "run_report",
    title: "Run a report",
    kind: "read",
    description:
      "Hiring reports, the same as the Reports page. funnel: how many reached each stage. jobs: per-job applicants, active, hires, days to hire. trend: applications and hires by month. stages: average and median days in each stage. sources: applicants, advanced, and hires by source. reasons: rejection reasons. interviewers: scorecards submitted per interviewer. apply: careers page views, apply starts, and submits.",
    input: {
      report: z.enum(REPORT_TABLES),
      job_id: id("job").optional().describe("Limit to one job. Some reports (funnel, stages) need one."),
      period: z.enum(["30", "90", "365", "all"]).default("90").describe("Days back, or all"),
    },
    run: async (client, a) => {
      const report = await client.get(`/reports/${seg(a.report)}`, { job_id: a.job_id, period: a.period ?? "90" });
      return { report: report.table, period: a.period ?? "90", rows: tableRows(report) };
    },
  },
  {
    name: "list_email_templates",
    title: "List email templates",
    kind: "read",
    description: "Email templates you can draft from, with ids and subjects.",
    input: {},
    run: async (client) => (await client.get("/email-templates")).data,
  },
  {
    name: "draft_email",
    title: "Draft an email from a template",
    kind: "read",
    description: "Fill a template with one application's details (name, job, stage, company). Nothing is sent or saved. Show the draft to the person; sending is send_email.",
    input: { application_id: id("application"), template_id: id("template") },
    run: async (client, a) => {
      const draft = await client.post(`/applications/${seg(a.application_id)}/email-drafts`, { template_id: a.template_id });
      return { to: draft.to, subject: draft.subject, body: draft.text };
    },
  },

  {
    name: "list_hires",
    title: "List hires",
    kind: "read",
    description:
      "List hire records (people whose application was hired), newest first, on jobs the connected user can see. Each has a status (pending, preboarding, active, completed, cancelled, no_show), start date, manager, and missing_fields: details still to fill in. Needs the hires:read scope.",
    input: {
      job_id: id("job").optional(),
      status: z.enum(["pending", "preboarding", "active", "completed", "cancelled", "no_show"]).optional(),
      incomplete: z.boolean().optional().describe("Only hires with details still missing"),
      limit: z.number().int().min(1).max(100).optional(),
      cursor: z.string().max(500).optional().describe("next_cursor from the previous page"),
    },
    run: async (client, a) =>
      client.get("/hires", { job_id: a.job_id, status: a.status, incomplete: a.incomplete === undefined ? undefined : String(a.incomplete), limit: a.limit, cursor: a.cursor }),
  },
  {
    name: "get_hire",
    title: "Get a hire",
    kind: "read",
    description: "One hire record: status, start date, manager, hire type, department, location, work arrangement, and missing_fields. Needs hires:read.",
    input: { hire_id: id("hire") },
    run: async (client, a) => client.get(`/hires/${seg(a.hire_id)}`),
  },

  /* ---------- Writes (read-write mode only) ---------- */

  {
    name: "move_candidate_stage",
    title: "Move a candidate to another stage",
    kind: "write",
    description:
      "Move an active application to another stage of its job, like dragging the card on the pipeline board. This logs stage history, creates that stage's planned interviews, sends the stage's automatic email if one is set up, and notifies the hiring team. Give stage_id or stage_name.",
    input: {
      application_id: id("application"),
      stage_id: id("stage").optional(),
      stage_name: z.string().max(100).optional().describe("Stage name on the application's job, e.g. Onsite"),
    },
    run: async (client, a) => {
      let stageId: string | undefined = a.stage_id;
      if (!stageId) {
        if (!a.stage_name) throw new Error("Give stage_id or stage_name.");
        const app = await client.get(`/applications/${seg(a.application_id)}`);
        const stages = (await client.get(`/jobs/${seg(app.job_id)}/stages`)).data as { id: string; name: string }[];
        const match = stages.find((s) => s.name.toLowerCase() === String(a.stage_name).trim().toLowerCase());
        if (!match) throw new Error(`No stage named "${a.stage_name}" on this job. Stages: ${stages.map((s) => s.name).join(", ")}.`);
        stageId = match.id;
      }
      const moved = await client.post(`/applications/${seg(a.application_id)}/move`, { stage_id: stageId });
      return { moved: true, application: moved };
    },
  },
  {
    name: "add_note",
    title: "Add a note to a candidate",
    kind: "write",
    description: "Add a note to a candidate's profile, written as the connected user. Notes are visible to everyone who can see the candidate.",
    input: { candidate_id: id("candidate"), body: z.string().min(1).max(10_000) },
    run: async (client, a) => client.post(`/candidates/${seg(a.candidate_id)}/notes`, { body: a.body }),
  },
  {
    name: "create_hire",
    title: "Create a hire record",
    kind: "write",
    description:
      "Create the hire record for an application that is already hired and has none (hiring through the pipeline creates it automatically). Details left out are prefilled from the job. Emits the hire.created webhook; sends nothing to anyone. Needs hires:write.",
    input: {
      application_id: id("application"),
      start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("YYYY-MM-DD"),
      manager_user_id: id("manager (a user)").optional(),
      hire_type: HIRE_TYPE.optional(),
      department: z.string().max(200).optional(),
      location: z.string().max(200).optional(),
      work_arrangement: z.enum(["onsite", "hybrid", "remote"]).optional(),
    },
    run: async (client, a) => client.post("/hires", a),
  },
  {
    name: "update_hire",
    title: "Update a hire's details",
    kind: "write",
    description: "Fill in or correct a hire's start date, manager, hire type, department, location, or work arrangement. Send only what changes. Emits hire.updated. Needs hires:write.",
    input: {
      hire_id: id("hire"),
      start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe("YYYY-MM-DD, or null to clear"),
      manager_user_id: id("manager (a user)").nullable().optional(),
      hire_type: HIRE_TYPE.nullable().optional(),
      department: z.string().max(200).nullable().optional(),
      location: z.string().max(200).nullable().optional(),
      work_arrangement: z.enum(["onsite", "hybrid", "remote"]).nullable().optional(),
    },
    run: async (client, a) => {
      const { hire_id, ...patch } = a;
      return client.patch(`/hires/${seg(hire_id)}`, patch);
    },
  },
  {
    name: "reject_application",
    title: "Reject an application",
    kind: "destructive",
    description:
      "Reject an application with a standard reason (call without confirm to see the allowed reasons in the preview). The candidate leaves the active pipeline. It can be reopened later in the app.",
    input: {
      application_id: id("application"),
      reason: z.string().max(200).describe('A standard reason, e.g. "Not enough relevant experience"'),
      note: z.string().max(400).optional(),
      confirm,
    },
    preview: async (client, a) => {
      const app = await client.get(`/applications/${seg(a.application_id)}`);
      const candidate = await optional(() => client.get(`/candidates/${seg(app.candidate_id)}`), "the candidate's name");
      return {
        would: "reject this application",
        candidate: typeof candidate === "string" ? app.candidate_id : candidate.full_name,
        job: app.job_title,
        current_stage: app.stage_name,
        current_status: app.status,
        reason: a.reason,
        note: a.note ?? null,
      };
    },
    run: async (client, a) => {
      const app = await client.post(`/applications/${seg(a.application_id)}/status`, { status: "rejected", reason: a.reason, note: a.note });
      return { rejected: true, application: app };
    },
  },
  {
    name: "cancel_hire",
    title: "Cancel a hire",
    kind: "destructive",
    description:
      "Cancel a pending or preboarding hire with a reason code (for example the person withdrew before starting). This only changes the hire record: the application stays hired until someone changes it in the app, which is refused until the hire is cancelled. Emits the hire.cancelled webhook (code only), which downstream systems may act on.",
    input: {
      hire_id: id("hire"),
      reason_code: z.enum(["offer_declined", "offer_rescinded", "withdrew", "no_show", "other"]).describe("Why the hire is cancelled"),
      note: z.string().max(500).optional().describe("Free text for staff. Never sent in events."),
      confirm,
    },
    preview: async (client, a) => {
      const hire = await client.get(`/hires/${seg(a.hire_id)}`);
      return {
        would: "cancel this hire and send the hire.cancelled webhook to subscribed systems",
        candidate: hire.full_name,
        job: hire.job_title,
        current_status: hire.status,
        start_date: hire.start_date,
        reason_code: a.reason_code,
        application_unchanged: "The application stays hired.",
      };
    },
    run: async (client, a) => {
      const hire = await client.post(`/hires/${seg(a.hire_id)}/cancel`, { reason_code: a.reason_code, note: a.note });
      return { cancelled: true, hire };
    },
  },
  {
    name: "start_hire",
    title: "Confirm Day 1 for a hire",
    kind: "destructive",
    description:
      "Confirm that a pending or preboarding hire started: the hire becomes active and the hire.started webhook is sent, which downstream systems (IT, payroll, chat) may act on. PennyATS itself emails no one. Needs hires:write.",
    input: { hire_id: id("hire"), confirm },
    preview: async (client, a) => {
      const hire = await client.get(`/hires/${seg(a.hire_id)}`);
      return {
        would: "mark this hire active and send the hire.started webhook to subscribed systems",
        candidate: hire.full_name,
        job: hire.job_title,
        current_status: hire.status,
        start_date: hire.start_date,
      };
    },
    run: async (client, a) => ({ started: true, hire: await client.post(`/hires/${seg(a.hire_id)}/start`, {}) }),
  },
  {
    name: "send_email",
    title: "Send a template email",
    kind: "destructive",
    description: "Send a template email to the candidate on an application. It goes to a real person and can't be unsent. Needs SMTP on the PennyATS server. Recorded on the candidate's timeline.",
    input: { application_id: id("application"), template_id: id("template"), confirm },
    preview: async (client, a) => {
      const draft = await client.post(`/applications/${seg(a.application_id)}/email-drafts`, { template_id: a.template_id });
      return { would: "send this email now", to: draft.to, subject: draft.subject, body: draft.text };
    },
    run: async (client, a) => client.post(`/applications/${seg(a.application_id)}/emails`, { template_id: a.template_id }),
  },
  {
    name: "delete_candidate",
    title: "Permanently delete a candidate",
    kind: "destructive",
    description:
      "Permanently delete a candidate and everything about them (applications, scorecards, notes, emails, resume), for example for a deletion request. Cannot be undone. Needs an admin key with candidates:delete.",
    input: { candidate_id: id("candidate"), confirm },
    preview: async (client, a) => {
      const c = await client.get(`/candidates/${seg(a.candidate_id)}`);
      return {
        would: "permanently delete this candidate. This cannot be undone.",
        candidate: c.full_name,
        applications: c.applications.map((x: any) => `${x.job_title} (${x.status})`),
      };
    },
    run: async (client, a) => client.delete(`/candidates/${seg(a.candidate_id)}`),
  },
  {
    name: "merge_candidates",
    title: "Merge a duplicate candidate profile",
    kind: "destructive",
    description:
      "Merge a duplicate profile into the one that stays. Applications, notes, emails, interviews, scorecards, tags and resumes from both are kept, and the removed profile's old id keeps resolving to the survivor. Only do this when a person has confirmed the two are the same human; an integrity observation is never enough on its own. Needs a key with candidates:merge.",
    input: {
      candidate_id: id("surviving candidate"),
      merge_candidate_id: id("duplicate candidate to merge in and remove"),
      confirm,
    },
    preview: async (client, a) => {
      const r = await client.post(`/candidates/${seg(a.candidate_id)}/merge`, { merge_candidate_id: a.merge_candidate_id, dry_run: true });
      return {
        would: "merge the second profile into the first and remove it. This cannot be undone through the API.",
        applications_moved: r.moved_applications,
        same_job_applications_combined: r.combined_applications,
        blockers: r.blockers,
      };
    },
    run: async (client, a) => client.post(`/candidates/${seg(a.candidate_id)}/merge`, { merge_candidate_id: a.merge_candidate_id }),
  },
  {
    name: "list_agency_assigned_jobs",
    title: "List agency assigned jobs",
    kind: "read",
    description:
      "For external agency recruiter keys (`pata_...`) only. Returns the job IDs and titles currently assigned to that agency.",
    input: {},
    run: async (client) => {
      const res = await client.get("/agency/jobs");
      return {
        jobs: (res.data ?? []).map((j: { id: string; title: string }) => ({ id: j.id, title: j.title })),
      };
    },
  },
  {
    name: "submit_agency_candidate",
    title: "Submit a candidate as an agency",
    kind: "write",
    description:
      "For external agency recruiter keys (`pata_...`) only, with write tools enabled. Submits a candidate to an assigned open job and returns either an accepted receipt or a neutral non-accepted receipt.",
    input: {
      job_id: id("assigned open job"),
      full_name: z.string().min(1).max(200),
      email: z.string().email().max(254),
      phone: z.string().max(40).nullable().optional(),
      linkedin_url: z.string().max(500).nullable().optional(),
      location: z.string().max(120).nullable().optional(),
    },
    run: async (client, a) => {
      try {
        return await client.post("/agency/submissions", a);
      } catch (err) {
        if (err instanceof PennyApiError && err.status === 409) {
          return {
            accepted: false,
            outcome: "not_accepted",
            message: "This submission could not be accepted.",
          };
        }
        throw err;
      }
    },
  },
  {
    name: "list_workflow_rules",
    title: "List workflow rules",
    kind: "read",
    description:
      "Read only (`workflow:read`, and the person needs settings access). Lists automation rules they can see: name, whether it is enabled, job or workspace scope, trigger, and a short summary of each action. Omits webhook URLs, email addresses, template bodies, and run history. Does not run or change a rule.",
    input: {
      limit: z.number().int().min(1).max(100).default(25),
      cursor: z.string().optional().describe("next_cursor from a previous call"),
    },
    run: async (client, a) => client.get("/workflow-rules", { limit: a.limit ?? 25, cursor: a.cursor }),
  },
  {
    name: "list_agencies",
    title: "List recruiting agencies",
    kind: "read",
    description: "Admin only (`agencies:read`). Lists recruiting agency partners, admin-only fee terms, job grants, recruiters, and ownership window.",
    input: {},
    run: async (client) => client.get("/agencies"),
  },
  {
    name: "get_agency",
    title: "Get a recruiting agency",
    kind: "read",
    description: "Admin only (`agencies:read`). Returns details for one recruiting agency.",
    input: { agency_id: id("agency") },
    run: async (client, a) => client.get(`/agencies/${seg(a.agency_id)}`),
  },
  {
    name: "create_agency",
    title: "Create a recruiting agency",
    kind: "write",
    description: "Admin only (`agencies:write`). Creates a recruiting agency partner with optional admin-only fee terms.",
    input: {
      name: z.string().min(1).max(160),
      fee_basis: z.enum(["percentage", "flat"]).nullable().optional(),
      fee_rate: z.number().nullable().optional(),
      fee_currency: z.string().max(10).nullable().optional(),
      fee_effective_date: z.string().max(20).nullable().optional(),
      fee_terms: z.string().max(2000).nullable().optional(),
    },
    run: async (client, a) => client.post("/agencies", a),
  },
  {
    name: "update_agency",
    title: "Update a recruiting agency",
    kind: "write",
    description: "Admin only (`agencies:write`). Updates an agency's name, active state, or admin-only fee terms.",
    input: {
      agency_id: id("agency"),
      name: z.string().min(1).max(160).optional(),
      active: z.boolean().optional(),
      fee_basis: z.enum(["percentage", "flat"]).nullable().optional(),
      fee_rate: z.number().nullable().optional(),
      fee_currency: z.string().max(10).nullable().optional(),
      fee_effective_date: z.string().max(20).nullable().optional(),
      fee_terms: z.string().max(2000).nullable().optional(),
    },
    run: async (client, { agency_id, ...body }) => client.patch(`/agencies/${seg(agency_id)}`, body),
  },
  {
    name: "disable_agency",
    title: "Disable a recruiting agency",
    kind: "destructive",
    description: "Admin only (`agencies:write`). Disables an agency, immediately revoking portal and API access for all of its recruiters.",
    input: { agency_id: id("agency"), confirm },
    preview: async (client, a) => {
      const agency = await client.get(`/agencies/${seg(a.agency_id)}`);
      return {
        would: "disable this agency and immediately block all of its recruiters from the portal and API.",
        agency: agency.name,
        active_recruiters: (agency.recruiters ?? []).filter((r: any) => r.active).length,
        assigned_jobs: (agency.assigned_jobs ?? []).length,
      };
    },
    run: async (client, a) => client.patch(`/agencies/${seg(a.agency_id)}`, { active: false }),
  },
  {
    name: "assign_agency_job",
    title: "Assign a job to an agency",
    kind: "write",
    description: "Admin only (`agencies:write`). Grants a recruiting agency access to a specific job.",
    input: { agency_id: id("agency"), job_id: id("job") },
    run: async (client, a) => client.post(`/agencies/${seg(a.agency_id)}/jobs`, { job_id: a.job_id }),
  },
  {
    name: "revoke_agency_job",
    title: "Revoke a job from an agency",
    kind: "destructive",
    description: "Admin only (`agencies:write`). Immediately revokes a job grant from a recruiting agency.",
    input: { agency_id: id("agency"), job_id: id("job"), confirm },
    preview: async (client, a) => {
      const agency = await client.get(`/agencies/${seg(a.agency_id)}`);
      const job = (agency.assigned_jobs ?? []).find((j: any) => j.id === a.job_id);
      return {
        would: "revoke this job assignment from the agency immediately.",
        agency: agency.name,
        job_id: a.job_id,
        job_title: job?.title ?? null,
      };
    },
    run: async (client, a) => client.delete(`/agencies/${seg(a.agency_id)}/jobs/${seg(a.job_id)}`),
  },
  {
    name: "invite_agency_recruiter",
    title: "Invite an agency recruiter",
    kind: "write",
    description: "Admin only (`agencies:write`). Creates an expiring single-use invite link for an external agency recruiter.",
    input: {
      agency_id: id("agency"),
      email: z.string().email().max(254),
      name: z.string().max(120).nullable().optional(),
    },
    run: async (client, { agency_id, ...body }) => client.post(`/agencies/${seg(agency_id)}/recruiters`, body),
  },
  {
    name: "deactivate_agency_recruiter",
    title: "Deactivate an agency recruiter",
    kind: "destructive",
    description: "Admin only (`agencies:write`). Deactivates an agency recruiter and terminates their active portal sessions.",
    input: { agency_id: id("agency"), recruiter_id: id("recruiter"), confirm },
    preview: async (client, a) => {
      const agency = await client.get(`/agencies/${seg(a.agency_id)}`);
      const rec = (agency.recruiters ?? []).find((r: any) => r.id === a.recruiter_id);
      return {
        would: "deactivate this agency recruiter and immediately revoke their portal sessions and API access.",
        agency: agency.name,
        recruiter_id: a.recruiter_id,
        active: rec?.active ?? null,
      };
    },
    run: async (client, a) => client.patch(`/agencies/${seg(a.agency_id)}/recruiters/${seg(a.recruiter_id)}`, { active: false }),
  },
  {
    name: "update_agency_settings",
    title: "Update agency portal settings",
    kind: "write",
    description: "Admin only (`agencies:write`). Updates the workspace-wide candidate ownership window in days (default 90).",
    input: { ownership_days: z.number().int().min(1).max(3650) },
    run: async (client, a) => client.patch("/agencies/settings", { ownership_days: a.ownership_days }),
  },
];

/** The tools available in a mode. */
export function toolsFor(mode: { readOnly: boolean }): ToolDef[] {
  return mode.readOnly ? TOOLS.filter((t) => t.kind === "read") : TOOLS;
}

/**
 * Plain JSON tool definitions (name, description, JSON Schema input) for agents that don't
 * speak MCP, e.g. OpenAI function calling. Run them by calling the same API endpoints.
 */
export function toolDefinitions(mode: { readOnly: boolean } = { readOnly: false }) {
  return toolsFor(mode).map((t) => ({
    name: t.name,
    description: t.description,
    kind: t.kind,
    input_schema: z.toJSONSchema(z.object(t.input), { io: "input" }),
  }));
}
