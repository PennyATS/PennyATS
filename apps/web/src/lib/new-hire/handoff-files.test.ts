import assert from "node:assert/strict";
import { test } from "node:test";
import { jobPermissionsFrom, type Actor } from "../permissions";
import {
  exportHiresToCsv,
  exportHiresToJson,
  normalizeColumnKey,
  parseHireCsvText,
  prepareHireFieldImport,
  type ExportableHireRow,
} from "./handoff-files";

const JOB_ENG = "11111111-1111-4111-8111-111111111111";
const JOB_EXEC_CONFIDENTIAL = "22222222-2222-4222-8222-222222222222";
const HIRE_ONE = "aaaa1111-1111-4111-8111-111111111111";
const HIRE_CONF = "bbbb2222-2222-4222-8222-222222222222";
const APP_ONE = "cccc1111-1111-4111-8111-111111111111";
const APP_CONF = "dddd2222-2222-4222-8222-222222222222";
const MANAGER_ID = "eeee1111-1111-4111-8111-111111111111";

const ROWS: ExportableHireRow[] = [
  {
    id: HIRE_ONE,
    applicationId: APP_ONE,
    candidateId: "ffff1111-1111-4111-8111-111111111111",
    fullName: "=Maya Patel",
    contactEmail: "maya@example.com",
    workEmail: "maya@company.test",
    externalRef: "+44-gusto-001",
    jobId: JOB_ENG,
    jobTitle: "Product Engineer",
    jobConfidential: false,
    status: "preboarding",
    hireType: "contract",
    department: "Engineering",
    location: "Remote",
    workArrangement: "remote",
    startDate: "2027-02-01",
    managerUserId: MANAGER_ID,
    managerName: "Jordan Kim",
    managerEmail: "jordan@company.test",
    planStatus: "active",
    tasksCompleted: 3,
    tasksTotal: 8,
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
  },
  {
    id: HIRE_CONF,
    applicationId: APP_CONF,
    candidateId: "ffff2222-2222-4222-8222-222222222222",
    fullName: "Alex Confidential",
    contactEmail: "alex@example.com",
    jobId: JOB_EXEC_CONFIDENTIAL,
    jobTitle: "VP Finance",
    jobConfidential: true,
    status: "pending",
    hireType: "full_time",
    department: "Finance",
    location: "New York, NY",
    workArrangement: "hybrid",
    startDate: "2027-03-01",
    managerUserId: null,
    managerName: null,
    planStatus: null,
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
  },
];

