#!/usr/bin/env bash
# Synthetic, isolated recovery exercise. Requires Docker, pnpm, and OpenSSL.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
drill_dir="$(mktemp -d)"
source_container="pennyats-backup-source-$$"
restore_container="pennyats-backup-restore-$$"
password="drill-only-$$"
cleanup() {
  docker rm -f "$source_container" "$restore_container" >/dev/null 2>&1 || true
  rm -rf -- "$drill_dir"
}
trap cleanup EXIT

docker run -d --rm --name "$source_container" \
  -e POSTGRES_PASSWORD="$password" -e POSTGRES_DB=pennyats \
  -p 127.0.0.1:55432:5432 postgres:18 >/dev/null
for attempt in {1..60}; do
  if docker exec "$source_container" pg_isready -U postgres -d pennyats >/dev/null 2>&1; then break; fi
  if (( attempt == 60 )); then echo "Source database did not start" >&2; exit 1; fi
  sleep 1
done

export DATABASE_URL="postgres://postgres:${password}@127.0.0.1:55432/pennyats"
pnpm db:migrate
pnpm db:seed

source_counts="$(docker exec "$source_container" psql -U postgres -d pennyats -At -c \
  'select (select count(*) from candidates), (select count(*) from applications), (select count(*) from jobs)')"
IFS='|' read -r candidate_count application_count job_count <<< "$source_counts"
if (( candidate_count < 1 || application_count < 1 || job_count < 1 )); then
  echo "Synthetic seed did not create the expected records" >&2
  exit 1
fi
docker exec "$source_container" pg_dump -U postgres -d pennyats -Fc > "$drill_dir/source.dump"
mkdir -p "$drill_dir/source-uploads" "$drill_dir/restored-uploads"
# App-level file encryption (#118/#178): pack a sealed resume object, not plaintext bytes.
export AUTH_SECRET="synthetic-drill-secret-at-least-32-characters"
resume_key="aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.pdf"
resume_plain="synthetic sealed resume for restore drill"$'\n'
printf '%s' "$resume_plain" > "$drill_dir/expected-resume.txt"
pnpm --filter @pennyats/web exec tsx "$root/scripts/write-sealed-upload-fixture.mts" \
  "$drill_dir/source-uploads" "$resume_key" "$resume_plain"
tar -C "$drill_dir/source-uploads" -czf "$drill_dir/uploads.tar.gz" .
printf 'AUTH_SECRET=%s\n' "$AUTH_SECRET" > "$drill_dir/config.txt"
openssl enc -aes-256-cbc -pbkdf2 -salt -in "$drill_dir/config.txt" \
  -out "$drill_dir/config.enc" -pass "pass:${password}" 2>/dev/null
pnpm backup:pack --db "$drill_dir/source.dump" --uploads "$drill_dir/uploads.tar.gz" \
  --sealed-config "$drill_dir/config.enc" --out "$drill_dir/set"
pnpm backup:verify "$drill_dir/set"

docker run -d --rm --name "$restore_container" \
  -e POSTGRES_PASSWORD="$password" -e POSTGRES_DB=pennyats postgres:18 >/dev/null
for attempt in {1..60}; do
  if docker exec "$restore_container" pg_isready -U postgres -d pennyats >/dev/null 2>&1; then break; fi
  if (( attempt == 60 )); then echo "Restore database did not start" >&2; exit 1; fi
  sleep 1
done
docker cp "$drill_dir/set/database.dump" "$restore_container:/tmp/database.dump"
docker exec "$restore_container" pg_restore -U postgres -d pennyats \
  --no-owner --no-acl /tmp/database.dump
restore_counts="$(docker exec "$restore_container" psql -U postgres -d pennyats -At -c \
  'select (select count(*) from candidates), (select count(*) from applications), (select count(*) from jobs)')"
if [[ "$restore_counts" != "$source_counts" ]]; then
  echo "Restored record counts differ from source" >&2
  exit 1
fi
orphans="$(docker exec "$restore_container" psql -U postgres -d pennyats -At -c \
  'select count(*) from applications a left join candidates c on c.id = a.candidate_id left join jobs j on j.id = a.job_id where c.id is null or j.id is null')"
if [[ "$orphans" != 0 ]]; then echo "Restored applications have broken relationships" >&2; exit 1; fi
tar -C "$drill_dir/restored-uploads" -xzf "$drill_dir/set/uploads.tar.gz"
cmp "$drill_dir/source-uploads/$resume_key" "$drill_dir/restored-uploads/$resume_key"
pnpm --filter @pennyats/web exec tsx "$root/scripts/open-sealed-upload-fixture.mts" \
  "$drill_dir/restored-uploads/$resume_key" "$resume_key" "$drill_dir/restored-resume.txt"
cmp "$drill_dir/expected-resume.txt" "$drill_dir/restored-resume.txt"
openssl enc -d -aes-256-cbc -pbkdf2 -in "$drill_dir/set/config.sealed" \
  -out "$drill_dir/restored-config.txt" -pass "pass:${password}" 2>/dev/null
cmp "$drill_dir/config.txt" "$drill_dir/restored-config.txt"
echo "Synthetic restore drill passed: database, relationships, sealed upload, decrypt, and sealed config."
