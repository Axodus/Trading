#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "$SCRIPT_DIR/../../../../../.." && pwd)"
BUILD_IMAGE='wp00-canonical-build@sha256:197e70a7983d0452f91b7f07dc9d3458f2ce119e3ab6667f2792d1ce66117170'
API_IMAGE='wp00-canonical-market@sha256:1b128be7da9b60866b06d4819ec6298578e435f8a1ee0ee431a18d7f6295864c'
NODE_IMAGE='node@sha256:40168539433ce47c04c4106f8ca42aee6f493cff42c08dede9e1f2ca0398b05b'
API_BASE='d171a714a709da44f5d0780f72bb323bf1b00617'
API_REV='becdcd5e2baa88a4d77275161664c06d6defa161'
CORE_BASE='3a28e762b8a39cb5d57432e5eed9f50ec30b7425'
CORE_REV='8695d730b89f0ca16d62923b3765f2f90dac6326'
TRANSPORT_ENABLED=1

docker image inspect "$API_IMAGE" >/dev/null
docker image inspect "$BUILD_IMAGE" >/dev/null
docker image inspect "$NODE_IMAGE" >/dev/null
test "$(git -C "$ROOT/hummingbot-api" rev-parse HEAD)" = "$API_REV"
test "$(git -C "$ROOT/tradingbot" rev-parse HEAD)" = "$CORE_REV"
test -z "$(git -C "$ROOT/hummingbot-api" status --porcelain)"
test -z "$(git -C "$ROOT/tradingbot" status --porcelain)"
test -f "$ROOT/dist/services/trading-core/trading-core/services/trading-core/src/market-data/providers/hummingbot/HummingbotHttpMarketDataProvider.js" || {
  echo 'Build first: cd trading-core/services/trading-core && npm run build' >&2
  exit 2
}

TMP_DIR="$(mktemp -d /tmp/axodus-fed-http.XXXXXX)"
API_NAME="axodus-fed-api-$$"
cleanup() {
  docker rm -f "$API_NAME" >/dev/null 2>&1 || true
  rm -rf -- "$TMP_DIR"
}
trap cleanup EXIT INT TERM

CORE_PATCH_SHA="$(git -C "$ROOT/tradingbot" diff "$CORE_BASE" "$CORE_REV" | sha256sum | cut -d ' ' -f1)"
export CORE_PATCH_SHA API_BASE API_REV CORE_BASE CORE_REV
python3 - "$TMP_DIR/policy.json" <<'PY'
import datetime, json, os, sys
now = datetime.datetime.now(datetime.timezone.utc)
stamp = lambda value: value.isoformat(timespec="milliseconds").replace("+00:00", "Z")
policy = {
  "schemaVersion": 1, "policyId": "offline-fixture-only", "authorityRef": "AXODUS-EXEC-MANDATE-FEDERATED-MARKET-DATA-01",
  "issuedAt": stamp(now - datetime.timedelta(minutes=2)), "expiresAt": stamp(now + datetime.timedelta(hours=1)),
  "expectedApiBaseRevision": os.environ["API_BASE"], "expectedApiRevision": os.environ["API_REV"],
  "expectedCoreBaseRevision": os.environ["CORE_BASE"], "expectedCoreRevision": os.environ["CORE_REV"],
  "expectedCorePatchSha256": os.environ["CORE_PATCH_SHA"], "instanceCount": 1, "instanceId": "offline-api-instance",
  "rest": {"weightPer60s": 12, "windowSeconds": 60, "p0WeightPer60s": 6, "p1WeightPer60s": 4, "p2WeightPer60s": 2},
  "websocket": {"maxConnections": 10, "maxSubscriptions": 10, "controlMessagesPerSecond": 6,
    "p0ControlMessagesPerSecond": 3, "p1ControlMessagesPerSecond": 2, "p2ControlMessagesPerSecond": 1,
    "reconnectBaseMs": 100, "reconnectMaxMs": 1000, "reconnectMaxAttemptsPer5m": 5},
  "demand": {"p0": 3, "p1": 5, "p2": 2, "uniqueSymbols": 10, "historyCandles": 50},
}
with open(sys.argv[1], "w", encoding="utf-8") as stream:
  json.dump(policy, stream, sort_keys=True, separators=(",", ":"))
PY

POLICY_SHA="$(sha256sum "$TMP_DIR/policy.json" | cut -d ' ' -f1)"
TOKEN="offline-fixture-$(python3 -c 'import secrets; print(secrets.token_hex(20))')"

mkdir -p "$TMP_DIR/wheels"
docker run --rm --network none --read-only --tmpfs /tmp:size=5g,exec --tmpfs /root \
  -v "$ROOT/tradingbot:/workspace/tradingbot:ro" -v "$TMP_DIR/wheels:/output" \
  --entrypoint /bin/bash "$BUILD_IMAGE" -c '
    set -eu
    PY=/opt/conda/envs/wp00/bin/python
    cp -a /workspace/tradingbot /tmp/tradingbot
    "$PY" -m pip wheel --no-deps --no-build-isolation --wheel-dir /output /tmp/tradingbot >/tmp/build.log 2>&1 || { tail -80 /tmp/build.log; exit 1; }
    WHEEL=$(find /output -name "hummingbot-*.whl" -print -quit)
    test -n "$WHEEL"
    sha256sum "$WHEEL"
  '
