#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
dir=${1:?private pilot directory}
mkdir "$dir/minimum"
python3 -u - "$dir/input.jsonl" <<'PY' |
import sys, time, json
with open(sys.argv[1]) as source:
    first=source.readline()
    deadline=min(json.loads(first)['at']/1000+1800, time.time()+1800)
    if time.time()>=deadline: raise SystemExit('EXPIRED')
    sys.stdout.write(first)
    while time.time()<deadline-1:
        offset=source.tell()
        line=source.readline()
        if line.endswith('\n'): sys.stdout.write(line)
        else:
            source.seek(offset)
            time.sleep(.2)
PY
timeout 1800s docker run --pull never --rm -i --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --user 65534:65534 --tmpfs /tmp:rw,noexec,nosuid,size=32m \
  --mount "type=bind,src=$PWD,dst=/proof,readonly" --workdir /proof --entrypoint node \
  sha256:25ec4ba449f5718c0f01bcbc17f506ce9e595b9a84f854662ee1753d635ac5ac \
  pilot.mjs --follow-minimum > "$dir/minimum/result.jsonl"
