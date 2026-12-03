import { getCurrentUser } from "@/lib/auth";
import { toCsv } from "@/lib/csv";
import { executiveOverview, executiveTable, readExecFilters } from "@/lib/executive-data";
import { EXEC_TABLES, type ExecTableId } from "@/lib/executive";
import { can } from "@/lib/permissions";

/** One executive dashboard table as CSV, with the same filters as the page. Needs the executive dashboard and report export permissions. */
export async function GET(request: Request, { params }: { params: Promise<{ table: string }> }) {
  const { table } = await params;
  const user = await getCurrentUser();
  if (!user || !can(user, "dashboards.executive") || !can(user, "reports.export") || !EXEC_TABLES.includes(table as ExecTableId)) {
    return new Response("Not found", { status: 404 });
  }
  const url = new URL(request.url);
  const filters = readExecFilters({
    period: url.searchParams.get("period") ?? undefined,
    department: url.searchParams.get("department") ?? undefined,
    location: url.searchParams.get("location") ?? undefined,
  });
  const data = executiveTable(await executiveOverview(user, { ...filters, compare: false }), table as ExecTableId);
  return new Response(toCsv(data.head, data.rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="pennyats-executive-${table}-${filters.period}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
