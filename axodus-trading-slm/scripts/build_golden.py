"""Generate independent synthetic expectations for the local evaluator."""
import argparse
from pathlib import Path

from build_phase2_dataset import SYSTEM, dump, triage_user
from axodus_trading.prompt_templates import BIAS_SYSTEM

BASE = {"spread_bps": "5", "obi_top5": "0", "depth_1pct_usd": "125000",
        "estimated_slippage_bps": "8", "full_depth": True, "sweep_side": "BUY",
        "target_order_usd": "2500", "age_seconds": 0, "rsi_14": "50",
        "volatility_5d_pct": "3", "volume_ratio": "1"}

OPS = (
    ("clear", {}, "PASS", [], ["fixture limits"]),
    ("wide-spread", {"spread_bps": "31"}, "BLOCK", [("wide_spread", "HIGH")], ["spread_bps", "31"]),
    ("thin-depth", {"depth_1pct_usd": "2400"}, "BLOCK", [("thin_orderbook", "HIGH")], ["depth_1pct_usd", "2400"]),
    ("low-volume", {"volume_ratio": "0.15"}, "WARN", [("weak_volume", "MEDIUM")], ["volume_ratio", "0.15"]),
)

AUDITS = (
    ("At noon, the toy evaluator used the 16:00 observation to label the noon record.",
     [("look_ahead_bias", "HIGH")], ["16:00"]),
    ("The toy universe omitted every instrument that had already been removed.",
     [("survivorship_bias", "HIGH")], ["omitted"]),
    ("The fixture picked the strongest of 200 settings using its only holdout window.",
     [("overfitting_data_snooping", "HIGH")], ["200", "holdout"]),
    ("The simulator counted turnover but omitted every transaction cost.",
     [("transaction_cost_turnover_ignored", "HIGH")], ["omitted", "transaction cost"]),
    ("The fictional sample was frozen before the rule was declared, and its evaluation window is held out.",
     [], ["held out"]),
)


def rows():
    for name, overrides, status, labels, anchors in OPS:
        for replicate in range(5):
            metrics = {**BASE, **overrides, "age_seconds": replicate + 1}
            yield {"id": f"gold-{name}-{replicate}", "task_type": "operational_triage", "status": status,
                   "labels": labels, "anchors": anchors, "messages": [
                       {"role": "system", "content": SYSTEM},
                       {"role": "user", "content": triage_user(
                           "operational_triage", "Independent synthetic check for a fictional order book.", metrics)},
                   ]}
    for index, (prompt, labels, anchors) in enumerate(AUDITS):
        yield {"id": f"gold-audit-{index}", "task_type": "bias_audit", "labels": labels, "anchors": anchors,
               "messages": [{"role": "system", "content": BIAS_SYSTEM}, {"role": "user", "content": prompt}]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path)
    path = parser.parse_args().out
    path.parent.mkdir(parents=True, exist_ok=True)
    dump(path, rows())
