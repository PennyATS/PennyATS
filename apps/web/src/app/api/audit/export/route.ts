import { auditCsvTable, parseAuditFilters } from "@/lib/audit";
import { queryAuditEntries } from "@/lib/audit-query";
import { getCurrentUser } from "@/lib/auth";
import { toCsv } from "@/lib/csv";
import { can } from "@/lib/permissions";

/** Filtered audit log CSV export, gated by `audit.view`. */
export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user || !can(user, "audit.view")) {
    return new Response("Not found", { status: 404 });
  }

  const url = new URL(request.url);
  const filters = parseAuditFilters({
    actor: url.searchParams.get("actor"),
    action: url.searchParams.get("action"),
    from: url.searchParams.get("from"),
    to: url.searchParams.get("to"),
  });

  const entries = await queryAuditEntries(filters, 5000);
  const table = auditCsvTable(entries);

  return new Response(toCsv(table.head, table.rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="pennyats-audit-log.csv"',
      "Cache-Control": "private, no-store",
    },
  });
}
