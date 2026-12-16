"""Offline checks for the pinned Microtrend bridge and candle boundary."""
import io
import json
import sys
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
from decimal import Decimal

from core.quant_strategies.microtrend import MicrotrendConfig, MicrotrendScalperStrategy
from microtrend_source import main


CONFIG = {
    "ma_flat_epsilon_bps": "0.5", "ema9_entry_proximity_bps": "1500.0",
    "ema21_entry_proximity_bps": "8.0", "ema21_pullback_proximity_bps": "10.0",
    "wma50_pullback_proximity_bps": "15.0", "quantity_or_notional": "1.0",
    "holding_period_ms": 1000, "jev_observation_window_ms": 60000,
    "jev_min_observations": 3, "jev_min_persistence_ratio": "0.6",
    "jev_aggression_threshold": "0.2", "jev_ofi_threshold": "0.1",
}


def fixture():
    base = datetime(2026, 9, 30, tzinfo=timezone.utc)
    closes = ["100.0"] * 50 + ["105.0", "112.0", "120.0", "121.0"]
    return {"config": CONFIG, "candles": [
        {"closedAt": (base + timedelta(minutes=i)).isoformat().replace("+00:00", "Z"),
         "close": price, "closed": True, "timeframe": "1m"}
        for i, price in enumerate(closes)
    ]}


def bridge(payload):
    old_stdin = sys.stdin
    output = io.StringIO()
    try:
        sys.stdin = io.StringIO(json.dumps(payload))
        with redirect_stdout(output):
            main()
    finally:
        sys.stdin = old_stdin
    return json.loads(output.getvalue())


class BridgeTest(unittest.TestCase):
    def test_exact_python_decisions(self):
        payload = fixture()
        actual = bridge(payload)
        strategy = MicrotrendScalperStrategy(MicrotrendConfig(**CONFIG))
        expected = []
        for candle in payload["candles"]:
            state = {"marketTime": candle["closedAt"], "marketPrice": candle["close"],
                     "candleClosed": candle["closed"], "timeframe": candle["timeframe"]}
            expected.append(strategy.decide(state, Decimal("0")).action)
        self.assertEqual([row["action"] for row in actual["decisions"]], expected)
        self.assertEqual(actual["decisions"][-1]["action"], "ENTER")

    def test_noncontiguous_close_rejected(self):
        payload = fixture()
        payload["candles"][-1]["closedAt"] = "2026-09-30T00:55:00Z"
        with self.assertRaisesRegex(ValueError, "noncontiguous"):
            bridge(payload)

    def test_open_or_wrong_timeframe_cannot_enter(self):
        for change in ({"closed": False}, {"timeframe": "5m"}):
            payload = fixture()
            payload["candles"][-1].update(change)
            self.assertEqual(bridge(payload)["decisions"][-1]["action"], "NO_ACTION")


if __name__ == "__main__":
    unittest.main()
