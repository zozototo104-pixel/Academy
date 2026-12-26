#!/usr/bin/env bash
# Run from an isolated checkout as a non-root user with local PG, generated Prisma Client and Playwright.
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
origin=http://127.0.0.1:3247
base=postgresql://finance_inside@127.0.0.1:55497
url=$base/finance_inside_fixture
clean=(env -i "HOME=$HOME" "PATH=$PATH" LANG=C.UTF-8 NEXT_TELEMETRY_DISABLED=1 AI_AUTO_MODE_ENABLED=false "NEXT_PUBLIC_APP_URL=$origin" "DATABASE_URL=$url" "DIRECT_URL=$url"
  FINANCE_INSIDE_LOCAL=1 AACT_ALLOW_LOCAL_UPLOADS=true "AUTH_SECRET=$(openssl rand -hex 32)" "AACT_FILE_SIGNING_SECRET=$(openssl rand -hex 32)" "AACT_UPLOAD_TOKEN_SECRET=$(openssl rand -hex 32)")
initdb -D "$tmp/data" -U finance_inside -A trust -E UTF8 >/dev/null
pg_ctl -D "$tmp/data" -o "-h 127.0.0.1 -p 55497 -k ''" -l "$tmp/postgres.log" start
echo 'CREATE DATABASE finance_inside_fixture' | "${clean[@]}" DATABASE_URL="$base/postgres" DIRECT_URL="$base/postgres" prisma db execute --schema prisma/schema.prisma --stdin
"${clean[@]}" prisma migrate deploy > "$tmp/migrate.log"
tail -1 "$tmp/migrate.log"
paths='app/campus/page.tsx,app/campus/counter/[desk]/page.tsx,app/api/auth/me/route.ts,app/api/campus/context/route.ts,app/api/campus/hub/route.ts,app/api/campus/office/route.ts,app/api/campus/presence/route.ts,app/api/campus/today/route.ts,app/api/payments/route.ts,app/api/payments/proofs/route.ts,app/api/payments/config/route.ts,app/api/payments/scholarship-availability/route.ts,app/api/monitoring/web-vitals/route.ts'
for phase in compile generate; do
  # Next 16.4 webpack renames these two emitted files in both phases.
  if [[ "$phase" = generate && -f .next/server/middleware.js && ! -f .next/server/proxy.js ]]; then
    cp .next/server/middleware.js .next/server/proxy.js
    cp .next/server/middleware.js.nft.json .next/server/proxy.js.nft.json
  fi
  "${clean[@]}" NODE_OPTIONS=--max-old-space-size=2760 next build --webpack --experimental-build-mode "$phase" --debug-build-paths "$paths"
done
ln -s "$PWD/public" .next/standalone/public
ln -s "$PWD/.next/static" .next/standalone/.next/static
"${clean[@]}" HOSTNAME=127.0.0.1 PORT=3247 node .next/standalone/server.js > "$tmp/next.log" 2>&1 &
server=$!
for i in {1..30}; do
  kill -0 "$server" || { tail -12 "$tmp/next.log"; exit 1; }
  if curl --noproxy '*' -fsS "$origin/campus" >/dev/null 2>&1; then break; fi
  sleep 1
done
kill -0 "$server"
curl --noproxy '*' -fsS "$origin/campus" >/dev/null
"${clean[@]}" CAMPUS_CHROMIUM_PATH="${CAMPUS_CHROMIUM_PATH:-}" FINANCE_INSIDE_CAPTURE_STEPS="${FINANCE_INSIDE_CAPTURE_STEPS:-0}" playwright test --config=playwright.finance-inside.config.ts "$@"
