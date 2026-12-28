import json

from .risk_rules import THRESHOLDS

SYSTEM = ("You are a read-only Axodus Trading analyst. Use only the supplied precomputed evidence and fixture limits. "
          "Do not predict prices or recommend trades, orders, size, leverage, stops, or targets. Write one strict "
          "JSON object in this order: task_type, execution_gate, evidence, detected_flags, operational_assessment, "
          "risk_gate_status. Use CLOSED_NON_PRODUCTION. HIGH means BLOCK, any non-HIGH flag means WARN, no flags means "
          "PASS. PASS is advisory only. Use regimes restricted, caution, clear_for_review respectively. "
          "Use suggested_order_type NONE. Use size_adjustment ZERO for BLOCK and NOT_APPLICABLE otherwise.")
def compact(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def triage_user(task, context, metrics):
    limits = THRESHOLDS if task == "operational_triage" else {
        k: THRESHOLDS[k] for k in ("rsi_hi", "rsi_lo", "volume_ratio", "volatility_5d_pct")}
    return compact({"task_type": task, "context": context, "metrics": metrics, "limits": limits})


def messages(system, user, answer):
    return {"messages": [{"role": role, "content": string}
                         for role, string in zip(("system", "user", "assistant"), (system, user, answer))]}

BIAS_SYSTEM=("Audit only the supplied claim and do not infer unstated failures or profitability. Output strict JSON "
             "with task_type bias_audit, execution_gate CLOSED_NON_PRODUCTION, evidence (quote supporting phrases), "
             "then detected_flaws [{flaw,severity}]. Allowed labels: survivorship_bias, look_ahead_bias, storytelling_bias, "
             "overfitting_data_snooping, transaction_cost_turnover_ignored, outlier_mishandling, short_availability_cost. "
             "Narrative rationalization is MEDIUM; all other listed explicit biases are HIGH. No detected flaws is [].")
