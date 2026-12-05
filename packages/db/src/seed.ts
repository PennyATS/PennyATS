import { and, asc, eq, isNull } from "drizzle-orm";
import { loadRootEnv } from "./env";
import { seedSynthetic } from "./seed-synthetic";
import { readDbState } from "./db-state";
import { seedRefusal } from "./demo-guard";
import {
  createDb,
  jobs,
  stages,
  candidates,
  applications,
  hires,
  users,
  userOnboarding,
  instance,
  emailTemplateFolders,
  emailTemplates,
  hashPassword,
  DEFAULT_STAGES,
  roleIdFor,
} from "./index";

loadRootEnv();

const db = createDb();

// Never run the seed against a real deployment: it adds logins with a published password.
const state = await readDbState(db);
const refusal = state && seedRefusal(state);
if (refusal) {
  console.error(`Seed refused: ${refusal}`);
  process.exit(1);
}

// Demo login for local use only. Never run the seed against a real instance.
const ADMIN_EMAIL = "admin@example.com";
const ADMIN_PASSWORD = "pennyats-demo";

const passwordHash = await hashPassword(ADMIN_PASSWORD);
await db
  .insert(users)
  .values({ email: ADMIN_EMAIL, name: "Demo Admin", roleId: await roleIdFor(db, "admin"), passwordHash })
  // Databases seeded before login existed have a demo admin with no password.
  .onConflictDoUpdate({ target: users.email, set: { passwordHash }, setWhere: isNull(users.passwordHash) });

// The demo admin counts as the first admin, so skip the first-run setup screen.
await db
  .insert(instance)
  .values({ id: true, setupComplete: true })
  .onConflictDoUpdate({ target: instance.id, set: { setupComplete: true } });

// Look the admin up rather than relying on RETURNING, which is empty on a re-run.
const [admin] = await db.select().from(users).where(eq(users.email, ADMIN_EMAIL));

// One transaction so a failed run never leaves a job without stages or candidates.
const job = await db.transaction(async (tx) => {
  const [job] = await tx
    .insert(jobs)
    .values({
      slug: "senior-software-engineer",
      title: "Senior Software Engineer",
      department: "Engineering",
      team: "Platform",
      location: "Remote (US)",
      region: "United States",
      headcount: 1,
      description: "Demo job created by the seed script.",
      status: "open",
      createdBy: admin.id,
    })
    .onConflictDoNothing()
    .returning();
  if (!job) return undefined;

  const createdStages = await tx
    .insert(stages)
    .values(DEFAULT_STAGES.map((name, position) => ({ jobId: job.id, name, position })))
    .returning();

  // Synthetic people only. Never put real candidate data in the seed.
  const demoCandidates = await tx
    .insert(candidates)
    .values([
      { fullName: "Jordan Lee", email: "jordan@example.com", source: "Referral" },
      { fullName: "Sam Rivera", email: "sam@example.com", source: "Careers page" },
      { fullName: "Priya Shah", email: "priya@example.com", source: "Outbound" },
    ])
    .returning();

  await tx.insert(applications).values(
    demoCandidates.map((c, i) => ({
      candidateId: c.id,
      jobId: job.id,
      stageId: createdStages[Math.min(i, createdStages.length - 1)].id,
    })),
  );
  return job;
});

console.log(job ? "Demo job created." : "Demo job already exists; skipped it.");

// A larger, realistic funnel of synthetic people so the board, reports and health checks have data.
const synthetic = await seedSynthetic(db, { adminId: admin.id, passwordHash });
console.log(
  synthetic
    ? `Synthetic data: ${synthetic.jobs} jobs, ${synthetic.candidates} candidates, ${synthetic.applications} applications, ` +
        `${synthetic.interviews} interviews, ${synthetic.scorecards} scorecards.`
    : "Synthetic data already exists; skipped it.",
);

