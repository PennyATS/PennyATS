import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { loadVisibleImportTargets } from "@/lib/candidate-import-data";
import { isDemoMode } from "@/lib/demo";
import { ImportCsvForm } from "./import-csv-form";

export default async function ImportCandidatesPage() {
  const user = await requireUser("candidates.create");
  const { jobs, stages } = await loadVisibleImportTargets(user);
  const demoMode = isDemoMode();

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div>
        <Link href="/candidates" className="link text-sm">
          ← Candidates
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">Import candidates</h1>
        <p className="muted mt-1 text-sm">
          Bring hiring history over from Greenhouse, Ashby, Lever, or a spreadsheet CSV. PennyATS auto-detects verified
          vendor exports, previews every row before writing anything, matches on email so reruns never create
          duplicates, and tags each imported batch.
        </p>
      </div>

      <details className="card text-sm">
        <summary className="cursor-pointer font-medium">
          How to export your data from Greenhouse, Ashby, or Lever before importing
        </summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <div className="inset space-y-1">
            <h2 className="font-medium">Greenhouse</h2>
            <p className="muted text-xs leading-relaxed">
              Open <strong>Candidates → Generate Report → Email as XLS</strong> (include closed jobs and rejected
              statuses in the filter panel), then save the spreadsheet as a UTF-8 <code>.csv</code> file.
            </p>
          </div>
          <div className="inset space-y-1">
            <h2 className="font-medium">Ashby</h2>
            <p className="muted text-xs leading-relaxed">
              Open <strong>Reports → Build → Custom List</strong> (Plus / Enterprise), pick{" "}
              <strong>Job Consideration</strong>, add candidate contact, stage, outcome, and archive reason fields, and
              click <strong>Export CSV</strong>.
            </p>
          </div>
          <div className="inset space-y-1">
            <h2 className="font-medium">Lever</h2>
            <p className="muted text-xs leading-relaxed">
              Open <strong>Visual Insights → Exports → Opportunities</strong> and download as <strong>CSV</strong>.
              Multi-row stage events for the same opportunity merge automatically onto one timeline.
            </p>
          </div>
        </div>
        <p className="muted mt-3 text-xs">
          Create your destination jobs and pipeline stages under{" "}
          <Link href="/jobs" className="link">
            Jobs
          </Link>{" "}
          first so titles and stages match. Binary resume files and email threads are not included in vendor CSVs—keep
          your outgoing ATS backup for records you must retain.
        </p>
      </details>

      <ImportCsvForm jobs={jobs} stages={stages} demoMode={demoMode} />
    </div>
  );
}
