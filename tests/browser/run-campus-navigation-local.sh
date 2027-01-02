#!/usr/bin/env bash
# From a checkout with dependencies, generated Prisma Client and Playwright browsers.
# Use a non-root user. Set PG_BIN when PostgreSQL is outside PATH.
set -euo pipefail
cd "$(dirname "$0")/../.."
export PATH="$PWD/node_modules/.bin:${PG_BIN:-/usr/bin}:$PATH"
for file in .env .env.local .env.development .env.development.local .env.test .env.test.local; do
  if test -e "$file"; then echo "Use a clean checkout without dotenv files" >&2; exit 1; fi
done
tmp=$(mktemp -d)
echo "Logs and disposable database: $tmp"
server=''
finish() {
  if test -n "$server"; then kill "$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true; fi
  if test -f "$tmp/data/postmaster.pid"; then pg_ctl -D "$tmp/data" stop >/dev/null; fi
}
trap finish EXIT
initdb -D "$tmp/data" -U map_fixture -A trust -E UTF8 >/dev/null
pg_ctl -D "$tmp/data" -o "-h 127.0.0.1 -p 55485 -k ''" -l "$tmp/postgres.log" start
base=postgresql://map_fixture@127.0.0.1:55485
origin=http://127.0.0.1:3195
clean=(env -i "PATH=$PATH" "HOME=$HOME" "LANG=C.UTF-8" NEXT_TELEMETRY_DISABLED=1)
echo 'CREATE DATABASE campus_navigation' | "${clean[@]}" DATABASE_URL="$base/postgres" DIRECT_URL="$base/postgres" prisma db execute --schema prisma/schema.prisma --stdin
clean+=("DATABASE_URL=$base/campus_navigation" "DIRECT_URL=$base/campus_navigation" "NEXT_PUBLIC_APP_URL=$origin")
"${clean[@]}" prisma db push --skip-generate
"${clean[@]}" NODE_OPTIONS=--max-old-space-size=2700 AUTH_SECRET="$(openssl rand -hex 32)" AI_AUTO_MODE_ENABLED=false \
  next dev --webpack -H 127.0.0.1 -p 3195 > "$tmp/next.log" 2>&1 &
server=$!
for i in {1..60}; do
  kill -0 "$server" || { tail -15 "$tmp/next.log"; exit 1; }
  if curl --noproxy '*' -fsS "$origin/campus" >/dev/null 2>&1; then break; fi
  sleep 1
done
kill -0 "$server"
"${clean[@]}" CAMPUS_CHROMIUM_PATH="${CAMPUS_CHROMIUM_PATH:-}" playwright test --config=playwright.campus-navigation.config.ts "$@"
