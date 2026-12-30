#!/usr/bin/env bash
# Fresh local database -> migrations -> admin -> wrangler dev -> smoke test.
set -euo pipefail
cd "$(dirname "$0")/.."
export WRANGLER_SEND_METRICS=false
# SMOKE_PORT / SMOKE_STATE let several smoke runs work side by side.
PORT=${SMOKE_PORT:-8787}
export SMOKE_STATE=${SMOKE_STATE:-.wrangler/state}
export API="http://localhost:$PORT/api"
rm -rf "$SMOKE_STATE"
npx wrangler d1 migrations apply dsp_neuro --local --persist-to "$SMOKE_STATE" >/dev/null
OUT=$(node scripts/create-admin.mjs --name "Smoke Admin" --username smokeadmin --phone 9876543299 2>&1)
PASS=$(echo "$OUT" | sed -n 's/^Temporary password: //p')
# The clinic's main doctor is a separate account from the (IT) admin.
node scripts/create-admin.mjs --name "Smoke Clinic Doctor" --username smokedoctor --role doctor >/dev/null 2>&1
npx wrangler dev --local --port "$PORT" --inspector-port $((PORT + 1000)) --persist-to "$SMOKE_STATE" >"/tmp/dsp-smoke-api-$PORT.log" 2>&1 &
PID=$!
trap 'kill $PID 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do curl -sf "localhost:$PORT/api/health" >/dev/null && break; sleep 0.5; done
ADMIN_USER=smokeadmin ADMIN_PASSWORD="$PASS" node scripts/smoke.mjs
ADMIN_USER=smokeadmin node scripts/smoke-workflow.mjs
# Area checks added after the full-system audit (each file is independent).
# SMOKE_ONLY=<name> runs just scripts/smoke-area-<name>.mjs.
for f in scripts/smoke-area-*.mjs; do
  [ -e "$f" ] || continue
  if [ -n "${SMOKE_ONLY:-}" ] && [ "$f" != "scripts/smoke-area-$SMOKE_ONLY.mjs" ]; then continue; fi
  echo "── $f"
  # All smoke logins come from one address; clear the login rate limit so each area starts fresh.
  npx wrangler d1 execute dsp_neuro --local --persist-to "$SMOKE_STATE" --command "DELETE FROM login_attempts WHERE key LIKE 'login:%'" >/dev/null 2>&1 || true
  ADMIN_USER=smokeadmin node "$f"
done
