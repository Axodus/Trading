import json
import pytest
from axodus_trading.risk_rules import assess
from build_golden import rows

@pytest.mark.parametrize("case",[g for g in rows() if g["task_type"]!="bias_audit"],ids=lambda g:g["id"])
def test_manual_golden_operator_cases(case):
    met=json.loads(case["messages"][1]["content"])["metrics"]
    got=assess(met,case["task_type"])
    assert got["risk_gate_status"]==case["status"]
    assert sorted((x["flag"],x["severity"]) for x in got["detected_flags"])==sorted(map(tuple,case["labels"]))
    assert got["execution_gate"]=="CLOSED_NON_PRODUCTION"
    assert got["operational_assessment"]["suggested_order_type"]=="NONE"
    if case["status"]=="BLOCK":
        assert got["operational_assessment"]["size_adjustment"]=="ZERO"
    assert all(t.casefold() in got["evidence"].casefold() for t in case["anchors"])

def test_all_missing_fail_closed():
    assert assess({})["risk_gate_status"]=="BLOCK"
