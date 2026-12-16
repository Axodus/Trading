#!/usr/bin/env bash
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../../../.." && pwd)"
base=axodus-core-strategy-paper-core
expected=sha256:b0386defec86e0d35c2cb6546957e97a88d05b37ac19d6103ab892e2a7fcfba3
if [[ "$(docker image inspect "$base" --format '{{.Id}}')" != "$expected" ]]; then
  echo 'COMPASS_PAPER_VERIFIED_BASE_IMAGE_REQUIRED' >&2
  exit 2
fi
scratch="$(mktemp -d -- "${TMPDIR:-/tmp}/compass-paper-XXXXXXXX")"
project="$(basename "$scratch" | tr '[:upper:]' '[:lower:]')"
config="$repo/docker-compose.core-dev.yml"
override="$scratch/compose.yml"
compose=(docker compose -p "$project" -f "$config" -f "$override")
cleanup() {
  status=$?
  trap - EXIT
  if [[ -f "$override" ]]; then
    "${compose[@]}" down --volumes || status=1
  fi
  if docker image inspect "$project:proof" >/dev/null 2>&1; then
    docker image rm "$project:proof" >/dev/null || status=1
  fi
  rm -f -- "$override" "$scratch/fixture.json"
  rmdir -- "$scratch"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

python3 -B "$here/compass-paper-fixture.py" > "$scratch/fixture.json"
docker build --pull=false --network=none -t "$project:proof" -f - "$here" <<DOCKER
FROM $base
COPY core-dev-worker.mjs compass-paper-gate.mjs ./scripts/
DOCKER
cat > "$override" <<YAML
services:
  core:
    build: !reset null
    image: $project:proof
    environment:
      AXODUS_CORE_COMPASS_PAPER: "1"
YAML
"${compose[@]}" up -d --no-build --pull never --wait
network="${project}_core_dev_internal"
[[ "$(docker network inspect "$network" --format '{{.Internal}}')" == true ]]
for service in core db; do
  cid="$("${compose[@]}" ps -q "$service")"
  [[ "$(docker inspect "$cid" --format '{{len .NetworkSettings.Networks}} {{len .HostConfig.PortBindings}}')" == '1 0' ]]
done
node "$here/compass-paper-probe.mjs" "$project" "$config" "$override" "$scratch/fixture.json"
