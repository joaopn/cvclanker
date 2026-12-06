#!/usr/bin/env bash
set -u
image=${1:?usage: scripts/smoke/run.sh <image>}
here=$(cd "$(dirname "$0")" && pwd)
name=cvclanker-smoke-$$
# Above the longest limit inside a check: Tectonic's 600 s compile deadline.
check_timeout_s=900
failed=0

trap 'docker rm -f "$name" >/dev/null 2>&1' EXIT
# No network: every check uses only what the image carries.
docker run -d --pull never --name "$name" --network none --cap-drop ALL \
  --security-opt no-new-privileges:true "$image" >/dev/null || exit 1
docker cp "$here/." "$name:/app/orchestrator/smoke" >/dev/null || exit 1

report() {
  if [ "$1" -eq 0 ]; then
    echo "PASS $2"
    printf '%s\n' "$3" | grep -E '^(FIXED|SUMMARY)|STALE GAP' | sed 's/^/    /'
  else
    echo "FAIL $2"
    printf '%s\n' "$3" | sed 's/^/    /'
    failed=1
  fi
}

boot() {
  for _ in $(seq 1 90); do
    code=$(docker exec "$name" curl -s -o /dev/null -w '%{http_code}' \
      http://localhost:3001/health) && [ "$code" = 200 ] && return 0
    sleep 2
  done
  echo "/health did not answer 200 (last: ${code:-none})"
  docker logs --tail 30 "$name" 2>&1
  return 1
}

out=$(boot)
report $? boot "$out"

for check in latex word html camoufox geoip jobspy claude-code; do
  out=$(timeout "$check_timeout_s" docker exec -w /app/orchestrator "$name" \
    npx tsx "smoke/$check.ts" 2>&1)
  status=$?
  [ "$status" -eq 124 ] && out="$out
timed out after $check_timeout_s s"
  report "$status" "$check" "$out"
done

exit "$failed"
