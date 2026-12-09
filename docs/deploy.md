# Deploy PennyATS with Docker Compose

From a clean checkout, copy `.env.example` to `.env`, set `AUTH_SECRET` to a random value (`openssl rand -base64 32` prints one), and run:

```bash
docker compose -f docker/docker-compose.yml up --build -d
docker compose -f docker/docker-compose.yml ps
```

Compose starts Postgres, runs all migrations, then starts the app. Visit `http://localhost:3000/setup` to create the first admin. Do not run `pnpm db:seed` on a real deployment; it creates a public demo login.

For development without the app container, install Node 22+ and pnpm, copy `.env.example` to `.env`, start only Postgres with `docker compose -f docker/docker-compose.yml up -d db`, then run `pnpm install`, `pnpm db:migrate`, and `pnpm dev`. The host `DATABASE_URL` in `.env` points at `localhost:5432` by default.

## Configuration

Set these values in the repo-root `.env` file before a public deployment:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Database connection for scripts running on the host, such as `pnpm db:migrate`. |
| `POSTGRES_PASSWORD` | Database user password. The default `pennyats` is for local evaluation only. |
| `COMPOSE_DATABASE_URL` | Optional app and migration connection to the `db` service. Set this if the password needs URL encoding. |
| `AUTH_SECRET` | Required. A random value of at least 32 characters, for example from `openssl rand -base64 32`. Encrypts stored calendar tokens, webhook signing secrets, scheduling mail bodies, uploaded file bytes, default TOTP two-factor secrets, and default EEO field encryption. The app refuses to start when it is missing, short, or an example value. |
| `PENNYATS_MFA_KEYS`, `PENNYATS_MFA_ACTIVE_KEY` | Optional independent keyring for TOTP two-factor secrets and key rotation; see [account security](account-security.md). Without it, a domain-separated key is derived from `AUTH_SECRET`. |
| `PENNYATS_FIELD_KEYS`, `PENNYATS_FIELD_ACTIVE_KEY` | Optional independent keyring for voluntary EEO field encryption and rotation; see [encryption](encryption.md). Without it, a domain-separated key is derived from `AUTH_SECRET`. |
| `PENNYATS_SECRET_KEYS`, `PENNYATS_SECRET_ACTIVE_KEY` | Optional independent keyring for webhook, calendar, and scheduling secrets; see [encryption](encryption.md). |
| `PENNYATS_FILE_KEYS`, `PENNYATS_FILE_ACTIVE_KEY` | Optional independent keyring for uploaded file bytes at rest; see [encryption](encryption.md). |
| `APP_URL` | Staff origin: where people sign in, such as `https://ats.example.com`. An origin only, with no path. Used for invite and password reset links, the Google Calendar callback, and secure login cookies. |
| `PUBLIC_CAREERS_URL` | Optional public origin for the careers pages, such as `https://example.com` when your main site forwards `/careers*` to PennyATS. Defaults to `APP_URL`. Used for JobPosting data, canonical tags, the sitemap, and links candidates open. See [careers.md](careers.md). |
| `CAREERS_ASSET_PREFIX` | Optional, build time (a Docker build argument). A path such as `/careers-assets` for careers JavaScript and CSS, for a main site that is itself a Next.js app. See [careers.md](careers.md#a-careers-on-your-main-site-acmecomcareers). |
| `APP_PORT` | Host port for the app, default `3000`. Bound to `127.0.0.1`. |
| `POSTGRES_PORT` | Host port for Postgres, default `5432`. Bound to `127.0.0.1`. |
| `STORAGE_DIR` | Host-run app upload path when not using S3. In Compose this is fixed at `/app/apps/web/.data/uploads` and backed by the uploads volume. |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Optional S3-compatible private uploads; see [secure uploads](secure-uploads.md#portable-private-storage). |
| `S3_REGION`, `S3_FORCE_PATH_STYLE` | Optional S3 region (default `us-east-1`) and path-style addressing (default on). |
| `PENNYATS_BACKUP_STATUS_FILE`, `PENNYATS_BACKUP_MAX_AGE_HOURS` | Optional backup freshness for `/api/ready`; see [operations readiness](operations-readiness.md). |
| `PENNYATS_JOBS_STATUS_FILE`, `PENNYATS_JOBS_MAX_AGE_HOURS` | Optional background-job heartbeat for `/api/ready`. |
| `AI_PROVIDER`, `AI_API_KEY`, `AI_MODEL`, `AI_BASE_URL`, `AI_REDACT_PII` | Optional AI settings; leave the key blank to keep AI off. |
| `EEO_COLLECTION_ENABLED` | Optional voluntary demographic questions on the public apply form. Defaults to `false`; see [compliance guidance](compliance.md#voluntary-demographic-data). |

`DATABASE_URL` in `.env` is for running database scripts on the host. Compose constructs the container connection from `COMPOSE_DATABASE_URL` (or the default using `POSTGRES_PASSWORD`), where the database hostname is `db`. If the password contains `@`, `:`, `/`, `#`, `%`, or other URL-reserved characters, set `COMPOSE_DATABASE_URL` explicitly and percent-encode only its password portion. Changing the password in `.env` does not change an already initialized Postgres volume; change the database role password inside Postgres first, then update `.env`. Keep `AUTH_SECRET` stable and back it up with the database and uploads: changing or losing it breaks default-key calendar connections, webhook signing secrets, scheduling mail bodies, sealed upload bytes, MFA secrets, and EEO field ciphertext unless those features use dedicated keyrings. `AI_PROVIDER` accepts `anthropic` or `openai`; set `AI_API_KEY` to that provider's key and optionally choose `AI_MODEL`. `AI_BASE_URL` points OpenAI requests to a compatible server. `AI_REDACT_PII` defaults to `true` and replaces emails, phones, and links before model calls; it does not detect names.

The Docker build excludes `.env` and local uploads. Runtime configuration is passed to containers through Compose. Keep `.env` private and use a secret manager if your deployment platform provides one.

## HTTPS and network access

The app listens on loopback port 3000 on the host. Put a reverse proxy with TLS (for example Caddy or Nginx) in front of `127.0.0.1:3000`, and set `APP_URL` to the exact public `https://` origin. Terminate HTTPS at the proxy and forward requests to the app. Keep Postgres on loopback; do not expose port 5432 publicly.

The proxy must pass the visitor's `Host`, and send `X-Forwarded-Host`, `X-Forwarded-Proto`, and `X-Forwarded-For` (rate limits on sign-in and the apply form use the last). Allow request bodies of 8 MB or more: resumes are posted to the apply form, and Nginx's 1 MB default rejects them. After setup, open **Settings → Domain**; it shows which of those headers arrive and warns about common mistakes such as a plain `http` origin.

### Where candidates see careers pages

There are three tested setups, each with its settings, DNS steps, proxy examples, and limits in [careers.md](careers.md):

- **A.** Careers at `acme.com/careers` on your main site, staff at `ats.acme.com`: set `APP_URL=https://ats.acme.com` and `PUBLIC_CAREERS_URL=https://acme.com`, and have the main site forward `/careers*` to PennyATS.
- **B.** Careers at `careers.acme.com`, staff at `ats.acme.com`: set `PUBLIC_CAREERS_URL=https://careers.acme.com`.
- **C.** One hostname: set only `APP_URL`. Nothing else changes.

With two origins, PennyATS answers `404` on the public origin for everything except careers, so the proxy for that hostname cannot expose the signed-in app even if it forwards too much. Do not run two copies of PennyATS for two hostnames.

### Security headers and rate limits

Every response carries `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, a `Referrer-Policy`, a `Permissions-Policy`, and a nonce-based `Content-Security-Policy` that includes `frame-ancestors 'none'`. `Strict-Transport-Security` is sent when the origin that answered is `https` (with `includeSubDomains` on the staff origin; the public origin never asks browsers to pin every subdomain of your main site). The apply form allows 5 applications per hour per client address and sign-in is rate limited; counts are kept in memory per server process, so a second app instance behind a load balancer counts separately. The email-confirmation action is rate limited; the scheduling and availability pages are not yet, and that is tracked in #334.

## Database and upload encryption at rest

Application-level field, secret, and file encryption is documented in [encryption.md](encryption.md). It does **not** replace host encryption:

- Enable disk or volume encryption (or the managed provider’s encryption-at-rest setting) for the PostgreSQL data directory and the uploads volume.
- Restrict who can mount those volumes, read backup archives, or open the secret files that hold `AUTH_SECRET` and optional keyrings.
- Treat key backups as part of the recovery set; a database restore without the matching keys leaves sealed EEO answers, integration secrets, and resume files unreadable.

Compose volumes inherit the Docker host’s disk encryption. On managed Postgres or object storage, turn on the provider encryption toggle and record custody of the provider keys in your runbook.

## Upgrades and migrations

Back up the database and uploads before an upgrade. Pull the new code, then run:

```bash
docker compose -f docker/docker-compose.yml up --build -d
docker compose -f docker/docker-compose.yml ps
```

The one-shot `migrate` service applies pending migrations before the app starts. Migration failure prevents app startup; inspect with `docker compose -f docker/docker-compose.yml logs migrate`. To run it explicitly, use `docker compose -f docker/docker-compose.yml run --rm migrate`.

## Retention scheduling

Set a retention period under **Privacy** in the app. To delete eligible rejected or withdrawn candidates daily, schedule this command on the Docker host with cron or your scheduler:

```bash
cd /path/to/PennyATS && docker compose -f docker/docker-compose.yml run --rm migrate pnpm privacy:purge
```

The command uses the same database and uploads volume as the app. It does nothing when no retention period is set. Check its output and alerts in your scheduler. Deleting candidates does not erase copies already in backups.

## Persistent data and backups

Postgres data is in the `pennyats_pgdata` named volume. Uploaded resumes are in `pennyats_uploads`, mounted at `/app/apps/web/.data/uploads` in the app container (`STORAGE_DIR`). Keep both volumes; `docker compose down -v` deletes them. Back up both as one recovery set, for example:

```bash
docker compose -f docker/docker-compose.yml exec -T db pg_dump -U pennyats -Fc pennyats > pennyats.dump
docker run --rm --volumes-from "$(docker compose -f docker/docker-compose.yml ps -q app)" -v "$PWD":/backup alpine tar -C /app/apps/web/.data/uploads -czf /backup/pennyats-uploads.tar.gz .
```

Run these commands while the app is running, and pause writes during the backup so the database and files describe the same point in time. Store backups encrypted away from the host, test restores, and expire backups according to your data retention policy. Candidate deletion in the app does not remove data from existing backups.

For a checksummed recovery set that also inventories an encrypted configuration and secrets copy, use the [backup-set and isolated-recovery guide](backup-recovery.md). Its verifier detects changed or missing backup components; it does not replace a restore drill.
