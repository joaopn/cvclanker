#!/usr/bin/env bash
set -euo pipefail

image="${1:?usage: scripts/smoke/browser.sh <image>}"
here="$(cd "$(dirname "$0")/browser" && pwd)"
container="cvclanker-smoke-browser-$$"

trap 'docker rm -f "$container" >/dev/null 2>&1 || true' EXIT

docker run -d --pull never --name "$container" --network none \
  --cap-drop ALL --security-opt no-new-privileges:true "$image" >/dev/null

if ! docker exec "$container" curl -sf --retry 60 --retry-delay 1 \
  --retry-all-errors -o /dev/null http://localhost:3001/health; then
  echo "FAIL boot: /health never answered" >&2
  docker logs --tail 50 "$container" >&2
  exit 1
fi

docker cp "$here/seed.ts" "$container:/app/orchestrator/smoke-browser-seed.ts"
docker cp "$here/smoke.mjs" "$container:/app/orchestrator/smoke-browser.mjs"
docker cp "$here/fixtures/known-issues.json" \
  "$container:/app/orchestrator/smoke-browser-known-issues.json"

profile_id="$(docker exec -w /app/orchestrator "$container" npx tsx smoke-browser-seed.ts)"
docker exec -w /app/orchestrator "$container" node smoke-browser.mjs "$profile_id" \
  smoke-browser-known-issues.json
