"""Offline bridge to the pinned Quants-Lab Microtrend implementation."""
import json
import sys
from datetime import datetime, timedelta
from decimal import Decimal

from core.quant_strategies.microtrend import MicrotrendConfig, MicrotrendScalperStrategy, source_hash

EXPECTED_SOURCE_HASH = "dc6e398865a942500c55393d099a61f5ed5b1eee0ad3bfbe4c515edb92e5a034"


def main():
    if source_hash() != EXPECTED_SOURCE_HASH:
        raise SystemExit("MICROTREND_SOURCE_MISMATCH")
    payload = json.load(sys.stdin)
    config = MicrotrendConfig(**payload["config"])
    strategy = MicrotrendScalperStrategy(config)
    decisions = []
    last = None
    for row in payload["candles"]:
        close_at = datetime.fromisoformat(row["closedAt"].replace("Z", "+00:00"))
        if close_at.tzinfo is None or close_at.second or close_at.microsecond:
            raise ValueError("invalid 1m close")
        if last is not None and close_at - last != timedelta(minutes=1):
            raise ValueError("noncontiguous 1m closes")
        last = close_at
        state = {
            "marketStateId": f"fixture:{row['closedAt']}",
            "marketTime": row["closedAt"],
            "observedAt": row["closedAt"],
            "validityContext": "historical",
            "marketPrice": row["close"],
            "candleClosed": row["closed"],
            "timeframe": row["timeframe"],
            "microstructureSnapshots": (),
        }
        decision = strategy.decide(state, Decimal("0"))
        decisions.append({"action": decision.action, "side": decision.side,
                          "quantity": str(decision.quantity), "id": decision.decision_id,
                          "closedAt": row["closedAt"]})
    json.dump({"strategyId": "trend.microtrend.scalper", "revision": "microtrend-v3",
               "sourceHash": source_hash(), "decisions": decisions,
               "finalState": strategy.state.value}, sys.stdout, separators=(",", ":"))


if __name__ == "__main__":
    main()
