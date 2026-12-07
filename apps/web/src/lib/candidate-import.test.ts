import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildImportBatchTag,
  CSV_MAX_BYTES,
  CSV_MAX_ROWS,
  detectImportPreset,
  guessImportMapping,
  parseImportCsv,
  parseStructuredRatings,
  planCandidateImport,
  resolveImportBatchTag,
  validateImportFileMeta,
} from "./candidate-import";

const jobs = [
  { id: "job-1", title: "Software Engineer" },
  { id: "job-2", title: "Product Designer" },
];
const stages = [
  { id: "stage-applied", jobId: "job-1", name: "Applied", position: 0 },
  { id: "stage-screen", jobId: "job-1", name: "Phone Screen", position: 1 },
  { id: "stage-onsite", jobId: "job-1", name: "Onsite", position: 2 },
  { id: "stage-design-applied", jobId: "job-2", name: "Applied", position: 0 },
  { id: "stage-design-portfolio", jobId: "job-2", name: "Portfolio Review", position: 1 },
];

test("Greenhouse Essential Candidate Report fixture auto-detects, falls back across Email/Phone columns, and maps rejection history", () => {
  const csvText = [
    "\uFEFFFirst name,Last name,Email (home),Email (work),Phone (home),Phone (mobile),Social Media,Address (home),Applied for,Source,Stage,Status,Application date,Last Stage change,Rejection date,Rejection reason,Rejection note,Tags",
    '"Ada","Lovelace",ada@example.com,,,+1 555-0101,https://www.linkedin.com/in/ada-example,"London, UK",Software Engineer,"Referral, event\nfollow-up",Phone Screen,Active,2026-02-01,2026-02-05,,,,"distributed, backend"',
    '"Grace","Hopper",,grace@example.com,+1 555-0102,,https://portfolio.example.com,"Arlington, VA",Software Engineer,Conference,Onsite,Rejected,01/10/2026,01/18/2026,01/22/2026,Technical skills gap,Strong fundamentals; revisit for compiler role,compilers',
  ].join("\r\n");

  const csv = parseImportCsv(csvText);
  const detected = detectImportPreset(csv.headers);
  assert.deepEqual(detected, { preset: "greenhouse", autoDetected: true });

  const mapping = guessImportMapping(csv.headers, detected.preset);
  assert.equal(mapping.job, "Applied for");
  assert.equal(mapping.rejectionReason, "Rejection reason");
  assert.equal(mapping.rejectionNote, "Rejection note");
  assert.equal(mapping.stageChangedAt, "Last Stage change");

  const plan = planCandidateImport({
    csv,
    mapping,
    preset: detected.preset,
    fallbackJobId: "",
    jobs,
    stages,
  });
  assert.equal(plan.errors.length, 0);
  assert.equal(plan.rows.length, 2);

  // Row 1 fell back from Email (work) to Email (home) and preserved international +1 phone.
  assert.equal(plan.rows[0].fullName, "Ada Lovelace");
  assert.equal(plan.rows[0].email, "ada@example.com");
  assert.equal(plan.rows[0].phone, "+1 555-0101");
  assert.equal(plan.rows[0].linkedinUrl, "https://www.linkedin.com/in/ada-example");
  assert.equal(plan.rows[0].stageId, "stage-screen");
  assert.equal(plan.rows[0].source, "Referral, event\nfollow-up");
  assert.deepEqual(plan.rows[0].tags, ["distributed", "backend"]);

  // Row 2 mapped Email (work), Phone (home), combined Rejection reason + Rejection note, and ignored non-LinkedIn Social Media URL.
  assert.equal(plan.rows[1].email, "grace@example.com");
  assert.equal(plan.rows[1].phone, "+1 555-0102");
  assert.equal(plan.rows[1].linkedinUrl, null);
  assert.equal(plan.rows[1].status, "rejected");
  assert.equal(
    plan.rows[1].rejectionReason,
    "Technical skills gap — Strong fundamentals; revisit for compiler role",
  );
  assert.equal(plan.rows[1].endedAt?.toISOString(), "2026-01-22T00:00:00.000Z");
});

