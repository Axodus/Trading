#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../../.." && pwd)"
proof_dir="$repo_root/trading-core/services/trading-core/dev/microtrend-paper"
temp_dir="$(mktemp -d)"
trap 'rm -rf "$temp_dir"' EXIT

python3 -B - "$temp_dir/input.json" <<'PY'
import json
import sys
from datetime import datetime, timedelta, timezone

base = datetime(2026, 9, 30, tzinfo=timezone.utc)
prices = ["100.0"] * 50 + ["105.0", "112.0", "120.0", "121.0"]
candles = [{"closedAt": (base + timedelta(minutes=i)).isoformat().replace("+00:00", "Z"),
            "close": price, "closed": True, "timeframe": "1m"}
           for i, price in enumerate(prices)]
config = {
    "ma_flat_epsilon_bps": "0.5", "ema9_entry_proximity_bps": "1500.0",
    "ema21_entry_proximity_bps": "8.0", "ema21_pullback_proximity_bps": "10.0",
    "wma50_pullback_proximity_bps": "15.0", "quantity_or_notional": "1.0",
    "holding_period_ms": 1000, "jev_observation_window_ms": 60000,
    "jev_min_observations": 3, "jev_min_persistence_ratio": "0.6",
    "jev_aggression_threshold": "0.2", "jev_ofi_threshold": "0.1",
}
with open(sys.argv[1], "w", encoding="utf-8") as output:
    json.dump({"config": config, "candles": candles}, output)
PY

PYTHONPATH="$repo_root/quants-lab" PYTHONDONTWRITEBYTECODE=1 \
  python3 -B "$proof_dir/microtrend_source.py" < "$temp_dir/input.json" > "$temp_dir/decisions.json"

python3 -B - "$temp_dir/decisions.json" <<'PY'
import json
import sys
rows = json.load(open(sys.argv[1], encoding="utf-8"))["decisions"]
assert len(rows) == 54
assert all(row["action"] == "NO_ACTION" for row in rows[:53])
assert rows[53]["action"] == "ENTER" and rows[53]["side"] == "BUY"
PY

docker run --rm --network none --read-only --tmpfs /tmp \
  --mount "type=bind,src=$proof_dir/paper-core.mjs,dst=/proof/paper-core.mjs,readonly" \
  --mount "type=bind,src=$temp_dir/decisions.json,dst=/proof/decisions.json,readonly" \
  --entrypoint node axodus-core-dev-core:latest \
  /proof/paper-core.mjs /proof/decisions.json \
  /app/dist/services/trading-core/trading-core/services/trading-core/src/index.js
