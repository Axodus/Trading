"""Provisional fixture policy; status PASS never grants authority."""
from .microstructure import dec

THRESHOLDS = {"spread_bps": 15, "depth_1pct_usd": 50000, "estimated_slippage_bps": 25,
              "obi_top5_abs": "0.65", "rsi_hi": 70, "rsi_lo": 30,
              "volume_ratio": "0.5", "max_age_seconds": 30, "volatility_5d_pct": 8}
CLOSED = "CLOSED_NON_PRODUCTION"
SEVERITY = {"LOW": 0, "MEDIUM": 1, "HIGH": 2}


def assess(metrics, task="operational_triage"):
    f = []
    why = []
    t = THRESHOLDS

    def flag(name, severity, phrase):
        f.append({"flag": name, "severity": severity})
        why.append(phrase)

    def measure(k, op, thresh, name, severity):
        x = metrics.get(k)
        if x is None:
            flag("missing_" + k, "HIGH", f"{k} is unavailable")
        else:
            value = dec(x)
            if (value > dec(thresh)) if op == ">" else (value < dec(thresh)):
                flag(name, severity, f"{k} {x} {op} {thresh}")

    if task == "operational_triage":
        age = metrics.get("age_seconds")
        if age is None or dec(age) < 0 or dec(age) > t["max_age_seconds"]:
            flag("unusable_snapshot_time", "HIGH", f"Snapshot age {age} s is outside 0–30 s")
        measure("spread_bps", ">", t["spread_bps"], "wide_spread", "HIGH")
        measure("depth_1pct_usd", "<", t["depth_1pct_usd"], "thin_orderbook", "HIGH")
        if metrics.get("full_depth") is False:
            flag("insufficient_sweep_depth", "HIGH", "The hypothetical sweep cannot be completed")
        else:
            measure("estimated_slippage_bps", ">", t["estimated_slippage_bps"], "high_slippage", "HIGH")
        imbalance = metrics.get("obi_top5")
        if imbalance is None:
            flag("missing_obi_top5", "HIGH", "obi_top5 is unavailable")
        elif abs(dec(imbalance)) > dec(t["obi_top5_abs"]):
            flag("concentrated_book", "MEDIUM", f"|obi_top5| exceeds {t['obi_top5_abs']} ({imbalance})")
    if task in {"operational_triage", "market_context"}:
        rsi = metrics.get("rsi_14")
        if rsi is None:
            flag("missing_rsi_14", "HIGH", "rsi_14 is unavailable")
        elif dec(rsi) > t["rsi_hi"]:
            flag("overbought_momentum", "LOW", f"rsi_14 {rsi} > 70")
        elif dec(rsi) < t["rsi_lo"]:
            flag("oversold_momentum", "LOW", f"rsi_14 {rsi} < 30")
        measure("volume_ratio", "<", t["volume_ratio"], "weak_volume", "MEDIUM")
        measure("volatility_5d_pct", ">", t["volatility_5d_pct"], "elevated_volatility", "MEDIUM")

    severity = max((SEVERITY[x["severity"]] for x in f), default=-1)
    status = "BLOCK" if severity == 2 else "WARN" if severity >= 0 else "PASS"
    return {"task_type": task, "execution_gate": CLOSED,
            "evidence": "; ".join(why) + "." if why else "All supplied checks meet the stated fixture limits.",
            "detected_flags": f,
            "operational_assessment": {"regime": ("restricted" if status == "BLOCK" else "caution" if status == "WARN"
                                                  else "clear_for_review"),
                                       "suggested_order_type": "NONE",
                                       "size_adjustment": "ZERO" if status == "BLOCK" else "NOT_APPLICABLE"},
            "risk_gate_status": status}