test("Ashby Custom List (Job Consideration + Candidate) fixture auto-detects outcomes, archive types, and converts aggregate feedback to notes with a warning", () => {
  const csvText = [
    'Name,"Email Address (Primary, Personal)","Phone Number (Primary, Personal)",LinkedIn Profile URL,Location,Tags,Job,Current Interview Stage Name,Outcome with Archive Reason,Source,Started At,Archive Reason,Archive Reason Type,Archive Reason Note,Archived At,Hired At,Average Overall Recommendation',
    '"Maya Lin","maya.lin@example.com","+1 555-0201","https://www.linkedin.com/in/maya-example","San Francisco, CA","design, systems","Product Designer","Portfolio Review","Rejected by Org","Inbound","2026-03-01T15:00:00Z","Not enough relevant experience","Rejected by org","Strong visual craft, early on B2B workflows","2026-03-14T18:30:00Z","","2.75"',
    '"Devon Brooks","devon.brooks@example.com","+1 555-0202","","New York, NY","frontend","Software Engineer","Archived","Rejected by Candidate","Sourced","2026-04-02T12:00:00Z","Accepted another offer","Rejected by candidate","Took staff role elsewhere","2026-04-19T09:00:00Z","",""',
    '"Elena Vance","elena.vance@example.com","+1 555-0203","https://linkedin.com/in/elena-example","Remote","","Software Engineer","Onsite","Hired","Referral","2026-01-05T10:00:00Z","","","","","2026-02-01T17:00:00Z","3.8"',
  ].join("\n");

  const csv = parseImportCsv(csvText);
  const detected = detectImportPreset(csv.headers);
  assert.deepEqual(detected, { preset: "ashby", autoDetected: true });

  const mapping = guessImportMapping(csv.headers, "ashby");
  const plan = planCandidateImport({
    csv,
    mapping,
    preset: "ashby",
    fallbackJobId: "",
    jobs,
    stages,
  });

  assert.equal(plan.errors.length, 0);
  assert.equal(plan.rows.length, 3);

  assert.equal(plan.rows[0].status, "rejected");
  assert.equal(
    plan.rows[0].rejectionReason,
    "Not enough relevant experience — Strong visual craft, early on B2B workflows",
  );
  assert.ok(
    plan.rows[0].notes?.some((n) =>
      n.includes("Imported interview feedback (Product Designer): Average overall recommendation 2.75"),
    ),
  );

  // Rejected by Candidate maps to withdrawn; vendor stage "Archived" falls back to starting stage with a warning.
  assert.equal(plan.rows[1].status, "withdrawn");
  assert.equal(plan.rows[1].stageId, "stage-applied");
  assert.ok(plan.rows[1].notes?.some((n) => n.includes("Took staff role elsewhere")));

  assert.equal(plan.rows[2].status, "hired");
  assert.equal(plan.rows[2].endedAt?.toISOString(), "2026-02-01T17:00:00.000Z");

  assert.ok(plan.warnings.some((w) => w.code === "feedback_saved_as_note" && w.count === 2));
  assert.ok(plan.warnings.some((w) => w.code === "unknown_stage_defaulted" && w.count === 1));
  assert.ok(plan.warnings.some((w) => w.code === "no_consent_recorded"));
});

