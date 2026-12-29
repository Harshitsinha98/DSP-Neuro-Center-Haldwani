#!/usr/bin/env bash
# Fresh local database -> migrations -> admin -> wrangler dev -> smoke test.
set -euo pipefail
cd "$(dirname "$0")/.."
export WRANGLER_SEND_METRICS=false
rm -rf .wrangler/state
npx wrangler d1 migrations apply dsp_neuro --local >/dev/null
OUT=$(node scripts/create-admin.mjs --name "Smoke Admin" --username smokeadmin --phone 9876543299 2>&1)
PASS=$(echo "$OUT" | sed -n 's/^Temporary password: //p')
# The clinic's main doctor is a separate account from the (IT) admin.
node scripts/create-admin.mjs --name "Smoke Clinic Doctor" --username smokedoctor --role doctor >/dev/null 2>&1
npx wrangler dev --local --port 8787 >/tmp/dsp-smoke-api.log 2>&1 &
PID=$!
trap 'kill $PID 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do curl -sf localhost:8787/api/health >/dev/null && break; sleep 0.5; done
ADMIN_USER=smokeadmin ADMIN_PASSWORD="$PASS" node scripts/smoke.mjs
ADMIN_USER=smokeadmin node scripts/smoke-workflow.mjs