WHEEL_PATH="$(find "$TMP_DIR/wheels" -name 'hummingbot-*.whl' -print -quit)"
test -n "$WHEEL_PATH"
WHEEL_SHA="$(sha256sum "$WHEEL_PATH" | cut -d ' ' -f1)"

docker run -d --name "$API_NAME" --network none --read-only --tmpfs /tmp:size=5g,exec --tmpfs /root \
  -v "$ROOT/hummingbot-api:/workspace/hummingbot-api:ro" \
  -v "$ROOT/tradingbot:/workspace/tradingbot:ro" \
  -v "$SCRIPT_DIR/api_harness.py:/workspace/api_harness.py:ro" \
  -v "$TMP_DIR/policy.json:/run/fed-policy.json:ro" -v "$WHEEL_PATH:/run/hummingbot-core.whl:ro" \
  -e PYTHONPATH=/workspace/hummingbot-api -e HOME=/tmp -e PYTHONDONTWRITEBYTECODE=1 \
  -e AXODUS_FED_M1_TRANSPORT_ENABLED="$TRANSPORT_ENABLED" -e AXODUS_FED_API_WORKERS=1 \
  -e AXODUS_FED_POLICY_PATH=/run/fed-policy.json -e AXODUS_FED_POLICY_SHA256="$POLICY_SHA" \
  -e AXODUS_HUMMINGBOT_API_REVISION="$API_REV" -e AXODUS_HUMMINGBOT_API_BASE_REVISION="$API_BASE" \
  -e AXODUS_HUMMINGBOT_CORE_REVISION="$CORE_REV" -e AXODUS_HUMMINGBOT_CORE_BASE_REVISION="$CORE_BASE" \
  -e AXODUS_HUMMINGBOT_CORE_PATCH_SHA256="$CORE_PATCH_SHA" \
  -e AXODUS_FED_MARKET_DATA_TOKEN="$TOKEN" -e AXODUS_BUILT_CORE_SOURCE_REVISION="$CORE_REV" \
  -e AXODUS_BUILT_CORE_WHEEL_SHA256="$WHEEL_SHA" \
  --entrypoint /bin/bash "$API_IMAGE" -c '
    set -eu
    PY=/opt/conda/envs/wp00/bin/python
    "$PY" -c "import zipfile; zipfile.ZipFile(\"/run/hummingbot-core.whl\").extractall(\"/tmp/core-installed\")"
    export PYTHONPATH=/tmp/core-installed:/workspace/hummingbot-api
    export AXODUS_BUILT_CORE_SOURCE_REVISION="$AXODUS_HUMMINGBOT_CORE_REVISION"
    export AXODUS_BUILT_CORE_WHEEL_SHA256=$(sha256sum /run/hummingbot-core.whl | cut -d " " -f1)
    exec "$PY" /workspace/api_harness.py
  ' >/dev/null

for _ in $(seq 1 3000); do
  if docker exec "$API_NAME" python -c 'import urllib.request; urllib.request.urlopen("http://127.0.0.1:8000/__offline_health",timeout=1)' >/dev/null 2>&1; then break; fi
  if [ "$(docker inspect -f '{{.State.Running}}' "$API_NAME" 2>/dev/null || true)" != true ]; then
    docker logs "$API_NAME" >&2 || true
    exit 1
  fi
  sleep 0.1
done
if ! docker exec "$API_NAME" python -c 'import urllib.request; urllib.request.urlopen("http://127.0.0.1:8000/__offline_health",timeout=1)' >/dev/null 2>&1; then
  docker logs "$API_NAME" >&2 || true
  exit 1
fi
docker exec "$API_NAME" python -c 'import json,urllib.request; print(json.dumps(json.load(urllib.request.urlopen("http://127.0.0.1:8000/__offline_health")),sort_keys=True))'

docker run --rm --network "container:$API_NAME" --read-only --tmpfs /tmp \
  -v "$ROOT:/repo:ro" -v "$TMP_DIR/policy.json:/run/fed-policy.json:ro" \
  -e AXODUS_FED_M1_TRANSPORT_ENABLED="$TRANSPORT_ENABLED" \
  -e AXODUS_FED_POLICY_PATH=/run/fed-policy.json -e AXODUS_FED_POLICY_SHA256="$POLICY_SHA" \
  -e AXODUS_HUMMINGBOT_API_REVISION="$API_REV" -e AXODUS_HUMMINGBOT_API_BASE_REVISION="$API_BASE" \
  -e AXODUS_HUMMINGBOT_CORE_REVISION="$CORE_REV" -e AXODUS_HUMMINGBOT_CORE_BASE_REVISION="$CORE_BASE" \
  -e AXODUS_HUMMINGBOT_CORE_PATCH_SHA256="$CORE_PATCH_SHA" -e AXODUS_FED_MARKET_DATA_TOKEN="$TOKEN" \
  --entrypoint node "$NODE_IMAGE" /repo/trading-core/services/trading-core/dev/white-rabbit/federated-runtime/trading_entrypoint.mjs

docker exec "$API_NAME" python -c 'import json,urllib.request; d=json.load(urllib.request.urlopen("http://127.0.0.1:8000/__offline_health")); assert d["simulatedRestRequests"] == 2 and d["feedStarts"] == 2 and d["sharedThrottlerInstances"] == 1 and d["candidateThrottlerClass"] == "FederatedPriorityAsyncThrottler"; print(json.dumps(d,sort_keys=True))'
