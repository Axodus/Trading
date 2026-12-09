"""DEV-only identity wrapper around the pinned, unchanged EMA 9/21 research adapter."""
import hashlib
import json
import sys
from datetime import datetime, timedelta
from decimal import Decimal

from core.quant_optimization.ema import EMAPullbackResearchAdapter, get_search_space, source_hash

EXPECTED_SOURCE_HASH = "27b1f6e79019bec1f5c3ca592a1cd02216ae8f83c03ad93502b6f25bd4690768"
CONFIG = {
    "ema_fast": 9, "ema_slow": 21, "pullback_tolerance_bps": "2",
    "take_profit_bps": "15", "stop_loss_bps": "10", "cooldown_bars": 7,
}


def main():
    if source_hash() != EXPECTED_SOURCE_HASH:
        raise SystemExit("EMA_SOURCE_MISMATCH")
    config = get_search_space().validate(CONFIG)
    payload = json.load(sys.stdin)
    candles = payload["candles"]
    if len(candles) < 23:
        raise ValueError("EMA fixture requires at least 23 closes")
    strategy = EMAPullbackResearchAdapter(config, "100", "1", len(candles))
    decisions = []
    last = None
    for row in candles:
        close_at = datetime.fromisoformat(row["closedAt"].replace("Z", "+00:00"))
        if close_at.tzinfo is None or close_at.second or close_at.microsecond:
            raise ValueError("invalid 1m close")
        if last is not None and close_at - last != timedelta(minutes=1):
            raise ValueError("noncontiguous 1m closes")
        if row.get("closed") is not True or row.get("timeframe") != "1m":
            raise ValueError("EMA requires closed 1m candle")
        last = close_at
        state = {"marketPrice": row["close"], "low": row["low"], "high": row["high"]}
        decision = strategy.decide(state, Decimal(str(row.get("positionQuantity", "0"))))
        decisions.append({"action": decision.action, "side": decision.side,
                          "quantity": str(decision.quantity), "id": decision.decision_id,
                          "closedAt": row["closedAt"]})
    config_hash = hashlib.sha256(json.dumps(CONFIG, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    json.dump({"strategyId": "trend.ema.9x21.pullback.scalper.dev", "revision": "ema-9x21-dev-v1",
               "sourceHash": source_hash(), "sourceStrategyId": "trend.ema.5x9.pullback.scalper",
               "sourceRevision": "ema-5x9-v2", "configHash": config_hash,
               "decisions": decisions, "candles": candles}, sys.stdout, separators=(",", ":"))


if __name__ == "__main__":
    main()