test("hire exports: enforces role matrix (denies Interviewer, Viewer, Executive), confidential jobs, compensation exclusion, and formula escaping", () => {
  const admin: Actor = { role: "admin" };
  const recruiter: Actor = { role: "recruiter" };
  const coordinator: Actor = { role: "coordinator" };
  const executive: Actor = { role: "executive" };
  const interviewerOnEng: Actor = {
    role: "interviewer",
    jobPermissions: jobPermissionsFrom([{ jobId: JOB_ENG, teamRole: "interviewer" }]),
  };
  const viewerOnEng: Actor = {
    role: "interviewer",
    jobPermissions: jobPermissionsFrom([{ jobId: JOB_ENG, teamRole: "viewer" }]),
  };
  const hiringManagerOnEng: Actor = {
    role: "hiring_manager",
    jobPermissions: jobPermissionsFrom([{ jobId: JOB_ENG, teamRole: "hiring_manager" }]),
  };

  // Admin sees both hires (including confidential), with `contract` normalized to `contractor`.
  const adminJson = exportHiresToJson(admin, ROWS);
  assert.equal(adminJson.hires.length, 2);
  assert.equal(adminJson.hires[0].hire_type, "contractor");
  assert.equal(adminJson.hires[0].plan_status, "active");

  // Exports never contain compensation columns, even for Admin (`docs/onboarding/architecture.md`).
  const adminCsv = exportHiresToCsv(admin, ROWS);
  for (const payTerm of ["comp_", "salary", "base_pay", "bonus", "equity"]) {
    assert.equal(JSON.stringify(adminJson).includes(payTerm), false);
    assert.equal(adminCsv.includes(payTerm), false);
  }

  // Recruiter and Coordinator see non-confidential hires, never confidential jobs off-team.
  assert.equal(exportHiresToJson(recruiter, ROWS, { visibleJobIds: [JOB_ENG] }).hires.length, 1);
  assert.equal(exportHiresToJson(coordinator, ROWS, { visibleJobIds: [JOB_ENG] }).hires.length, 1);

  // Hiring Manager sees hires on their own job only.
  assert.equal(exportHiresToJson(hiringManagerOnEng, ROWS, { visibleJobIds: [JOB_ENG] }).hires.length, 1);

  // Interviewer, Viewer team role, and Executive have no individual hire export access.
  assert.equal(exportHiresToJson(interviewerOnEng, ROWS, { visibleJobIds: [JOB_ENG] }).hires.length, 0);
  assert.equal(exportHiresToJson(viewerOnEng, ROWS, { visibleJobIds: [JOB_ENG] }).hires.length, 0);
  assert.equal(exportHiresToJson(executive, ROWS).hires.length, 0);

  // CSV neutralizes leading '=' and '+' to prevent spreadsheet formula execution.
  const csv = exportHiresToCsv(recruiter, ROWS, { visibleJobIds: [JOB_ENG] });
  assert.match(csv, /'=Maya Patel/);
  assert.match(csv, /'\+44-gusto-001/);
});

test("hire field import: round-trips formula-escaped CSV, supports job-scoped recruiter team role, and blocks spaced/camelCase HRIS columns", () => {
  const recruiter: Actor = { role: "recruiter" };
  const coordinator: Actor = { role: "coordinator" };
  const interviewerWithRecruiterTeamRole: Actor = {
    role: "interviewer",
    jobPermissions: jobPermissionsFrom([{ jobId: JOB_ENG, teamRole: "recruiter" }]),
  };
  const targets = [
    { hireId: HIRE_ONE, applicationId: APP_ONE, jobId: JOB_ENG, jobConfidential: false },
    { hireId: HIRE_CONF, applicationId: APP_CONF, jobId: JOB_EXEC_CONFIDENTIAL, jobConfidential: true },
  ];
  const usersByEmail = new Map([["new.manager@company.test", MANAGER_ID]]);

  assert.equal(normalizeColumnKey("Social Security Number"), "social_security_number");
  assert.equal(normalizeColumnKey("SSN #"), "ssn");
  assert.equal(normalizeColumnKey("routingNumber"), "routing_number");

  // Export CSV -> parse back: formula-escaped `'+44-gusto-001` unescapes cleanly to `+44-gusto-001`.
  const exportedCsv = exportHiresToCsv(recruiter, ROWS, { visibleJobIds: [JOB_ENG] });
  const parsed = parseHireCsvText(exportedCsv);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.rows.length, 1);
    assert.equal(parsed.rows[0].external_ref, "+44-gusto-001");
    assert.equal(parsed.rows[0].full_name, "=Maya Patel");
  }

  // Round-trip re-importing the exported CSV preserves `+44-gusto-001` without adding `'`.
  const roundTrip = prepareHireFieldImport({
    actor: interviewerWithRecruiterTeamRole,
    input: exportedCsv,
    format: "csv",
    existingHires: targets,
    usersByEmail: new Map([["jordan@company.test", MANAGER_ID]]),
    visibleJobIds: [JOB_ENG],
  });
  assert.equal(roundTrip.ok, true);
  if (roundTrip.ok) {
    assert.equal(roundTrip.updates.length, 1);
    assert.equal(roundTrip.updates[0].externalRef, "+44-gusto-001");
  }

  const editedCsv = [
    "hire_id,start_date,manager_email,work_email,external_ref,hire_type,work_arrangement",
    `${HIRE_ONE},2027-02-15,new.manager@company.test,maya.patel@company.test,bamboohr-429,internship,hybrid`,
    `${HIRE_CONF},2027-03-10,,,,,remote`,
  ].join("\n");

  const imported = prepareHireFieldImport({
    actor: recruiter,
    input: editedCsv,
    format: "csv",
    existingHires: targets,
    usersByEmail,
    visibleJobIds: [JOB_ENG],
  });
  assert.equal(imported.ok, true);
  if (imported.ok) {
    assert.equal(imported.skippedNotFound, 1);
    assert.deepEqual(imported.updates, [
      {
        hireId: HIRE_ONE,
        startDate: "2027-02-15",
        managerUserId: MANAGER_ID,
        workEmail: "maya.patel@company.test",
        externalRef: "bamboohr-429",
        hireType: "intern",
        workArrangement: "hybrid",
      },
    ]);
  }

  // Coordinator cannot manage hires.
  const coordAttempt = prepareHireFieldImport({
    actor: coordinator,
    input: editedCsv,
    format: "csv",
    existingHires: targets,
    usersByEmail,
    visibleJobIds: [JOB_ENG],
  });
  assert.deepEqual(coordAttempt, { ok: true, updates: [], skippedNotFound: 2 });

  // Spaced, punctuated, and camelCase HRIS / tax / banking / ID / pay columns are all rejected.
  for (const badHeader of [
    "ssn",
    "SSN #",
    "Social Security Number",
    "Routing #",
    "Bank Account Number",
    "Direct Deposit Account",
    "Tax ID",
    "I-9 Status",
    "Driver's License",
    "Passport Number",
    "Base Salary",
    "Pay Rate",
    "EEO Gender",
  ]) {
    const res = prepareHireFieldImport({
      actor: recruiter,
      input: `hire_id,${badHeader}\n${HIRE_ONE},secret`,
      format: "csv",
      existingHires: targets,
    });
    assert.equal(res.ok, false, `Expected CSV header "${badHeader}" to be rejected`);
  }

  for (const badKey of ["routingNumber", "bankAccount", "socialSecurityNumber", "basePay", "compAmount"]) {
    const res = prepareHireFieldImport({
      actor: { role: "admin" },
      input: [{ hire_id: HIRE_ONE, [badKey]: "123" }],
      format: "json",
      existingHires: targets,
    });
    assert.equal(res.ok, false, `Expected JSON key "${badKey}" to be rejected`);
  }

  // Malformed CSV (unclosed quote, duplicate header) and mismatched hire_id + application_id fail safely.
  assert.equal(parseHireCsvText(`hire_id,department\n${HIRE_ONE},"unclosed`).ok, false);
  assert.equal(parseHireCsvText(`hire_id,Hire ID\n${HIRE_ONE},${HIRE_ONE}`).ok, false);

  const mismatch = prepareHireFieldImport({
    actor: { role: "admin" },
    input: `hire_id,application_id,department\n${HIRE_ONE},${APP_CONF},Ops`,
    format: "csv",
    existingHires: targets,
  });
  assert.equal(mismatch.ok, false);
});
