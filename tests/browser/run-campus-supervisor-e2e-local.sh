#!/usr/bin/env bash
# Run integrated Supervisor Campus Dialogue -> Direct Office Booking Service -> Isolated PG E2E locally.
# Zero live AI providers, zero external credentials, zero QA/production contact.
set -euo pipefail
cd "$(dirname "$0")/../.."
export PATH="$PWD/node_modules/.bin:${PG_BIN:-/usr/bin}:$PATH"

for file in .env .env.local .env.production .env.production.local .env.test .env.test.local prisma/.env; do
  if test -e "$file"; then
    echo "Use a clean checkout without dotenv files: $file" >&2
    exit 1
  fi
done

tmp=$(mktemp -d)
echo "Local Supervisor E2E logs: $tmp"
server=''
pg_container=''

finish() {
  if test -n "$server"; then
    kill "$server" 2>/dev/null || true
    wait "$server" 2>/dev/null || true
  fi
  if test -n "$pg_container"; then
    docker rm -f "$pg_container" >/dev/null 2>&1 || true
  fi
  if test -f "$tmp/data/postmaster.pid"; then
    pg_ctl -D "$tmp/data" stop >/dev/null 2>&1 || true
  fi
}
trap finish EXIT

origin="http://127.0.0.1:3258"
provider_port="3259"
pg_port="55499"
db_name="campus_supervisor_e2e_fixture"
db_user="campus_sup_e2e"
db_pass="campus_sup_e2e_local_only"

if command -v initdb >/dev/null 2>&1 && command -v pg_ctl >/dev/null 2>&1; then
  base="postgresql://${db_user}@127.0.0.1:${pg_port}"
  url="${base}/${db_name}"
  initdb -D "$tmp/data" -U "$db_user" -A trust -E UTF8 >/dev/null
  pg_ctl -D "$tmp/data" -o "-h 127.0.0.1 -p ${pg_port} -k ''" -l "$tmp/postgres.log" start
  created_via="pg_ctl"
else
  pg_container="campus-sup-e2e-pg-$$"
  base="postgresql://${db_user}:${db_pass}@127.0.0.1:${pg_port}"
  url="${base}/${db_name}"
  docker run -d --rm --name "$pg_container" \
    -p "127.0.0.1:${pg_port}:5432" \
    -e "POSTGRES_USER=${db_user}" \
    -e "POSTGRES_PASSWORD=${db_pass}" \
    -e "POSTGRES_DB=${db_name}" \
    postgres:16-alpine >/dev/null
  for i in $(seq 1 30); do
    if docker exec "$pg_container" pg_isready -U "$db_user" -d "$db_name" >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
  created_via="docker"
fi

clean=(
  env -i
  "HOME=$HOME"
  "PATH=$PATH"
  "PLAYWRIGHT_BROWSERS_PATH=${PLAYWRIGHT_BROWSERS_PATH:-}"
  LANG=C.UTF-8
  NEXT_TELEMETRY_DISABLED=1
  AI_AUTO_MODE_ENABLED=false
  AI_TEXT_PROVIDER=GROQ
  AI_PROVIDER_FALLBACK_ORDER=GROQ
  GROQ_API_KEY=local-fixture-only
  "GROQ_API_BASE=http://127.0.0.1:${provider_port}/v1"
  GROQ_TEXT_MODEL=llama-3.3-70b-versatile
  "NEXT_PUBLIC_APP_URL=$origin"
  "CAMPUS_SUPERVISOR_E2E_ORIGIN=$origin"
  "CAMPUS_SUPERVISOR_E2E_PROVIDER_PORT=$provider_port"
  "DATABASE_URL=$url"
  "DIRECT_URL=$url"
  CAMPUS_SUPERVISOR_E2E_LOCAL=1
  "AUTH_SECRET=$(openssl rand -hex 32)"
  "AACT_FILE_SIGNING_SECRET=$(openssl rand -hex 32)"
  "AACT_UPLOAD_TOKEN_SECRET=$(openssl rand -hex 32)"
)

if [[ "$created_via" = "pg_ctl" ]]; then
  echo "CREATE DATABASE ${db_name}" | "${clean[@]}" DATABASE_URL="${base}/postgres" DIRECT_URL="${base}/postgres" prisma db execute --schema prisma/schema.prisma --stdin
fi

"${clean[@]}" prisma migrate deploy > "$tmp/migrate.log"
tail -1 "$tmp/migrate.log"

paths='app/campus/page.tsx,app/campus/counter/[desk]/page.tsx,app/api/auth/me/route.ts,app/api/campus/context/route.ts,app/api/campus/hub/route.ts,app/api/campus/office/route.ts,app/api/campus/presence/route.ts,app/api/campus/today/route.ts,app/api/campus/talk/route.ts,app/api/campus/access/route.ts,app/api/monitoring/web-vitals/route.ts'

if [[ "${SKIP_BUILD:-0}" != "1" ]]; then
  rm -rf .next
  for phase in compile generate; do
    if [[ "$phase" = generate && -f .next/server/middleware.js && ! -f .next/server/proxy.js ]]; then
      cp .next/server/middleware.js .next/server/proxy.js
      cp .next/server/middleware.js.nft.json .next/server/proxy.js.nft.json
    fi
    "${clean[@]}" NODE_OPTIONS=--max-old-space-size=2760 next build --webpack --experimental-build-mode "$phase" --debug-build-paths "$paths"
  done
  ln -sfn "$PWD/public" .next/standalone/public
  ln -sfn "$PWD/.next/static" .next/standalone/.next/static
fi

"${clean[@]}" HOSTNAME=127.0.0.1 PORT=3258 node .next/standalone/server.js > "$tmp/next.log" 2>&1 &
server=$!

for i in $(seq 1 30); do
  kill -0 "$server" || { tail -20 "$tmp/next.log"; exit 1; }
  if curl --noproxy '*' -fsS "$origin/campus" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
kill -0 "$server"
curl --noproxy '*' -fsS "$origin/campus" >/dev/null

if [[ -z "${CAMPUS_CHROMIUM_PATH:-}" ]]; then
  for cand in /opt/ms-playwright/chromium-*/chrome-linux64/chrome /opt/ms-playwright/chromium-*/chrome-linux/chrome /usr/bin/chromium /usr/bin/google-chrome; do
    if [[ -x "$cand" ]]; then CAMPUS_CHROMIUM_PATH="$cand"; break; fi
  done
fi
if [[ -z "${CAMPUS_WEBKIT_PATH:-}" ]]; then
  for cand in /opt/ms-playwright/webkit-*/pw_run.sh; do
    if [[ -x "$cand" ]]; then CAMPUS_WEBKIT_PATH="$cand"; break; fi
  done
fi

"${clean[@]}" CAMPUS_CHROMIUM_PATH="${CAMPUS_CHROMIUM_PATH:-}" CAMPUS_WEBKIT_PATH="${CAMPUS_WEBKIT_PATH:-}" playwright test --config=playwright.campus-supervisor-e2e.config.ts "$@"
