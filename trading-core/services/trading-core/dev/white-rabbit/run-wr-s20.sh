#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
dir=${1:?private capture directory with causal warm snapshots}
archive=${2:?pinned ATR projection}
config=${3:?session configuration with authority expiry and instrument ticks}
export WR_EXPORT_UID
WR_EXPORT_UID=$(id -u ax-sentinel)
exec 9>"${XDG_RUNTIME_DIR:-/tmp}/white-rabbit-a1-$(id -u).lock"
flock -n 9
mkdir "$dir/session" "$dir/session/state"
timeout 10810s node observe-local.mjs "$dir" "$archive" --s20 "$config" 2>"$dir/session/collector.log" |
  timeout 10810s docker run --pull never --rm -i --network none --read-only --cap-drop ALL \
    --security-opt no-new-privileges --user "$(id -u):$(id -g)" --tmpfs /tmp:rw,noexec,nosuid,size=32m \
    --mount "type=bind,src=$PWD,dst=/proof,readonly" \
    --mount "type=bind,src=$(realpath "$dir/session/state"),dst=/state" --workdir /proof --entrypoint node \
    sha256:25ec4ba449f5718c0f01bcbc17f506ce9e595b9a84f854662ee1753d635ac5ac \
    pilot.mjs --s20 > "$dir/session/result.jsonl" 2>"$dir/session/consumer.log"
