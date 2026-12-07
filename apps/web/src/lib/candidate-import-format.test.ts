import assert from "node:assert/strict";
import { test } from "node:test";
import { parseExport } from "@pennyats/schema";
import { csvRowsToWorkspaceDocument } from "./candidate-import-format";
import type { ImportRow } from "./candidate-import";

test("mapped CSV rows produce a valid open-format document with preserved application state", () => {
  const row: ImportRow = {
    number: 2,
    fullName: "Ada Lovelace",
    email: "ada@example.com",
    phone: null,
    linkedinUrl: null,
    location: null,
    source: "Greenhouse",
    jobId: "00000000-0000-4000-8000-000000000001",
    jobTitle: "Engineer",
    stageId: "00000000-0000-4000-8000-000000000002",
    stageName: "Screen",
    status: "hired",
    appliedAt: new Date("2024-04-02T16:30:00.000Z"),
  };
  const ids = ["00000000-0000-4000-8000-000000000003", "00000000-0000-4000-8000-000000000004"];
  const doc = parseExport(csvRowsToWorkspaceDocument([row], new Date("2026-11-27T00:00:00.000Z"), () => ids.shift()!));
  assert.equal(doc.candidates[0].email, row.email);
  assert.equal(doc.candidates[0].created_at, "2024-04-02T16:30:00.000Z");
  assert.equal(doc.candidates[0].consented_at, null);
  assert.equal(doc.applications[0].candidate_id, doc.candidates[0].id);
  assert.equal(doc.applications[0].stage_id, row.stageId);
  assert.equal(doc.applications[0].status, "hired");
  assert.equal(doc.applications[0].applied_at, "2024-04-02T16:30:00.000Z");
  assert.deepEqual(doc.applications[0].events, []);
});

