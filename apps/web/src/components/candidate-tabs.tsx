import Link from "next/link";

/**
 * Profile and Integrity tabs on a candidate (#217). Plain links, so each tab has its own URL and
 * the list's query string comes along. The Integrity tab only exists for people with
 * `integrity.view`; the count is open observations, labeled in words for screen readers.
 */
export function CandidateTabs({
  candidateId,
  current,
  query,
  showIntegrity,
  openCount = 0,
}: {
  candidateId: string;
  current: "profile" | "integrity";
  query?: string;
  showIntegrity: boolean;
  openCount?: number;
}) {
  if (!showIntegrity) return null;
  const qs = query ? `?${query}` : "";
  return (
    <nav className="profile-tabs mt-4" aria-label="Candidate sections">
      <Link href={`/candidates/${candidateId}${qs}`} className="profile-tab" aria-current={current === "profile" ? "page" : undefined}>
        Profile
      </Link>
      <Link
        href={`/candidates/${candidateId}/integrity${qs}`}
        className="profile-tab"
        aria-current={current === "integrity" ? "page" : undefined}
      >
        Integrity
        {openCount > 0 && (
          <span className="level-count">
            {openCount}
            <span className="sr-only"> open {openCount === 1 ? "observation" : "observations"}</span>
          </span>
        )}
      </Link>
    </nav>
  );
}
