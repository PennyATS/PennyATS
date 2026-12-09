import { ActionForm, Field, SubmitButton } from "@/components/form";
import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { BRAND } from "@/lib/brand";
import { getCompanyName } from "@/lib/candidate-email";
import { db } from "@/lib/db";
import { jobs } from "@pennyats/db";
import { and, asc, eq, inArray } from "drizzle-orm";
import { getApplicationReceivedSettings } from "@/lib/application-received";
import { smtpConfigured } from "@/lib/smtp";
import { saveApplicationReceivedAction, saveCompanyNameAction, testSmtpAction } from "./actions";

export default async function EmailSettingsPage() {
  await requireUser("settings.manage");
  const configured = smtpConfigured();
  const companyName = await getCompanyName();
  const received = await getApplicationReceivedSettings();
  const openJobs = await db().select({ id: jobs.id, title: jobs.title }).from(jobs)
    .where(and(inArray(jobs.status, ["open", "draft"]), eq(jobs.confidential, false))).orderBy(asc(jobs.title));
  return <div className="max-w-2xl">
    <h1 className="text-2xl font-semibold tracking-tight">Email delivery</h1>
    <p className="muted mt-1 text-sm">PennyATS uses your SMTP server for scheduling links, reminders, team invites, password resets, and candidate messages. Manual link copying works without email.</p>
    <section className="card mt-6 space-y-4 text-sm">
      <h2 className="font-semibold">SMTP status</h2>
      <p>{configured ? "Configured" : "Not configured"}</p>
      <p className="muted">Set SMTP_HOST, SMTP_PORT, SMTP_FROM, and optionally SMTP_USER and SMTP_PASSWORD in the server environment. Port 465 uses TLS; other ports require STARTTLS.</p>
      {configured && <ActionForm action={testSmtpAction}><SubmitButton variant="secondary">Test SMTP connection</SubmitButton></ActionForm>}
    </section>
    <section className="card mt-6 space-y-3 text-sm" aria-labelledby="company-title">
      <h2 id="company-title" className="font-semibold">Company name</h2>
      <p className="muted">Used for {"{{company_name}}"} in email templates. Leave blank to use {BRAND.name}.</p>
      <ActionForm action={saveCompanyNameAction} resetKey={companyName} className="space-y-3">
        <Field label="Company name" name="companyName" defaultValue={companyName === BRAND.name ? "" : companyName} />
        <SubmitButton variant="secondary">Save</SubmitButton>
      </ActionForm>
    </section>
    <section className="card mt-6 space-y-3 text-sm" aria-labelledby="received-title">
      <h2 id="received-title" className="font-semibold">Application received email</h2>
      <p className="muted">Sent once to an applicant right after they apply on the careers page. Never sent for imported or manually added candidates, and it never blocks an application. Without SMTP the send is recorded as skipped on the candidate timeline. {received.templateId ? <>Edit the wording in <Link href={"/templates/" + received.templateId} className="link">Templates</Link>.</> : "The default wording is created the first time one is sent; then you can edit it under Templates."}</p>
      <ActionForm action={saveApplicationReceivedAction} resetKey={JSON.stringify(received)} className="space-y-3">
        <label className="flex items-center gap-2"><input type="checkbox" name="enabled" defaultChecked={received.enabled} /> Send it by default</label>
        {openJobs.length > 0 && <fieldset className="space-y-2">
          <legend className="muted">Per-job override</legend>
          {openJobs.map((job) => <label key={job.id} className="flex items-center justify-between gap-3">
            <span>{job.title}</span>
            <select name={"job:" + job.id} defaultValue={received.jobs[job.id] ?? ""} className="input w-40">
              <option value="">Use default</option>
              <option value="on">Always send</option>
              <option value="off">Never send</option>
            </select>
          </label>)}
        </fieldset>}
        <SubmitButton variant="secondary">Update confirmation email</SubmitButton>
      </ActionForm>
    </section>
    <section className="card mt-6 text-sm">
      <h2 className="font-semibold">Candidate email templates</h2>
      <p className="muted mt-1">Templates, folders, and merge fields live in the <Link href="/templates" className="link">Templates</Link> section. Choose which template a stage sends automatically under each job&apos;s Stage automation.</p>
    </section>
  </div>;
}
