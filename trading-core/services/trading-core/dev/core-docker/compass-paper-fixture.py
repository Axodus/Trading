"""Build the existing Microtrend paper fixture with its real strategy adapter."""
import json
import os
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

root = Path(__file__).resolve().parents[5]
bridge = Path(__file__).resolve().parent.parent / "microtrend-paper/microtrend_source.py"
base = datetime(2026, 9, 30, tzinfo=timezone.utc)
prices = ["100.0"] * 50 + ["105.0", "112.0", "120.0", "121.0", "122.0", "123.0", "124.0"]
candles = [
    {"closedAt": (base + timedelta(minutes=i)).isoformat().replace("+00:00", "Z"),
     "close": price, "closed": True, "timeframe": "1m", "positionQuantity": "0"}
    for i, price in enumerate(prices)
]
config = {
    "ma_flat_epsilon_bps": "0.5", "ema9_entry_proximity_bps": "1500.0",
    "ema21_entry_proximity_bps": "8.0", "ema21_pullback_proximity_bps": "10.0",
    "wma50_pullback_proximity_bps": "15.0", "quantity_or_notional": "1.0",
    "holding_period_ms": 1000, "jev_observation_window_ms": 60000,
    "jev_min_observations": 3, "jev_min_persistence_ratio": "0.6",
    "jev_aggression_threshold": "0.2", "jev_ofi_threshold": "0.1",
}


def decide():
    result = subprocess.run([sys.executable, "-B", str(bridge)],
                            input=json.dumps({"config": config, "candles": candles}),
                            env=dict(os.environ, PYTHONPATH=str(root / "quants-lab")),
                            text=True, capture_output=True, check=True)
    return json.loads(result.stdout)


initial = decide()
entry = next(i for i, decision in enumerate(initial["decisions"]) if decision["action"] == "ENTER")
candles[entry + 1]["positionQuantity"] = "1.0"
candles[entry + 2]["positionQuantity"] = "1.0"
json.dump(decide(), sys.stdout, separators=(",", ":"))
