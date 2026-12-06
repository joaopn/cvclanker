#!/usr/bin/env bash
set -u
root=$(cd "$(dirname "$0")/.." && pwd)
logs=$(mktemp -d)
echo "logs $logs"

step() {
  name=$1
  shift
  start=$SECONDS
  if "$@" >"$logs/$name.log" 2>&1; then
    echo "PASS $name $((SECONDS - start))s"
  else
    echo "FAIL $name $((SECONDS - start))s"
    case $name in
      build-*) echo "    see $logs/$name.log" ;;
      *) sed 's/^/    /' "$logs/$name.log" ;;
    esac
    exit 1
  fi
}

manifest() {
  "$root/scripts/smoke/manifest.sh" "$prod" >"$logs/manifest.txt"
}

src=(-v "$root/orchestrator/src:/app/orchestrator/src:ro"
  -v "$root/shared/src:/app/shared/src:ro")

step build-tools docker build --target=build-sources \
  --iidfile "$logs/tools.iid" "$root"
tools=$(cat "$logs/tools.iid")
echo "tools $tools"
step types docker run --rm --pull never "${src[@]}" \
  -v "$root/orchestrator/scripts:/app/orchestrator/scripts:ro" \
  -v "$root/extractors:/app/extractors:ro" \
  -w /app "$tools" npm run check:types
step biome docker run --rm --pull never "${src[@]}" \
  -v "$root/scripts:/app/scripts:ro" -v "$root/biome.json:/app/biome.json:ro" \
  -w /app "$tools" ./orchestrator/node_modules/.bin/biome ci --colors=off \
  orchestrator/src shared/src scripts
step tests docker run --rm --pull never -e NODE_ENV=test "${src[@]}" \
  -v "$root/extractors:/app/extractors:ro" -w /app "$tools" npm run test:all
step build-prod docker build --iidfile "$logs/prod.iid" "$root"
prod=$(cat "$logs/prod.iid")
echo "prod $prod"
step smoke-run "$root/scripts/smoke/run.sh" "$prod"
step smoke-browser "$root/scripts/smoke/browser.sh" "$prod"
step manifest manifest
cat "$logs/manifest.txt"
