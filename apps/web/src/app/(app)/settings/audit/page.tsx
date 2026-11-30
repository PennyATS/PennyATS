import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/form";
import {
  AUDIT_ACTIONS,
  auditActionLabel,
  auditFilterQueryString,
  formatAuditActor,
  formatAuditDetails,
  parseAuditFilters,
} from "@/lib/audit";
import { listAuditActors, queryAuditEntries } from "@/lib/audit-query";
import { requireUser } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { expiredAuditEntryCount, getAuditSettings } from "@/lib/privacy";
import { MAX_RETENTION_MONTHS } from "@/lib/privacy-rules";
import { purgeAuditNowAction, saveAuditRetentionAction } from "./actions";

export const dynamic = "force-dynamic";

type SearchParams = Promise<{
  actor?: string;
  action?: string;
  from?: string;
  to?: string;
}>;

function displayUtc(date: Date): string {
  return `${date.toISOString().replace("T", " ").slice(0, 19)} UTC`;
}

export default async function AuditLogPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("audit.view");
  const manage = can(user, "settings.manage");
  const params = await searchParams;
  const filters = parseAuditFilters(params);
  const query = auditFilterQueryString(filters);

  const [entries, actors, auditSettings] = await Promise.all([
    queryAuditEntries(filters, 200),
    listAuditActors(),
    getAuditSettings(),
  ]);
  const expiredCount =
    manage && auditSettings.retentionMonths
      ? await expiredAuditEntryCount(auditSettings.retentionMonths)
      : 0;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Audit log</h1>
          <p className="muted mt-1 max-w-2xl text-sm">
            Access, authentication, configuration, and privacy events across this workspace.
            Passwords, secrets, and deleted candidates&apos; personal details are never stored here.
          </p>
        </div>
        <a
          className="btn btn-secondary"
          href={query ? `/api/audit/export?${query}` : "/api/audit/export"}
          download
        >
          Export CSV
        </a>
      </div>

      <form method="GET" action="/settings/audit" className="card grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <div>
          <label className="label" htmlFor="audit-actor">
            Actor
          </label>
          <select id="audit-actor" name="actor" defaultValue={filters.actor} className="input">
            <option value="all">All actors</option>
            <option value="system">System / unauthenticated</option>
            {actors.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name} ({person.email})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="label" htmlFor="audit-action">
            Action
          </label>
          <select id="audit-action" name="action" defaultValue={filters.action} className="input">
            <option value="all">All actions</option>
            {AUDIT_ACTIONS.map((actionKey) => (
              <option key={actionKey} value={actionKey}>
                {auditActionLabel(actionKey)}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="label" htmlFor="audit-from">
            From date (UTC)
          </label>
          <input
            id="audit-from"
            name="from"
            type="date"
            defaultValue={filters.from}
            className="input"
          />
        </div>

        <div>
          <label className="label" htmlFor="audit-to">
            To date (UTC)
          </label>
          <input
            id="audit-to"
            name="to"
            type="date"
            defaultValue={filters.to}
            className="input"
          />
        </div>

        <div className="flex items-end gap-2">
          <button type="submit" className="btn">
            Filter
          </button>
          {query && (
            <Link href="/settings/audit" className="btn btn-secondary">
              Clear
            </Link>
          )}
        </div>
      </form>

      {entries.length === 0 ? (
        <p className="muted text-sm">No audit entries match these filters.</p>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>When</th>
              <th>What</th>
              <th>Who</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={entry.id}>
                <td className="whitespace-nowrap text-xs">{displayUtc(entry.createdAt)}</td>
                <td>{auditActionLabel(entry.action)}</td>
                <td>{formatAuditActor(entry)}</td>
                <td className="muted max-w-xl break-words text-xs">{formatAuditDetails(entry)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {manage && (
        <section className="space-y-4">
          <div>
            <h2 className="text-lg font-semibold">Audit log retention</h2>
            <p className="muted mt-1 max-w-2xl text-sm">
              Optionally expire older audit entries after a fixed retention window. Scheduled{" "}
              <code>pnpm privacy:purge</code> runs apply this window automatically.
            </p>
          </div>

          <ActionForm
            resetKey={JSON.stringify(auditSettings)}
            action={saveAuditRetentionAction}
            className="card max-w-xl space-y-4"
          >
            <div className="max-w-xs">
              <label className="label" htmlFor="auditRetentionMonths">
                Delete audit entries older than (months)
              </label>
              <input
                id="auditRetentionMonths"
                name="retentionMonths"
                type="number"
                min={1}
                max={MAX_RETENTION_MONTHS}
                className="input"
                defaultValue={auditSettings.retentionMonths ?? ""}
                placeholder="Never"
              />
            </div>
            <SubmitButton>Save audit retention</SubmitButton>
          </ActionForm>

          {auditSettings.retentionMonths && (
            <ActionForm action={purgeAuditNowAction} className="card max-w-xl space-y-3">
              <p className="muted text-sm">
                {expiredCount === 0
                  ? `No audit entries are older than ${auditSettings.retentionMonths} month${auditSettings.retentionMonths === 1 ? "" : "s"} right now.`
                  : `${expiredCount} audit entr${expiredCount === 1 ? "y is" : "ies are"} older than ${auditSettings.retentionMonths} month${auditSettings.retentionMonths === 1 ? "" : "s"}.`}
              </p>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="confirm" />
                Confirm permanent deletion of expired audit entries
              </label>
              <SubmitButton variant="secondary">Purge expired audit entries</SubmitButton>
            </ActionForm>
          )}
        </section>
      )}
    </div>
  );
}
