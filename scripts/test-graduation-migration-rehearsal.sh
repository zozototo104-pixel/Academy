#!/usr/bin/env bash
set -euo pipefail

# Only on the disposable postgres service of this GitHub Actions job. Never
# accepts a production or arbitrary database URL, and never drops a database.
[[ "${GITHUB_ACTIONS:-}" == true && "${CI:-}" == true ]] || { echo 'CI-only isolated rehearsal'; exit 2; }
export PGHOST=127.0.0.1 PGPORT=5432 PGUSER=postgres
: "${PGPASSWORD:?disposable service password required}"
db=academy_research_rehearsal
psql -X -d academy -v ON_ERROR_STOP=1 -c "CREATE DATABASE $db;"
export DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5432/$db?schema=public"
export DIRECT_URL="$DATABASE_URL"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/migrations"
cp prisma/schema.prisma "$tmp/schema.prisma"
cp prisma/migrations/migration_lock.toml "$tmp/migrations/"
# Last migration of audited main 75fecad (before research workflow).
baseline=20261129210000_scoped_study_renewals
[[ -d "prisma/migrations/$baseline" ]]
for path in prisma/migrations/*/; do
  name="$(basename "$path")"
  if [[ "$name" < "$baseline" || "$name" == "$baseline" ]]; then
    cp -R "$path" "$tmp/migrations/"
  fi
done
bunx prisma migrate deploy --schema "$tmp/schema.prisma"
psql -X -d "$db" -v ON_ERROR_STOP=1 -f scripts/fixtures/graduation-migration-seed.sql
bunx prisma migrate deploy
psql -X -d "$db" -v ON_ERROR_STOP=1 -f scripts/fixtures/graduation-migration-verify.sql
# A repeated deployment must not duplicate a fee, award or attempt.
bunx prisma migrate deploy
psql -X -d "$db" -v ON_ERROR_STOP=1 -f scripts/fixtures/graduation-migration-verify.sql
