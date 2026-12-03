/** Pure helpers for `pnpm backup:capture` so they can be unit tested without Postgres or a scheduler. */

/** Secrets needed to read restored data. Only variables that are set are captured. */
export const DEFAULT_CONFIG_VARS = [
  "AUTH_SECRET",
  "INTEGRITY_HASH_SECRET",
  "PENNYATS_MFA_KEYS", "PENNYATS_MFA_ACTIVE_KEY",
  "PENNYATS_FIELD_KEYS", "PENNYATS_FIELD_ACTIVE_KEY",
  "PENNYATS_SECRET_KEYS", "PENNYATS_SECRET_ACTIVE_KEY",
  "PENNYATS_FILE_KEYS", "PENNYATS_FILE_ACTIVE_KEY",
  "AI_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY",
  "SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM",
  "S3_ENDPOINT", "S3_BUCKET", "S3_REGION", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY",
] as const;

export function configVarNames(env: Record<string, string | undefined>): string[] {
  const extra = (env.PENNYATS_BACKUP_CONFIG_VARS ?? "").split(",").map((s) => s.trim()).filter((s) => /^[A-Z][A-Z0-9_]{0,63}$/.test(s));
  return [...new Set([...DEFAULT_CONFIG_VARS, ...extra])];
}

/** Serialized into the encrypted `config.sealed` part. Plain text exists only in memory and inside the encrypted archive. */
export function collectConfig(env: Record<string, string | undefined>): { json: string; names: string[] } {
  const values: Record<string, string> = {};
  for (const name of configVarNames(env)) {
    const value = env[name];
    if (value) values[name] = value;
  }
  return { json: JSON.stringify({ format: "pennyats-config-v1", values }), names: Object.keys(values).sort() };
}

/** Passes the connection to pg_dump through PG* variables so the password never appears in a process listing. */
export function pgEnvFromUrl(url: string): Record<string, string> {
  const u = new URL(url);
  if (u.protocol !== "postgres:" && u.protocol !== "postgresql:") throw new Error("DATABASE_URL must be a PostgreSQL URL.");
  const out: Record<string, string> = {
    PGHOST: u.hostname,
    PGPORT: u.port || "5432",
    PGDATABASE: decodeURIComponent(u.pathname.replace(/^\//, "")),
  };
  if (u.username) out.PGUSER = decodeURIComponent(u.username);
  if (u.password) out.PGPASSWORD = decodeURIComponent(u.password);
  const ssl = u.searchParams.get("sslmode");
  if (ssl) out.PGSSLMODE = ssl;
  if (!out.PGDATABASE) throw new Error("DATABASE_URL has no database name.");
  return out;
}

export type FailureCode =
  | "config_invalid" | "dump_failed" | "uploads_failed" | "set_invalid" | "encrypt_failed"
  | "destination_failed" | "upload_command_failed" | "retention_failed" | "unexpected";

/** The alert says that something failed and when. It never carries paths, host names, errors, or candidate data. */
export function alertPayload(code: FailureCode, at: Date): { event: "backup_failed"; code: FailureCode; at: string; text: string } {
  return { event: "backup_failed", code, at: at.toISOString(), text: `PennyATS backup failed (${code}) at ${at.toISOString()}. Check the backup job logs.` };
}

export class CaptureError extends Error {
  constructor(readonly code: FailureCode, message: string) {
    super(message);
  }
}
