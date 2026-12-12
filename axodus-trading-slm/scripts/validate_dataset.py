#!/usr/bin/env python3
import argparse
from collections import Counter
from pathlib import Path

from build_phase2_dataset import ROOT, BOOK_ID, FAMILIES, compact, digest, normalize, load_jsonl, filehash
from tokenization import make_counter
from evaluate_ollama import strict_loads, contract

SCHEMA = ROOT/"schemas/trading_subagent_output.json"


def check(out, tokenizer=None, ref_tokenizer=None, golden=None):
    if not __debug__:
        raise RuntimeError("Dataset validation requires Python assertions to be enabled.")
    from jsonschema import Draft202012Validator
    validator=Draft202012Validator(strict_loads(SCHEMA.read_text()))
    report=strict_loads((out/"build_report.json").read_text())
    facts=list(load_jsonl(out/"provenance.jsonl"))
    index={(x["split"],x["row_sha256"]):x for x in facts}
    assert len(index)==len(facts)
    counts=Counter()
    assert report["release"] == "SYNTHETIC_REVIEW_ONLY"
    if (tokenizer is None) != (ref_tokenizer is None):
        raise ValueError("Supply both local tokenizers or neither.")
    counters = [] if tokenizer is None else [make_counter(tokenizer), make_counter(ref_tokenizer)]
    assert report["tokenization"] == ("LOCAL_TOKENIZERS_MEASURED" if counters else "UNMEASURED")
    prompts=set()
    groups={}
    allrows=set()
    rv={}
    for sn in ("train","eval"):
        fn=out/f"axodus_trading_phase2_{sn}.jsonl"
        assert filehash(fn)==report["sha256"][fn.name]
        count=0
        for line in fn.read_text().splitlines():
            row=strict_loads(line)
            assert list(row)==["messages"]
            m=row["messages"]
            assert [q["role"] for q in m]==["system","user","assistant"] and all(
                isinstance(q["content"],str) and q["content"] for q in m)
            k=digest(compact(row)); prompt=digest(normalize(m[1]["content"]))
            assert k not in allrows and prompt not in prompts
            allrows.add(k);prompts.add(prompt)
            receipt=index[sn,k]; count+=1
            assert receipt["prompt_sha256"]==prompt
            group=(receipt["source"],receipt["group"])
            assert groups.setdefault(group,sn)==sn
            assert receipt["source"] == BOOK_ID and receipt["group"] in FAMILIES[sn]
            if counters:
                now = [fn(m) for fn in counters]
                assert max(now) <= 950 and now == [receipt["target_tokens"], receipt["reference_tokens"]]
            else:
                assert "target_tokens" not in receipt and "reference_tokens" not in receipt
            assert receipt["task_type"] == "operational_triage"
            ans = strict_loads(m[2]["content"])
            validator.validate(ans)
            contract(ans)
            from axodus_trading.risk_rules import assess
            assert ans == assess(strict_loads(m[1]["content"])["metrics"])
            counts[sn,receipt["source"]]+=1
        rv[sn]=count
        assert count==report[sn]
    assert len(allrows)==len(index)
    assert filehash(out/"provenance.jsonl")==report["sha256"]["provenance.jsonl"]
    assert rv == {"train": 450, "eval": 50}
    if golden is not None:
        cases = list(load_jsonl(golden))
        assert len(cases) == len({q["id"] for q in cases}) == 25
        assert not prompts & {digest(normalize(q["messages"][1]["content"])) for q in cases}
        assert all([m["role"] for m in case["messages"]] == ["system", "user"] for case in cases)
    print(f"PASS: {rv}; no exact row, normalized prompt or family overlap; tokenization={report['tokenization']}.")


if __name__ == "__main__":
    a = argparse.ArgumentParser(description="Validate the synthetic review corpus.")
    a.add_argument("--out", required=True, type=Path)
    a.add_argument("--tokenizer", type=Path)
    a.add_argument("--reference-tokenizer", type=Path)
    a.add_argument("--golden", type=Path)
    x = a.parse_args()
    check(x.out, x.tokenizer, x.reference_tokenizer, x.golden)
