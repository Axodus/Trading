"""Offline bridge to the pinned Quants-Lab Microtrend implementation."""
import json
import sys
import hashlib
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
        state["microstructureSnapshots"] = row.get("microstructureSnapshots", ())
        if "jevContext" in row:
            state["jevContext"] = row["jevContext"]
        if "jevDecision" in row:
            state["jevDecision"] = row["jevDecision"]
        if "jevDecisionTemplate" in row:
            request = strategy.pending_jev_request
            if request is None:
                raise ValueError("Jev decision without pending request")
            if row["jevDecisionTemplate"] != "CONTINUATION":
                raise ValueError("unsupported DEV Jev fixture")
            state["jevDecision"] = {
                "schema_version": "v1", "decision_id": f"decision:{request['candidate_trigger_id']}",
                **{key: request[key] for key in ("run_id", "cell_id", "candidate_trigger_id",
                    "correlation_id", "strategy_id", "strategy_revision")},
                "decision": "SIGNAL_QUALIFIED", "action": "ENTRY", "side": request["side"],
                "reason_codes": ["MICROTREND_CONTINUATION"],
                "decided_at_ms": int(close_at.timestamp() * 1000),
            }
        decision = strategy.decide(state, Decimal(str(row.get("positionQuantity", "0"))))
        decisions.append({"action": decision.action, "side": decision.side,
                          "quantity": str(decision.quantity), "id": decision.decision_id,
                          "closedAt": row["closedAt"], "state": strategy.state.value,
                          "jevResult": strategy.last_jev_result.value if strategy.last_jev_result else None,
                          "pendingJev": strategy.pending_jev_request})
    config_hash = hashlib.sha256(json.dumps(payload["config"], sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    json.dump({"strategyId": "trend.microtrend.scalper", "revision": "microtrend-v3",
               "sourceHash": source_hash(), "decisions": decisions,
               "configHash": config_hash, "candles": payload["candles"],
               "finalState": strategy.state.value}, sys.stdout, separators=(",", ":"))


if __name__ == "__main__":
    main()
