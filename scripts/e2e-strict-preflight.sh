#!/usr/bin/env bash
set -euo pipefail

base="${E2E_BASE_URL%/}"
out="${E2E_PREFLIGHT_DIR:-test-results/e2e-preflight}"
mkdir -p "$out"
login_token=""

redact_sensitive_artifacts() {
  set +e
  rm -f "$out/admin-login.payload.json"
  LOGIN_TOKEN="${login_token:-}" python - "$out" <<'PY' >/dev/null 2>&1 || true
import json
import os
import sys
from pathlib import Path

root = Path(sys.argv[1])
secrets = [value for value in (
    os.environ.get('E2E_ADMIN_PASSWORD', ''),
    os.environ.get('VERCEL_AUTOMATION_BYPASS_SECRET', ''),
    os.environ.get('LOGIN_TOKEN', ''),
) if value]
secret_markers = ('token', 'password', 'secret', 'authorization', 'cookie')

def redact_json(value):
    if isinstance(value, dict):
        return {key: ('[redacted]' if any(marker in key.lower() for marker in secret_markers) else redact_json(item)) for key, item in value.items()}
    if isinstance(value, list):
        return [redact_json(item) for item in value]
    if isinstance(value, str):
        out = value
        for secret in secrets:
            out = out.replace(secret, '[redacted]')
        return out
    return value

def redact_text(text):
    out = text
    for secret in secrets:
        out = out.replace(secret, '[redacted]')
    lines = []
    for line in out.splitlines():
        lower = line.lower()
        if any(header in lower for header in ('authorization:', 'set-cookie:', 'cookie:', 'x-vercel-protection-bypass:')):
            lines.append(line.split(':', 1)[0] + ': [redacted]')
        else:
            lines.append(line)
    return '\n'.join(lines) + ('\n' if out.endswith('\n') else '')

if root.exists():
    for path in root.rglob('*'):
        if not path.is_file():
            continue
        name = path.name.lower()
        if 'admin-login.payload' in name:
            try:
                path.unlink()
            except Exception:
                pass
            continue
        if path.suffix.lower() not in ('.body', '.headers', '.meta', '.json', '.txt', '.log'):
            continue
        try:
            text = path.read_text(encoding='utf-8', errors='replace')
        except Exception:
            continue
        try:
            parsed = json.loads(text)
            path.write_text(json.dumps(redact_json(parsed), ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        except Exception:
            path.write_text(redact_text(text), encoding='utf-8')
PY
  set -e
}
trap redact_sensitive_artifacts EXIT

bypass_headers=()
if [ -n "${VERCEL_AUTOMATION_BYPASS_SECRET:-}" ]; then
  # This script uses curl -L without a browser cookie jar. Asking Vercel to
  # set a bypass cookie repeats a 307 redirect for the same URL indefinitely.
  # The automation bypass header alone authenticates all preflight requests.
  bypass_headers=(-H "x-vercel-protection-bypass: ${VERCEL_AUTOMATION_BYPASS_SECRET}")
fi

curl_json() {
  local name="$1"
  local method="$2"
  local url="$3"
  local data_file="${4:-}"
  local body="$out/${name}.body"
  local headers="$out/${name}.headers"
  local status
  if [ -n "$data_file" ]; then
    status=$(curl -sS -L -X "$method" -D "$headers" -o "$body" -w '%{http_code}' \
      "${bypass_headers[@]}" \
      -H 'content-type: application/json' \
      --data-binary "@$data_file" \
      "$url" || echo '000')
  else
    status=$(curl -sS -L -X "$method" -D "$headers" -o "$body" -w '%{http_code}' \
      "${bypass_headers[@]}" \
      "$url" || echo '000')
  fi
  local content_type
  content_type=$(grep -i '^content-type:' "$headers" | tail -1 | tr -d '\r' | cut -d' ' -f2- || true)
  printf 'status=%s\ncontent_type=%s\nurl=%s\n' "$status" "${content_type:-unknown}" "$url" > "$out/${name}.meta"
  echo "$status"
}

body_preview() {
  local file="$1"
  python - "$file" <<'PY'
import sys
try:
    print(open(sys.argv[1], 'rb').read(5000).decode('utf-8', 'replace'))
except Exception as exc:
    print(f'<unable to read body: {exc}>')
PY
}

json_field() {
  local file="$1"
  local expr="$2"
  python - "$file" "$expr" <<'PY'
import json, sys
path, expr = sys.argv[1], sys.argv[2]
try:
    data = json.load(open(path, encoding='utf-8'))
    cur = data
    for part in expr.split('.'):
        cur = cur.get(part) if isinstance(cur, dict) else None
    if isinstance(cur, bool):
        print('true' if cur else 'false')
    elif cur is None:
        print('')
    else:
        print(cur)
except Exception:
    print('')
PY
}

fail_check() {
  local name="$1"
  local reason="$2"
  echo "::error title=${name} failed::${reason}"
  echo "----- ${name} headers -----"
  cat "$out/${name}.headers" || true
  echo "----- ${name} body preview -----"
  body_preview "$out/${name}.body" || true
  exit 1
}

if [ -z "${E2E_BASE_URL:-}" ] || [ -z "${E2E_ADMIN_EMAIL:-}" ] || [ -z "${E2E_ADMIN_PASSWORD:-}" ]; then
  echo "::error::E2E_BASE_URL, E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD are required"
  exit 1
fi

echo "Strict E2E preflight base URL: $base"
echo "Workflow commit: ${GITHUB_SHA:-unknown}"

deploy_status=$(curl_json deploy-info GET "$base/api/deploy-info")
deploy_type=$(awk -F= '/^content_type=/{print $2}' "$out/deploy-info.meta")
deployed_commit=$(json_field "$out/deploy-info.body" version.commit)
deployed_env=$(json_field "$out/deploy-info.body" version.env)
echo "Deploy info: HTTP $deploy_status; content-type=$deploy_type; deployed_commit=${deployed_commit:-unknown}; env=${deployed_env:-unknown}"

if [ "$deploy_status" != "200" ] || ! echo "$deploy_type" | grep -qi 'application/json'; then
  fail_check deploy-info "deployment info route must return 200 JSON. If this is 404, the tested URL has not deployed the current smoke-support routes yet."
fi
if [ -n "${deployed_commit:-}" ] && [ -n "${GITHUB_SHA:-}" ] && [ "$deployed_commit" != "local" ] && [ "$deployed_commit" != "$GITHUB_SHA" ]; then
  if [ "${E2E_WAIT_FOR_DEPLOYMENT:-0}" = "1" ]; then
    wait_seconds="${E2E_DEPLOY_WAIT_SECONDS:-420}"
    interval_seconds="${E2E_DEPLOY_WAIT_INTERVAL_SECONDS:-15}"
    deadline=$((SECONDS + wait_seconds))
    echo "Production is serving ${deployed_commit}; waiting up to ${wait_seconds}s for ${GITHUB_SHA} before running E2E..."
    while [ "$SECONDS" -lt "$deadline" ]; do
      sleep "$interval_seconds"
      deploy_status=$(curl_json deploy-info GET "$base/api/deploy-info")
      deploy_type=$(awk -F= '/^content_type=/{print $2}' "$out/deploy-info.meta")
      deployed_commit=$(json_field "$out/deploy-info.body" version.commit)
      deployed_env=$(json_field "$out/deploy-info.body" version.env)
      echo "Deploy info retry: HTTP $deploy_status; content-type=$deploy_type; deployed_commit=${deployed_commit:-unknown}; env=${deployed_env:-unknown}"
      if [ "$deploy_status" = "200" ] && echo "$deploy_type" | grep -qi 'application/json' && [ "${deployed_commit:-}" = "$GITHUB_SHA" ]; then
        echo "Production deployment now matches workflow commit ${GITHUB_SHA}."
        break
      fi
    done
  fi
  if [ -n "${deployed_commit:-}" ] && [ "$deployed_commit" != "local" ] && [ "$deployed_commit" != "$GITHUB_SHA" ]; then
    if [ "${E2E_ENFORCE_COMMIT_MATCH:-1}" = "1" ]; then
      fail_check deploy-info "E2E_BASE_URL is serving commit ${deployed_commit}, but this workflow is testing commit ${GITHUB_SHA}. Wait for deployment or pass the matching preview URL."
    else
      echo "::warning title=deploy-info commit mismatch::E2E_BASE_URL is serving commit ${deployed_commit}, while this workflow is running from ${GITHUB_SHA}. Continuing because E2E_ENFORCE_COMMIT_MATCH=0."
    fi
  fi
fi

health_status=$(curl_json health GET "$base/api/health")
health_type=$(awk -F= '/^content_type=/{print $2}' "$out/health.meta")
health_ok=$(json_field "$out/health.body" ok)
health_state=$(json_field "$out/health.body" status)
echo "Health: HTTP $health_status; content-type=$health_type; ok=$health_ok; status=$health_state"

if ! echo "$health_type" | grep -qi 'application/json'; then
  fail_check health "health must return JSON. HTML 500 means the deployed app crashed before reporting readiness."
fi
if [ "$health_status" != "200" ] || [ "$health_ok" != "true" ]; then
  fail_check health "deep health check is not ready. The JSON body contains the failing dependency."
fi

login_payload="$out/admin-login.payload.json"
python - <<'PY' > "$login_payload"
import json, os
print(json.dumps({"email": os.environ["E2E_ADMIN_EMAIL"], "password": os.environ["E2E_ADMIN_PASSWORD"]}))
PY
login_status=$(curl_json admin-login POST "$base/api/auth/login" "$login_payload")
login_type=$(awk -F= '/^content_type=/{print $2}' "$out/admin-login.meta")
login_role=$(json_field "$out/admin-login.body" user.role)
# The login route is cookie-based: createSession sets the raw session token
# only as the httpOnly aact_session cookie, and the JSON body carries the
# user object, never a token. Session reading accepts Authorization: Bearer
# first, so the cookie value doubles as the bearer token for the checks
# below. (The headers file is redacted by the EXIT trap before upload.)
login_token=$(grep -i '^set-cookie:' "$out/admin-login.headers" | grep -o 'aact_session=[^;]*' | tail -1 | cut -d= -f2- || true)
echo "Admin login: HTTP $login_status; content-type=$login_type; role=${login_role:-missing}; session-cookie=$([ -n "$login_token" ] && echo present || echo missing)"
if [ "$login_status" != "200" ] || ! echo "$login_type" | grep -qi 'application/json' || [ "$login_role" != "ADMIN" ] || [ -z "$login_token" ]; then
  fail_check admin-login "admin login must return 200 JSON with user.role=ADMIN and set the aact_session session cookie."
fi

if [ "${CHECK_LAUNCH_QUALITY:-0}" = "1" ]; then
  quality_body="$out/launch-quality.body"
  quality_header_file="$out/launch-quality.headers"
  quality_status=$(curl -sS -L -X GET -D "$quality_header_file" -o "$quality_body" -w '%{http_code}' \
    "${bypass_headers[@]}" \
    -H "Authorization: Bearer ${login_token}" \
    "$base/api/admin/launch-quality" || echo '000')
  quality_type=$(grep -i '^content-type:' "$quality_header_file" | tail -1 | tr -d '\r' | cut -d' ' -f2- || true)
  printf 'status=%s\ncontent_type=%s\nurl=%s\n' "$quality_status" "${quality_type:-unknown}" "$base/api/admin/launch-quality" > "$out/launch-quality.meta"
  echo "Launch quality API: HTTP $quality_status; content-type=$quality_type"
  if [ "$quality_status" != "200" ] || ! echo "$quality_type" | grep -qi 'application/json'; then
    fail_check launch-quality "authenticated launch quality API must return 200 JSON."
  fi
fi

echo "Strict E2E preflight passed."