test("Lever Opportunities Data Export fixture auto-detects, merges multi-row stage transitions, and derives hired/rejected/withdrawn statuses", () => {
  const csvText = [
    "Opportunity ID,Contact ID,Contact Name,Emails,Phones,Location,Links,Origin,Sources,Application Sources,Tags,Created At (UTC),Applied At (UTC),Posting Title,Is Opportunity Archived,Archive Reason,Archived At (UTC),Current Stage Name,Stage Entered At (UTC),Hired At (UTC),Stage Name,Entered Stage Event At (UTC)",
    'opp-1,cnt-1,Sam Rivera,"sam.rivera@example.com, sam.personal@example.com","+1 555-0301","Austin, TX","https://github.com/sam https://www.linkedin.com/in/sam-example",applied,Career Site,,golang,2026-03-01 09:00:00,2026-03-01 09:05:00,Software Engineer,false,,,Onsite,2026-03-12 16:00:00,,Applied,2026-03-01 09:05:00',
    'opp-1,cnt-1,Sam Rivera,"sam.rivera@example.com","+1 555-0301","Austin, TX","https://www.linkedin.com/in/sam-example",applied,Career Site,,golang,2026-03-01 09:00:00,2026-03-01 09:05:00,Software Engineer,false,,,Onsite,2026-03-12 16:00:00,,Phone Screen,2026-03-05 14:30:00',
    'opp-1,cnt-1,Sam Rivera,"sam.rivera@example.com","+1 555-0301","Austin, TX","https://www.linkedin.com/in/sam-example",applied,Career Site,,golang,2026-03-01 09:00:00,2026-03-01 09:05:00,Software Engineer,false,,,Onsite,2026-03-12 16:00:00,,Onsite,2026-03-12 16:00:00',
    'opp-2,cnt-2,Jordan Patel,jordan.patel@example.com,+1 555-0302,"Seattle, WA",,sourced,,,distributed,2026-02-10 11:20:00,,Software Engineer,true,Underqualified,2026-02-19 17:45:00,Phone Screen,2026-02-14 10:00:00,,Phone Screen,2026-02-14 10:00:00',
    'opp-3,cnt-3,Taylor Kim,taylor.kim@example.com,+1 555-0303,"Boston, MA",,referred,Employee Referral,,,2026-01-10 08:00:00,2026-01-10 08:00:00,Product Designer,true,Hired,2026-02-15 18:00:00,Portfolio Review,2026-01-25 15:00:00,2026-02-15 18:00:00,Portfolio Review,2026-01-25 15:00:00',
  ].join("\n");

  const csv = parseImportCsv(csvText);
  const detected = detectImportPreset(csv.headers);
  assert.deepEqual(detected, { preset: "lever", autoDetected: true });

  const mapping = guessImportMapping(csv.headers, "lever");
  const plan = planCandidateImport({
    csv,
    mapping,
    preset: "lever",
    fallbackJobId: "",
    jobs,
    stages,
  });

  assert.equal(plan.errors.length, 0);
  assert.equal(plan.rows.length, 3);
  assert.equal(plan.counts.mergedStageEvents, 2);
  assert.equal(plan.duplicateRows.length, 0);

  // Sam's 3 stage-event rows merged into 1 application with 3 ordered stage transitions and LinkedIn extracted from Links.
  assert.equal(plan.rows[0].email, "sam.rivera@example.com");
  assert.equal(plan.rows[0].linkedinUrl, "https://www.linkedin.com/in/sam-example");
  assert.equal(plan.rows[0].status, "active");
  assert.deepEqual(
    plan.rows[0].stageTransitions?.map((t) => t.stageName),
    ["Applied", "Phone Screen", "Onsite"],
  );

  // Jordan fell back from blank Applied At (UTC) to Created At (UTC) and from blank Sources to Origin ("sourced").
  assert.equal(plan.rows[1].appliedAt?.toISOString(), "2026-02-10T11:20:00.000Z");
  assert.equal(plan.rows[1].source, "sourced");
  assert.equal(plan.rows[1].status, "rejected");
  assert.equal(plan.rows[1].rejectionReason, "Underqualified");

  // Taylor has Hired At (UTC) set so Is Opportunity Archived=true resolves to hired.
  assert.equal(plan.rows[2].status, "hired");
  assert.equal(plan.rows[2].endedAt?.toISOString(), "2026-02-15T18:00:00.000Z");
});

test("ambiguous or generic CSV headers fall back to generic preset rather than guessing a vendor", () => {
  assert.deepEqual(detectImportPreset(["Name", "Email", "Job Title", "Stage"]), {
    preset: "generic",
    autoDetected: false,
  });
  // Mixed Ashby + Lever signature headers are ambiguous -> generic
  assert.deepEqual(
    detectImportPreset(["Opportunity ID", "Posting Title", "Current Interview Stage Name", "Email Address (Primary, Personal)"]),
    { preset: "generic", autoDetected: false },
  );
});

