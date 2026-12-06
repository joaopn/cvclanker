#!/usr/bin/env bash
set -u
image=${1:?usage: scripts/smoke/manifest.sh <image>}

probe=$(cat <<'EOF'
set -e
kv() { k=$1; shift; v=$("$@"); printf '%s %s\n' "$k" "$v"; }
kv node node --version
kv npm npm --version
kv debian cat /etc/debian_version
kv camoufox cat /root/.cache/camoufox/version.json
kv ublock node -p 'require("/root/.cache/camoufox/addons/UBO/manifest.json").version || process.exit(1)'
kv tectonic tectonic --version
v=$(sed -n 's/^url = "\(.*\)"$/\1/p' /root/.config/Tectonic/config.toml)
test -n "$v"
test -n "$(ls /root/.cache/Tectonic/urls)"
d=$(cd /root/.cache/Tectonic/urls && for e in *; do c=$(cat "$e"); printf '%s=%s ' "$e" "$c"; done)
d=${d% }
test -d /root/.cache/Tectonic/files
f=$(cd /root/.cache/Tectonic && find files -type f | LC_ALL=C sort | sha256sum)
printf 'tectonic-bundle %s %s files:%s\n' "$v" "$d" "${f%% *}"
v=$(sha256sum /root/.cache/camoufox/GeoLite2-City.mmdb)
b=$(node -e 'require("maxmind").open("/root/.cache/camoufox/GeoLite2-City.mmdb").then((r) => console.log(r.metadata.buildEpoch.toISOString()))')
printf 'geoip %s build:%s\n' "${v%% *}" "$b"
kv claude claude --version
v=$(cd /ms-playwright && ls -d chromium*)
printf '%s\n' "$v" | sed 's/^/ms-playwright /'
shells=$(find /ms-playwright -name chrome-headless-shell -type f)
[ -n "$shells" ] || { echo "no chrome-headless-shell under /ms-playwright" >&2; exit 1; }
for s in $shells; do kv "chromium:$s" "$s" --version; done
v=$(dpkg-query -W -f='dpkg:${Package}:${Architecture} ${db:Status-Abbrev} ${Version}\n')
printf '%s\n' "$v" | sed 's/  */ /g'
v=$(python3 -m pip freeze --all)
printf '%s\n' "$v" | sed 's/^/pip:/; s/==/ /'
g=$(npm root -g)
dirs="/app $g"
[ -d /opt/claude-code ] && dirs="$dirs /opt/claude-code"
v=$(find $dirs -path '*/node_modules/*' -name package.json -type f)
v=$(printf '%s\n' "$v" | node -e '
const fs = require("fs");
const path = require("path");
for (const f of fs.readFileSync(0, "utf8").split("\n")) {
  if (!f) continue;
  let j;
  try { j = JSON.parse(fs.readFileSync(f, "utf8")); } catch { continue; }
  if (typeof j.name === "string" && typeof j.version === "string")
    console.log(`npm:${path.dirname(f)} ${j.version}`);
}')
printf '%s\n' "$v"
v=$(find /app -name node_modules -prune -o -name package.json -type f -exec sha256sum {} + && sha256sum /app/package-lock.json /opt/claude-code/package-lock.json)
printf '%s\n' "$v" | sed 's/^\([0-9a-f]*\)  \(.*\)$/sha256:\2 \1/'
EOF
)

out=$(docker run --rm --pull never --network none --entrypoint sh "$image" -c "$probe") || exit 1
printf '%s\n' "$out" | LC_ALL=C sort