test("full-history import adds batch tags, timeline events, rejection reasons, deterministic notes, and structured scorecards", () => {
  const stageApplied = "00000000-0000-4000-8000-000000000010";
  const stageScreen = "00000000-0000-4000-8000-000000000011";
  const stageOnsite = "00000000-0000-4000-8000-000000000012";
  const jobA = "00000000-0000-4000-8000-000000000001";
  const jobB = "00000000-0000-4000-8000-000000000002";

  const rows: ImportRow[] = [
    {
      number: 2,
      fullName: "Ada Lovelace",
      email: "ada@example.com",
      phone: "+1 555-0100",
      linkedinUrl: "https://linkedin.com/in/ada-example",
      location: "London",
      source: "Ashby",
      tags: ["systems"],
      jobId: jobA,
      jobTitle: "Staff Engineer",
      firstStageId: stageApplied,
      stageId: stageOnsite,
      stageName: "Onsite",
      status: "rejected",
      appliedAt: new Date("2025-01-10T10:00:00.000Z"),
      stageChangedAt: new Date("2025-01-20T15:00:00.000Z"),
      endedAt: new Date("2025-01-25T18:00:00.000Z"),
      rejectionReason: "Technical skills gap — Strong distributed systems, less frontend",
      stageTransitions: [
        { stageId: stageApplied, stageName: "Applied", at: new Date("2025-01-10T10:00:00.000Z") },
        { stageId: stageScreen, stageName: "Phone Screen", at: new Date("2025-01-14T12:00:00.000Z") },
        { stageId: stageOnsite, stageName: "Onsite", at: new Date("2025-01-20T15:00:00.000Z") },
      ],
      notes: ["Referred by former colleague", "Referred by former colleague"],
      scorecards: [
        {
          authorEmail: "dana.interviewer@example.com",
          stageName: "Onsite",
          recommendation: "yes",
          ratings: { "Role skills": 3, Communication: 4 },
          summary: "Thoughtful architecture trade-offs",
          submittedAt: new Date("2025-01-21T16:00:00.000Z"),
        },
      ],
    },
    {
      number: 3,
      fullName: "Ada Lovelace",
      email: "ada@example.com",
      phone: null,
      linkedinUrl: null,
      location: null,
      source: "Ashby",
      tags: ["compilers"],
      jobId: jobB,
      jobTitle: "Platform Lead",
      firstStageId: stageApplied,
      stageId: stageApplied,
      stageName: "Applied",
      status: "active",
      appliedAt: new Date("2024-11-01T09:00:00.000Z"),
      notes: ["Referred by former colleague"],
    },
  ];

  const knownUserEmails = new Set(["admin@example.com", "dana.interviewer@example.com"]);
  const firstRun = parseExport(
    csvRowsToWorkspaceDocument(rows, new Date("2026-12-07T00:00:00.000Z"), undefined, {
      batchTag: "imported-ashby-2026-12",
      actorEmail: "admin@example.com",
      actorName: "Admin",
      knownUserEmails,
    }),
  );

  // Two rows for Ada deduplicate into 1 candidate with merged tags, batch tag, null consent, and earliest historical created_at.
  assert.equal(firstRun.candidates.length, 1);
  assert.deepEqual(firstRun.candidates[0].tags, ["systems", "imported-ashby-2026-12", "compilers"]);
  assert.equal(firstRun.candidates[0].consented_at, null);
  assert.equal(firstRun.candidates[0].created_at, "2024-11-01T09:00:00.000Z");

  // Referenced people include both the importing admin and the already-known scorecard interviewer.
  assert.deepEqual(
    firstRun.people.map((p) => p.email),
    ["admin@example.com", "dana.interviewer@example.com"],
  );

  // Application 1 carries rejection reason, ordered stage_changed events, scorecard_submitted, and rejected event.
  const app1 = firstRun.applications[0];
  assert.equal(app1.rejection_reason, "Technical skills gap — Strong distributed systems, less frontend");
  assert.deepEqual(
    app1.events.map((e) => e.type),
    ["applied", "stage_changed", "stage_changed", "scorecard_submitted", "rejected"],
  );
  assert.deepEqual(app1.events[1].data, { from: stageApplied, to: stageScreen });
  assert.deepEqual(app1.events[2].data, { from: stageScreen, to: stageOnsite });
  assert.deepEqual(app1.events[4].data, {
    reason: "Technical skills gap — Strong distributed systems, less frontend",
  });

  // Duplicate note strings across rows collapse to 1 deterministic note ID across reruns.
  assert.equal(firstRun.notes.length, 1);
  assert.equal(firstRun.scorecards.length, 1);

  const secondRun = parseExport(
    csvRowsToWorkspaceDocument(rows, new Date("2026-12-08T00:00:00.000Z"), undefined, {
      batchTag: "imported-ashby-2026-12",
      actorEmail: "admin@example.com",
      actorName: "Admin",
      knownUserEmails,
    }),
  );
  assert.equal(secondRun.notes[0].id, firstRun.notes[0].id);
  assert.equal(secondRun.scorecards[0].id, firstRun.scorecards[0].id);
});

test("unknown scorecard authors become notes under the importer and never provision people", () => {
  const row: ImportRow = {
    number: 2,
    fullName: "Ada Lovelace",
    email: "ada@example.com",
    phone: null,
    linkedinUrl: null,
    location: null,
    source: "CSV",
    jobId: "00000000-0000-4000-8000-000000000001",
    jobTitle: "Engineer",
    firstStageId: "00000000-0000-4000-8000-000000000010",
    stageId: "00000000-0000-4000-8000-000000000011",
    stageName: "Onsite",
    status: "active",
    appliedAt: new Date("2025-01-10T10:00:00.000Z"),
    scorecards: [
      {
        authorEmail: "stranger@example.com",
        stageName: "Onsite",
        recommendation: "yes",
        ratings: { Communication: 3 },
        summary: "Solid answers",
        submittedAt: new Date("2025-01-11T12:00:00.000Z"),
      },
    ],
  };

  const doc = parseExport(
    csvRowsToWorkspaceDocument([row], new Date("2026-12-07T00:00:00.000Z"), undefined, {
      batchTag: "imported-csv-2026-12",
      actorEmail: "admin@example.com",
      actorName: "Admin",
      knownUserEmails: new Set(["admin@example.com"]),
    }),
  );

  assert.deepEqual(
    doc.people.map((p) => p.email),
    ["admin@example.com"],
  );
  assert.equal(doc.scorecards.length, 0);
  assert.equal(doc.notes.length, 1);
  assert.match(doc.notes[0].body, /stranger@example\.com is not a workspace user/);
  assert.match(doc.notes[0].body, /Solid answers/);
  assert.equal(doc.notes[0].author_email, "admin@example.com");
});
