"""Parity and input-boundary checks for the pinned 9/21 research adapter."""
import io
import json
import sys
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
from decimal import Decimal

from core.quant_optimization.ema import EMAPullbackResearchAdapter, get_search_space, source_hash
from ema_source import CONFIG, EXPECTED_SOURCE_HASH, main


def fixture():
    base = datetime(2026, 9, 30, tzinfo=timezone.utc)
    prices = ["100"] * 22 + ["101", "102", "103", "104", "105"]
    return {"candles": [
        {"closedAt": (base + timedelta(minutes=i)).isoformat().replace("+00:00", "Z"),
         "close": price, "low": "99", "high": "102", "closed": True, "timeframe": "1m"}
        for i, price in enumerate(prices)
    ]}


def bridge(payload):
    old = sys.stdin
    output = io.StringIO()
    try:
        sys.stdin = io.StringIO(json.dumps(payload))
        with redirect_stdout(output):
            main()
    finally:
        sys.stdin = old
    return json.loads(output.getvalue())


class EmaBridgeTest(unittest.TestCase):
    def test_pinned_source_and_python_parity(self):
        self.assertEqual(source_hash(), EXPECTED_SOURCE_HASH)
        payload = fixture()
        actual = bridge(payload)
        strategy = EMAPullbackResearchAdapter(get_search_space().validate(CONFIG), "100", "1", len(payload["candles"]))
        expected = [strategy.decide({"marketPrice": row["close"], "low": row["low"],
                                     "high": row["high"]}, Decimal("0")).action
                    for row in payload["candles"]]
        self.assertEqual([row["action"] for row in actual["decisions"]], expected)
        self.assertEqual(expected[22], "ENTER")
        self.assertEqual(actual["strategyId"], "trend.ema.9x21.pullback.scalper.dev")
        self.assertEqual(actual["sourceStrategyId"], "trend.ema.5x9.pullback.scalper")

    def test_open_and_noncontiguous_rejected(self):
        for change in ({"closed": False}, {"timeframe": "5m"},
                       {"closedAt": "2026-09-30T00:24:00Z"}):
            payload = fixture()
            payload["candles"][-1].update(change)
            with self.assertRaises(ValueError):
                bridge(payload)


if __name__ == "__main__":
    unittest.main()