test("dry-run preview distinguishes new candidates, existing candidates, in-file duplicates, and workspace duplicates", () => {
  const csv = parseImportCsv(
    [
      "Name,Email,Status,Applied On",
      "Ada, ADA@example.com,active,11/25/2026",
      "Ada,ada@example.com,active,11/25/2026",
      "Known Person,known@example.com,active,2026-11-25",
      "Already Imported,already@example.com,active,2026-11-25",
      "Bob,bad-address,rejected,2026-11-25",
    ].join("\n"),
  );
  const plan = planCandidateImport({
    csv,
    mapping: guessImportMapping(csv.headers),
    fallbackJobId: "job-1",
    jobs,
    stages,
    existingEmails: new Set(["known@example.com", "already@example.com"]),
    existingApplications: new Set(["already@example.com\0job-1"]),
  });

  assert.equal(plan.counts.readyApplications, 2); // Ada + Known Person
  assert.equal(plan.counts.newCandidates, 1); // Ada
  assert.equal(plan.counts.existingCandidates, 1); // Known Person
  assert.equal(plan.counts.repeatedInFile, 1); // Row 3
  assert.equal(plan.counts.alreadyInWorkspace, 1); // Row 5
  assert.equal(plan.counts.duplicates, 2);
  assert.equal(plan.counts.skipped, 1); // Row 6 (Bob)
  assert.deepEqual(plan.duplicateRows, [3]);
  assert.deepEqual(plan.existingDuplicateRows, [5]);
  assert.deepEqual(plan.errors.map((error) => error.number), [6]);
});

test("scorecard ratings JSON rejects prototype-polluting keys and keeps a plain object", () => {
  assert.equal(parseStructuredRatings('{"__proto__":1}'), null);
  assert.equal(parseStructuredRatings('{"constructor":2}'), null);
  assert.equal(parseStructuredRatings('{"prototype":3}'), null);
  assert.equal(parseStructuredRatings("__proto__=4"), null);
  const ratings = parseStructuredRatings('{"Communication":3,"Systems":4}');
  assert.deepEqual(ratings, { Communication: 3, Systems: 4 });
  assert.equal(Object.getPrototypeOf(ratings), Object.prototype);
});

test("structured scorecards parse when author email and 1-4 ratings are verified, and fall back to notes otherwise", () => {
  const csv = parseImportCsv(
    [
      "Name,Email,Scorecard Author Email,Scorecard Stage,Scorecard Recommendation,Scorecard Ratings,Feedback",
      'Ada,ada@example.com,interviewer@example.com,Onsite,4,"Role skills=4; Communication=3",Clear systems design',
      'Grace,grace@example.com,,Phone Screen,,"unstructured rating","Strong compiler background, move forward"',
    ].join("\n"),
  );
  const plan = planCandidateImport({
    csv,
    mapping: guessImportMapping(csv.headers),
    fallbackJobId: "job-1",
    jobs,
    stages,
  });

  assert.equal(plan.rows[0].scorecards?.length, 1);
  assert.deepEqual(plan.rows[0].scorecards?.[0], {
    authorEmail: "interviewer@example.com",
    stageName: "Onsite",
    recommendation: "strong_yes",
    ratings: { "Role skills": 4, Communication: 3 },
    summary: "Clear systems design",
    submittedAt: null,
  });
  assert.equal(plan.rows[1].scorecards?.length, 0);
  assert.ok(plan.rows[1].notes?.[0]?.includes("Strong compiler background, move forward"));
  assert.ok(plan.warnings.some((w) => w.code === "feedback_saved_as_note" && w.count === 1));
});

test("batch tags normalize per preset and date", () => {
  const dec2026 = new Date("2026-12-07T18:00:00.000Z");
  assert.equal(buildImportBatchTag("greenhouse", dec2026), "imported-greenhouse-2026-12");
  assert.equal(buildImportBatchTag("ashby", dec2026), "imported-ashby-2026-12");
  assert.equal(buildImportBatchTag("lever", dec2026), "imported-lever-2026-12");
  assert.equal(buildImportBatchTag("generic", dec2026), "imported-csv-2026-12");
  assert.equal(resolveImportBatchTag("#Q4 Ashby Wave!", "ashby", dec2026), "q4-ashby-wave");
  assert.equal(resolveImportBatchTag("   ", "lever", dec2026), "imported-lever-2026-12");
});

