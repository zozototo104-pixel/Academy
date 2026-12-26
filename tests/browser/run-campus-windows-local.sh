#!/usr/bin/env bash
# Isolated production-mode campus slice. Requires generated Prisma client, local PG and Playwright.
set -euo pipefail
cd "$(dirname "$0")/../.."
export PATH="$PWD/node_modules/.bin:${PG_BIN:-/usr/bin}:$PATH"
for file in .env .env.local .env.production .env.production.local .env.test .env.test.local prisma/.env; do
  if test -e "$file"; then echo "Use a clean checkout without dotenv files" >&2; exit 1; fi
done
tmp=$(mktemp -d)
echo "Local logs: $tmp"
server=''
finish() {
  if test -n "$server"; then kill "$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true; fi
  if test -f "$tmp/data/postmaster.pid"; then pg_ctl -D "$tmp/data" stop >/dev/null; fi
}
trap finish EXIT
origin=http://127.0.0.1:3213
base=postgresql://rooms@127.0.0.1:55493
url=$base/rooms_fixture
safe=(env -i "HOME=$HOME" "PATH=$PATH" LANG=C.UTF-8 NEXT_TELEMETRY_DISABLED=1 AI_AUTO_MODE_ENABLED=false CAMPUS_WINDOWS_LOCAL_QA=1 "NEXT_PUBLIC_APP_URL=$origin" "DATABASE_URL=$url" "DIRECT_URL=$url" "AUTH_SECRET=$(openssl rand -hex 32)")
paths='app/campus/page.tsx,app/verify/page.tsx,app/api/auth/me/route.ts,app/api/campus/context/route.ts,app/api/campus/hub/route.ts,app/api/campus/office/route.ts,app/api/campus/presence/route.ts,app/api/campus/study/route.ts,app/api/campus/study/plan/route.ts,app/api/campus/today/route.ts,app/api/campus/library/route.ts,app/api/public/academic-research/route.ts,app/api/monitoring/web-vitals/route.ts'
"${safe[@]}" NODE_OPTIONS=--max-old-space-size=2910 next build --webpack --experimental-build-mode compile --debug-build-paths "$paths"
initdb -D "$tmp/data" -U rooms -A trust -E UTF8 >/dev/null
pg_ctl -D "$tmp/data" -o "-h 127.0.0.1 -p 55493 -k ''" -l "$tmp/postgres.log" start
echo 'CREATE DATABASE rooms_fixture' | "${safe[@]}" DATABASE_URL="$base/postgres" DIRECT_URL="$base/postgres" prisma db execute --schema prisma/schema.prisma --stdin
"${safe[@]}" prisma db push --skip-generate
"${safe[@]}" next start -H 127.0.0.1 -p 3213 > "$tmp/next.log" 2>&1 &
server=$!
for i in {1..30}; do
  kill -0 "$server" || { tail -15 "$tmp/next.log"; exit 1; }
  if curl --noproxy '*' -fsS "$origin/campus" >/dev/null 2>&1; then break; fi
  sleep 1
done
kill -0 "$server"
curl --noproxy '*' -fsS "$origin/campus" >/dev/null
"${safe[@]}" CAMPUS_CHROMIUM_PATH="${CAMPUS_CHROMIUM_PATH:-}" playwright test --config=playwright.campus-windows.config.ts "$@"
