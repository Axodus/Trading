#!/usr/bin/env bash
set -euo pipefail
scenario="${1:-microtrend}"
case "$scenario" in microtrend|ema) ;; *) echo 'scenario must be microtrend or ema' >&2; exit 2 ;; esac
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../../.." && pwd)"
proof_dir="$repo_root/trading-core/services/trading-core/dev/microtrend-paper"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT

if [ "$scenario" = microtrend ]; then
  PYTHONPATH="$repo_root/quants-lab:$proof_dir" PYTHONDONTWRITEBYTECODE=1 python3 -B - "$scratch/input.json" <<'PY'
import json,sys
from datetime import datetime,timedelta,timezone
base=datetime(2026,9,30,tzinfo=timezone.utc)
prices=["100.0"]*50+["105.0","112.0","120.0","121.0","122.0"]
candles=[{"closedAt":(base+timedelta(minutes=i)).isoformat().replace("+00:00","Z"),"close":p,"closed":True,"timeframe":"1m","positionQuantity":"1.0" if i==54 else "0"} for i,p in enumerate(prices)]
config={"ma_flat_epsilon_bps":"0.5","ema9_entry_proximity_bps":"1500.0","ema21_entry_proximity_bps":"8.0","ema21_pullback_proximity_bps":"10.0","wma50_pullback_proximity_bps":"15.0","quantity_or_notional":"1.0","holding_period_ms":1000,"jev_observation_window_ms":60000,"jev_min_observations":3,"jev_min_persistence_ratio":"0.6","jev_aggression_threshold":"0.2","jev_ofi_threshold":"0.1"}
json.dump({"config":config,"candles":candles},open(sys.argv[1],"w"))
PY
  PYTHONPATH="$repo_root/quants-lab" PYTHONDONTWRITEBYTECODE=1 python3 -B "$proof_dir/microtrend_source.py" < "$scratch/input.json" > "$scratch/bundle.json"
  python3 -B - "$scratch/bundle.json" <<'PY'
import json,sys
p=sys.argv[1]; x=json.load(open(p)); x.update(scenario="entry",replayBoundary=54); json.dump(x,open(p,"w"))
PY
else
  PYTHONPATH="$repo_root/quants-lab" PYTHONDONTWRITEBYTECODE=1 python3 -B - "$scratch/input.json" <<'PY'
import json,sys
from datetime import datetime,timedelta,timezone
base=datetime(2026,9,30,tzinfo=timezone.utc); prices=["100"]*22+["101","102","103","104","105"]
candles=[{"closedAt":(base+timedelta(minutes=i)).isoformat().replace("+00:00","Z"),"close":p,"low":"99","high":"102","closed":True,"timeframe":"1m"} for i,p in enumerate(prices)]
json.dump({"candles":candles},open(sys.argv[1],"w"))
PY
  PYTHONPATH="$repo_root/quants-lab" PYTHONDONTWRITEBYTECODE=1 python3 -B "$proof_dir/ema_source.py" < "$scratch/input.json" > "$scratch/bundle.json"
fi

compose=(docker compose -p axodus-core-strategy-paper -f "$repo_root/docker-compose.core-dev.yml")
"${compose[@]}" up -d --build --wait
cat "$scratch/bundle.json" | "${compose[@]}" exec -T core node scripts/core-dev-strategy-paper.mjs