test("oversized, malformed, binary, unsupported-format, demo-mode, and formula-injection inputs are rejected or neutralized", () => {
  assert.match(validateImportFileMeta("report.xlsx", 1024) ?? "", /Excel files/);
  assert.match(validateImportFileMeta("backup.json", 1024) ?? "", /JSON files/);
  assert.match(validateImportFileMeta("resume.pdf", 1024) ?? "", /Unsupported file format/);
  assert.match(validateImportFileMeta("empty.csv", 0) ?? "", /non-empty CSV/);
  assert.match(validateImportFileMeta("huge.csv", CSV_MAX_BYTES + 1) ?? "", /2 MB or smaller/);
  assert.match(validateImportFileMeta("demo-big.csv", 600 * 1024, { DEMO_MODE: "true" }) ?? "", /512 KB or smaller/);

  assert.throws(() => parseImportCsv("PK\u0003\u0004binary-xlsx-bytes"), /binary or Excel/);
  assert.throws(() => parseImportCsv("Name,Email\nAda\u0000,ada@example.com"), /binary or Excel/);
  assert.throws(() => parseImportCsv('Name,Email\n"Ada,ada@example.com'), /unclosed quoted/);

  const tooManyRows = ["Name,Email", ...Array.from({ length: CSV_MAX_ROWS + 1 }, (_, i) => `Person ${i},p${i}@example.com`)].join("\n");
  assert.throws(() => parseImportCsv(tooManyRows), /more than 500 data rows/);

  // Demo mode blocks non-fictional email domains while allowing @example.com.
  const demoCsv = parseImportCsv("Name,Email\nReal Person,real@company.io\nSynthetic Person,synthetic@example.com\n");
  const demoPlan = planCandidateImport({
    csv: demoCsv,
    mapping: guessImportMapping(demoCsv.headers),
    fallbackJobId: "job-1",
    jobs,
    stages,
    demoMode: true,
  });
  assert.equal(demoPlan.rows.length, 1);
  assert.equal(demoPlan.rows[0].email, "synthetic@example.com");
  assert.match(demoPlan.errors[0].message, /public demo.*fictional/);

  // Formula-prefixed cells are neutralized with single quotes and flagged in preview warnings.
  const formulaCsv = parseImportCsv(
    'Name,Email,Source,Notes\n"=CMD|\' /C calc\'!A0",safe@example.com,@SUM(1+1),"+HYPERLINK(""http://evil.example"")"\n',
  );
  const formulaPlan = planCandidateImport({
    csv: formulaCsv,
    mapping: guessImportMapping(formulaCsv.headers),
    fallbackJobId: "job-1",
    jobs,
    stages,
  });
  assert.equal(formulaPlan.rows[0].fullName.startsWith("'="), true);
  assert.equal(formulaPlan.rows[0].source, "'@SUM(1+1)");
  assert.equal(formulaPlan.rows[0].notes?.[0]?.startsWith("'+HYPERLINK"), true);
  assert.ok(formulaPlan.warnings.some((w) => w.code === "formula_neutralized" && w.count === 1));
});

test("ISO timestamps preserve the original application instant and unknown jobs are reported", () => {
  const unknownJobCsv = parseImportCsv("Name,Email,Job\nAda,ada@example.com,Unknown\n");
  const unknownPlan = planCandidateImport({
    csv: unknownJobCsv,
    mapping: guessImportMapping(unknownJobCsv.headers),
    fallbackJobId: "",
    jobs,
    stages,
  });
  assert.match(unknownPlan.errors[0].message, /not found uniquely/);

  const csv = parseImportCsv("Candidate,Email,Applied At\nAda,ada@example.com,2024-04-02T09:30:00-07:00\n");
  const plan = planCandidateImport({ csv, mapping: guessImportMapping(csv.headers), fallbackJobId: "job-1", jobs, stages });
  assert.equal(plan.rows[0].appliedAt?.toISOString(), "2024-04-02T16:30:00.000Z");
});
