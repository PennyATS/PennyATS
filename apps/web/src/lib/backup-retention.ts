/** Backup archive names look like pennyats-backup-20261203T031500Z.tar.enc. */
const NAME = /^pennyats-backup-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z\.tar\.enc$/;

export function backupFileName(at: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `pennyats-backup-${p(at.getUTCFullYear(), 4)}${p(at.getUTCMonth() + 1)}${p(at.getUTCDate())}` +
    `T${p(at.getUTCHours())}${p(at.getUTCMinutes())}${p(at.getUTCSeconds())}Z.tar.enc`;
}

export function parseBackupFileName(name: string): Date | null {
  const m = NAME.exec(name);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 ? date : null;
}

export type RetentionPolicy = { daily: number; weekly: number; monthly: number };

function isoWeekKey(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const yearStart = Date.UTC(t.getUTCFullYear(), 0, 1);
  return `${t.getUTCFullYear()}-W${Math.ceil(((t.getTime() - yearStart) / 86_400_000 + 1) / 7)}`;
}

/**
 * Names to keep: the newest backup of each of the last `daily` days, `weekly` ISO weeks, and `monthly` months,
 * and always the single newest backup. Files that are not backup archives are never returned for deletion
 * (callers pass only names; unknown names are ignored here and left alone).
 */
export function selectBackupsToKeep(names: string[], policy: RetentionPolicy): { keep: string[]; remove: string[] } {
  const parsed = names
    .map((name) => ({ name, at: parseBackupFileName(name) }))
    .filter((x): x is { name: string; at: Date } => x.at !== null)
    .sort((a, b) => b.at.getTime() - a.at.getTime());
  const keep = new Set<string>();
  if (parsed[0]) keep.add(parsed[0].name);
  const buckets: [number, (d: Date) => string][] = [
    [policy.daily, (d) => d.toISOString().slice(0, 10)],
    [policy.weekly, isoWeekKey],
    [policy.monthly, (d) => d.toISOString().slice(0, 7)],
  ];
  for (const [limit, keyOf] of buckets) {
    const seen = new Set<string>();
    for (const item of parsed) {
      const k = keyOf(item.at);
      if (seen.has(k)) continue;
      if (seen.size >= limit) break;
      seen.add(k);
      keep.add(item.name);
    }
  }
  return { keep: [...keep], remove: parsed.map((p) => p.name).filter((n) => !keep.has(n)) };
}

export function readRetention(env: Record<string, string | undefined>): RetentionPolicy {
  const n = (v: string | undefined, d: number) => {
    const x = Number(v);
    return Number.isInteger(x) && x >= 0 && x <= 3650 ? x : d;
  };
  return {
    daily: n(env.PENNYATS_BACKUP_KEEP_DAILY, 7),
    weekly: n(env.PENNYATS_BACKUP_KEEP_WEEKLY, 4),
    monthly: n(env.PENNYATS_BACKUP_KEEP_MONTHLY, 6),
  };
}
