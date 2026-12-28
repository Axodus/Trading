import json
import pytest
from build_phase2_dataset import ROOT, build, digest, dump, normalize, load_jsonl, compact
from build_golden import rows
from validate_dataset import check
from evaluate_ollama import strict_loads, score
from axodus_trading.risk_rules import assess

def test_strict_json_rejects_reordered_duplicate_nonfinite():
    for bad in ('{"a":1,"a":2}','{"a":NaN}'):
        with pytest.raises(ValueError):
            strict_loads(bad)
    schema=json.loads((ROOT/"schemas/trading_subagent_output.json").read_text())["oneOf"][0]
    g = next(rows())
    valid=assess(json.loads(g["messages"][1]["content"])["metrics"])
    assert all(score(g,compact(valid),schema).values())
    x=valid.pop("evidence");valid["evidence"]=x
    with pytest.raises(ValueError):
        score(g,compact(valid),schema)

def test_disjoint_and_balanced_corpus(tmp_path):
    p = tmp_path / "corpus"
    first = build(p)
    second = build(tmp_path / "replay")
    assert first == second
    assert first["tokenization"] == "UNMEASURED"
    golden = tmp_path / "golden.jsonl"
    dump(golden, rows())
    check(p, golden=golden)
    tr,ev=[list(load_jsonl(p/f"axodus_trading_phase2_{n}.jsonl")) for n in ("train","eval")]
    prompts=lambda rows:[digest(normalize(r["messages"][1]["content"])) for r in rows]
    t,e=prompts(tr),prompts(ev)
    assert len(set(t+e))==len(t)+len(e)
    for sp,arr in zip(("train","eval"),(tr,ev)):
        ans=[json.loads(i["messages"][2]["content"]) for i in arr if i["messages"][2]["content"].startswith("{")]
        statuses={v.get("risk_gate_status") for v in ans}
        assert {"PASS","WARN","BLOCK"} <= statuses, (sp,statuses)

def test_branch_schema_is_valid():
    from jsonschema import Draft202012Validator
    Draft202012Validator.check_schema(json.loads((ROOT/"schemas/trading_subagent_output.json").read_text()))

def test_independent_operational_expectations():
    schema = json.loads((ROOT / "schemas/trading_subagent_output.json").read_text())["oneOf"][0]
    for case in rows():
        if case["task_type"] == "operational_triage":
            answer = assess(json.loads(case["messages"][1]["content"])["metrics"])
            assert all(score(case, compact(answer), schema).values()), case["id"]
