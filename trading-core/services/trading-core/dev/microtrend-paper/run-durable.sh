#!/usr/bin/env bash
set -euo pipefail
scenario="${1:-entry}"
case "$scenario" in entry|jev) ;; *) echo 'scenario must be entry or jev' >&2; exit 2 ;; esac

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../../.." && pwd)"
proof_dir="$repo_root/trading-core/services/trading-core/dev/microtrend-paper"
scratch="$(mktemp -d)"
suffix="$$-$RANDOM"
network="microtrend-paper-$suffix"
db="microtrend-pg-$suffix"
cleanup() {
  docker rm -f "$db" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  rm -rf "$scratch"
}
trap cleanup EXIT

python3 -B - "$scratch/inputs.json" "$scenario" <<'PY'
import json
import sys
from datetime import datetime, timedelta, timezone

base = datetime(2026, 9, 30, tzinfo=timezone.utc)
scenario = sys.argv[2]
prices = (["100.0"] * 50 + ["105.0", "112.0", "120.0", "121.0", "122.0"]
          if scenario == "entry" else
          ["100"] * 50 + ["105", "112", "120", "100", "100", "106", "100", "101"])
candles = []
for i, price in enumerate(prices):
    row = {
        "closedAt": (base + timedelta(minutes=i)).isoformat().replace("+00:00", "Z"),
        "close": price, "closed": True, "timeframe": "1m",
        "positionQuantity": "1.0" if scenario == "entry" and i == 54 else "0",
    }
    if scenario == "jev" and i == 56:
        row["jevContext"] = {"run_id": "run:microtrend", "cell_id": "cell:microtrend",
            "symbol": "BTCUSDT", "venue": "Binance USD-M Futures", "market_type": "USD-M Futures",
            "deployment_candidate_id": "deployment:microtrend", "correlation_id": "correlation:microtrend"}
        row["microstructureSnapshots"] = [
            {"timestamp": int((base + timedelta(minutes=i)).timestamp() * 1000) - offset * 1000,
             "book_validity": "VALID", "microprice_valid": True,
             "signed_queue_imbalance_L1": "0.5", "normalized_OFI_L5": "0.5",
             "normalized_weighted_pressure": "0.5", "aggression_imbalance": "0.5",
             "signed_volume_velocity": "0.5", "buy_absorption_score": "0.1",
             "sell_absorption_score": "0", "buy_sweep_score": "0.2", "sell_sweep_score": "0"}
            for offset in (2, 1, 0)]
    if scenario == "jev" and i == 57:
        row["jevDecisionTemplate"] = "CONTINUATION"
    candles.append(row)
config = {
    "ma_flat_epsilon_bps": "0.5", "ema9_entry_proximity_bps": "1500.0" if scenario == "entry" else "0.1",
    "ema21_entry_proximity_bps": "8.0" if scenario == "entry" else "0.1",
    "ema21_pullback_proximity_bps": "10.0" if scenario == "entry" else "200",
    "wma50_pullback_proximity_bps": "15.0" if scenario == "entry" else "200",
    "quantity_or_notional": "1.0",
    "holding_period_ms": 1000, "jev_observation_window_ms": 60000,
    "jev_min_observations": 3, "jev_min_persistence_ratio": "0.6",
    "jev_aggression_threshold": "0.2", "jev_ofi_threshold": "0.1",
}
with open(sys.argv[1], "w", encoding="utf-8") as output:
    json.dump({"config": config, "candles": candles}, output)
PY

PYTHONPATH="$repo_root/quants-lab" PYTHONDONTWRITEBYTECODE=1 \
  python3 -B "$proof_dir/microtrend_source.py" < "$scratch/inputs.json" > "$scratch/bundle.json"
python3 -B - "$scratch/bundle.json" "$scenario" <<'PY'
import json
import sys
path, scenario = sys.argv[1:]
bundle = json.load(open(path, encoding="utf-8"))
bundle["scenario"] = scenario
bundle["replayBoundary"] = 54 if scenario == "entry" else 57
expected = 53 if scenario == "entry" else 57
assert bundle["decisions"][expected]["action"] == "ENTER"
if scenario == "jev":
    assert bundle["decisions"][56]["state"] == "JEV_CONFIRMATION_LONG"
    assert bundle["decisions"][57]["jevResult"] == "CONTINUATION"
with open(path, "w", encoding="utf-8") as output:
    json.dump(bundle, output)
PY

docker network create --internal "$network" >/dev/null
docker run -d --name "$db" --network "$network" --network-alias microtrend-pg \
  --tmpfs /var/lib/postgresql/data:rw,noexec,nosuid,size=128m \
  -e POSTGRES_USER=paper -e POSTGRES_PASSWORD=paper-local -e POSTGRES_DB=paper \
  postgres:16-alpine >/dev/null
for _ in $(seq 1 50); do
  if [ "$(docker exec "$db" psql -U paper -d paper -Atqc 'SELECT 1' 2>/dev/null || true)" = 1 ]; then break; fi
  sleep 0.1
done
if [ "$(docker exec "$db" psql -U paper -d paper -Atqc 'SELECT 1' 2>/dev/null || true)" != 1 ]; then
  docker logs "$db" >&2
  exit 1
fi

run_phase() {
  docker run --rm --network "$network" --read-only --tmpfs /tmp \
    --mount "type=bind,src=$proof_dir/durable-core.mjs,dst=/proof/durable-core.mjs,readonly" \
    --mount "type=bind,src=$scratch/bundle.json,dst=/proof/bundle.json,readonly" \
    --entrypoint node axodus-core-dev-core:latest \
    /proof/durable-core.mjs /proof/bundle.json "$1"
}
boundary=54
total=55
if [ "$scenario" = jev ]; then boundary=57; total=58; fi
run_phase "$boundary"
run_phase "$total"
run_phase "$total"
