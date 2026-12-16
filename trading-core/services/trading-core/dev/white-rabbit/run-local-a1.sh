#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
dir=${1:?private capture directory}
archive=${2:?pinned ATR projection}
exec 9>"${XDG_RUNTIME_DIR:-/tmp}/white-rabbit-a1-$(id -u).lock"
flock -n 9
mkdir "$dir/session"
timeout 1810s node observe-local.mjs "$dir" "$archive" 2>"$dir/session/collector.log" |
  timeout 1810s docker run --pull never --rm -i --network none --read-only --cap-drop ALL \
    --security-opt no-new-privileges --user 65534:65534 --tmpfs /tmp:rw,noexec,nosuid,size=32m \
    --mount "type=bind,src=$PWD,dst=/proof,readonly" --workdir /proof --entrypoint node \
    sha256:25ec4ba449f5718c0f01bcbc17f506ce9e595b9a84f854662ee1753d635ac5ac \
    pilot.mjs --minimum > "$dir/session/result.jsonl" 2>"$dir/session/consumer.log"
