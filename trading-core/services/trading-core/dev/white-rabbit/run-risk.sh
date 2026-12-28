#!/bin/sh
set -eu
cd "$(dirname "$0")"
exec docker run --pull never --rm --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --user 65534:65534 --tmpfs /tmp:rw,noexec,nosuid,size=32m \
  --mount "type=bind,src=$(realpath ../../../../../ema_strategy_dev/data/BTCUSDT_1m_20260623_20260706.json),dst=/input.json,readonly" \
  --mount "type=bind,src=$PWD,dst=/proof,readonly" --workdir /proof --entrypoint node \
  sha256:25ec4ba449f5718c0f01bcbc17f506ce9e595b9a84f854662ee1753d635ac5ac \
  risk-proof.mjs