// Demo email templates, filed in folders. Skipped once any folder exists.
const [anyFolder] = await db.select({ id: emailTemplateFolders.id }).from(emailTemplateFolders).limit(1);
if (!anyFolder) {
  const [screen, decisions] = await db.insert(emailTemplateFolders)
    .values([{ name: "Recruiter screen" }, { name: "Decisions" }]).returning();
  await db.insert(emailTemplates).values([
    {
      folderId: screen.id, createdBy: admin.id,
      name: "Recruiter screen invitation",
      subject: "Next steps for {{job_title}} at {{company_name}}",
      bodyHtml: "<p>Hi {{first_name}},</p><p>Thanks for applying for the <strong>{{job_title}}</strong> role. " +
        "We'd like to set up a 30-minute phone call with our recruiting team.</p>" +
        "<p>On the call we'll cover:</p><ul><li><p>Your background and what you're looking for</p></li>" +
        "<li><p>The team and the role</p></li><li><p>Timeline and next steps</p></li></ul>" +
        "<p>Reply with a few times that work for you this week.</p><p>Best,<br>The {{company_name}} team</p>",
      body: [
        "Hi {{first_name}},",
        "Thanks for applying for the {{job_title}} role. We'd like to set up a 30-minute phone call with our recruiting team.",
        "On the call we'll cover:",
        "- Your background and what you're looking for\n- The team and the role\n- Timeline and next steps",
        "Reply with a few times that work for you this week.",
        "Best,\nThe {{company_name}} team",
      ].join("\n\n"),
    },
    {
      folderId: decisions.id, createdBy: admin.id,
      name: "Not moving forward",
      subject: "Your application for {{job_title}}",
      bodyHtml: "<p>Hi {{first_name}},</p><p>Thank you for your interest in {{company_name}} and the time you spent with us. " +
        "We've decided not to move forward with your application for <strong>{{job_title}}</strong>.</p>" +
        "<p>We'll keep your details on file and may reach out about future roles.</p><p>Best,<br>The {{company_name}} team</p>",
      body: [
        "Hi {{first_name}},",
        "Thank you for your interest in {{company_name}} and the time you spent with us. " +
          "We've decided not to move forward with your application for {{job_title}}.",
        "We'll keep your details on file and may reach out about future roles.",
        "Best,\nThe {{company_name}} team",
      ].join("\n\n"),
    },
  ]);
  console.log("Demo email templates created.");
}

// Fictional hire records (#268) for a few of the synthetic funnel's hired applications, on open
// (non-confidential) jobs, with a spread of statuses and one with details skipped. The rest are left
// without a record so the explicit "Create missing hire records" admin action has something to show.
// No emails, no webhook events: these are plain rows, and demo mode switches outbound delivery off.
{
  const picked = await db
    .select({ id: applications.id, candidateId: applications.candidateId, jobId: applications.jobId, jobTitle: jobs.title, department: jobs.department, location: jobs.location, managerId: jobs.hiringManagerId, fullName: candidates.fullName, email: candidates.email })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .where(and(eq(applications.status, "hired"), eq(jobs.confidential, false)))
    .orderBy(asc(applications.id))
    .limit(6);
  const day = 86_400_000;
  const on = (offset: number) => new Date(Date.now() + offset * day).toISOString().slice(0, 10);
  const plan = [
    { status: "pending" as const, start: on(21), full: true },
    { status: "pending" as const, start: null, full: false },
    { status: "preboarding" as const, start: on(10), full: true },
    { status: "active" as const, start: on(-12), full: true },
    { status: "completed" as const, start: on(-120), full: true },
    { status: "cancelled" as const, start: on(30), full: true },
  ];
  let made = 0;
  for (const [i, app] of picked.entries()) {
    const p = plan[i];
    const rows = await db
      .insert(hires)
      .values({
        applicationId: app.id,
        candidateId: app.candidateId,
        jobId: app.jobId,
        fullName: app.fullName,
        contactEmail: app.email,
        jobTitle: app.jobTitle,
        status: p.status,
        startDate: p.start,
        managerUserId: p.full ? app.managerId : null,
        hireType: p.full ? "full_time" : null,
        department: app.department,
        location: p.full ? app.location : null,
        workArrangement: p.full ? "hybrid" : null,
        startedAt: p.status === "active" || p.status === "completed" ? new Date(Date.now() + (p.status === "active" ? -12 : -120) * day) : null,
        completedAt: p.status === "completed" ? new Date(Date.now() - 30 * day) : null,
        cancelledAt: p.status === "cancelled" ? new Date() : null,
        cancelReasonCode: p.status === "cancelled" ? "withdrew" : null,
        cancelNote: p.status === "cancelled" ? "Candidate accepted another offer (demo data)" : null,
        createdBy: admin.id,
      })
      .onConflictDoNothing({ target: hires.applicationId })
      .returning({ id: hires.id });
    made += rows.length;
  }
  console.log(made ? `Demo hires: ${made} fictional hire records.` : "Demo hires already exist; skipped them.");
}

// Mark the product tour seen for every seeded user so integration tests aren't blocked by it (#146).
// The onboarding Playwright test clears this for the admin when it needs a first-run tour.
{
  const allUsers = await db.select({ id: users.id }).from(users);
  const now = new Date();
  if (allUsers.length) {
    await db
      .insert(userOnboarding)
      .values(allUsers.map((u) => ({ userId: u.id, tourSeenAt: now, updatedAt: now })))
      .onConflictDoUpdate({
        target: userOnboarding.userId,
        set: { tourSeenAt: now, updatedAt: now },
      });
  }
}

console.log("Seed complete.");
console.log(`Demo login: ${ADMIN_EMAIL} / ${ADMIN_PASSWORD}`);
console.log(`Also: recruiter@example.com and dana.interviewer@example.com (same password).`);
process.exit(0);
