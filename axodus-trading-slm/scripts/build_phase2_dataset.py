#!/usr/bin/env python3
"""Build a synthetic review corpus locally. Never fetches data or trains."""
import argparse
from collections import Counter
from decimal import Decimal as D
from hashlib import sha256
import json
from pathlib import Path
import random
import sys
import unicodedata

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
from axodus_trading.microstructure import book_metrics, indicators
from axodus_trading.prompt_templates import SYSTEM, compact, messages, triage_user
from axodus_trading.risk_rules import assess

BOOK_ID = "synthetic_l2"
BANDS = [(-1, 0, 1), (-1, 1, 0), (0, 1, -1), (1, 0, -1), (1, -1, 0), (0, -1, 1)]
FAMILIES = {
    "train": ("two_sided", "one_sided", "weak_volume", "wide_spread", "thin", "sweep_exhausted",
              "walk_levels", "stale", "rsi_overbought", "future", "no_rsi", "volatile", "no_snapshot_time", "no_imbalance"),
    "eval": ("small", "ask_imbalance", "rsi_oversold", "volume_unknown", "no_depth", "no_sweep_estimate", "deep_but_far"),
}


def normalize(s):
    return " ".join(unicodedata.normalize("NFKC",s).casefold().split())


def digest(s):
    return sha256(s.encode()).hexdigest()


def filehash(p):
    with p.open("rb") as f:
        return __import__("hashlib").file_digest(f, "sha256").hexdigest()


def load_jsonl(path):
    with path.open(encoding="utf-8") as f:
        for line in f:
            yield json.loads(line)


def dump(path, rows):
    with path.open("x", encoding="utf-8") as f:
        for row in rows:
            f.write(compact(row) + "\n")


def synth(family, j):
    mode, side, split = family
    # Variations within one family are correlated and always assigned together.
    rng = random.Random(int(digest(f"{mode}:{side}:{split}:{j}")[:16],16))
    mid = D(rng.randrange(20,931))
    tick = D(rng.randrange(4,10))/10000 * mid
    qty = D(rng.randrange(210,500)) * 100/mid
    if mode == "wide_spread": tick *= 5
    if mode == "thin": qty /= 30
    coeffs = {
        "one_sided":(6,1), "ask_imbalance":(1,7), "two_sided":(2,2),
        "deep_but_far":(1,1), "small":(1,1)}
    left, right = coeffs.get(mode,(1,1))
    if mode == "deep_but_far": tick *= 4
    b = [(mid-tick*(1+i),qty*left*(i+5)/5) for i in range(8)]
    a = [(mid+tick*(1+i),qty*right*(i+5)/5) for i in range(8)]
    target = D(rng.randrange(110,1100))
    if mode == "sweep_exhausted": target *= 10000
    if mode == "walk_levels": target *= 200
    met = book_metrics(b,a,target,side,"1")
    tech = []
    p = D(rng.randrange(100,300))
    seq = BANDS[rng.randrange(len(BANDS))]
    for ix in range(21):
        delta = D(seq[ix%3])*D(rng.randrange(8,19))/10
        if mode == "rsi_overbought": delta = abs(delta) + 2
        if mode == "rsi_oversold": delta = -abs(delta) - 2
        if mode == "volatile": delta = 21 if ix%2==0 else -22
        p+=delta
        tech.append(p)
    vol = [rng.randrange(980,1220) for _ in range(21)]
    if mode == "weak_volume": vol[-1]=300
    if mode == "volume_unknown": vol[:-1]=[0]*20
    met.update(indicators(tech,vol))
    met["age_seconds"] = -1 if mode=="future" else 31+j%14 if mode=="stale" else rng.randrange(0,24)
    if mode == "no_rsi": met["rsi_14"]=None
    if mode == "no_depth": met["depth_1pct_usd"]=None
    if mode == "no_sweep_estimate": met["estimated_slippage_bps"]=None
    if mode == "no_imbalance": met["obi_top5"]=None
    if mode == "no_snapshot_time": met["age_seconds"]=None
    context = ("Synthetic quoted depth; snapshot cost estimate only, excluding fees and latency. "
               "No current price, directional forecast or permission is requested.")
    task="operational_triage"
    return messages(SYSTEM,triage_user(task,context,met),compact(assess(met,task)))


def build(out, tokenizer=None, reference_tokenizer=None):
    from tokenization import make_counter

    if (tokenizer is None) != (reference_tokenizer is None):
        raise ValueError("Supply both local tokenizers or neither.")
    counters = {} if tokenizer is None else {
        "target_tokens": make_counter(tokenizer), "reference_tokens": make_counter(reference_tokenizer),
    }
    splits = {"train": [], "eval": []}
    seen_prompts = set()
    provenance = []
    rejected = Counter()
    for split, target in (("train", 450), ("eval", 50)):
        modes = FAMILIES[split]
        for i in range(target * 4):
            group = modes[i % len(modes)]
            side = "BUY" if (i // len(modes)) % 2 == 0 else "SELL"
            row = synth((group, side, split), i)
            prompt_hash = digest(normalize(row["messages"][1]["content"]))
            counts = {name: counter(row["messages"]) for name, counter in counters.items()}
            if prompt_hash in seen_prompts or any(count > 950 for count in counts.values()):
                rejected[split] += 1
                continue
            seen_prompts.add(prompt_hash)
            splits[split].append(row)
            provenance.append({"split": split, "source": BOOK_ID, "group": group,
                               "task_type": "operational_triage", "prompt_sha256": prompt_hash,
                               "row_sha256": digest(compact(row)), **counts})
            if len(splits[split]) == target:
                break
        if len(splits[split]) != target:
            raise ValueError(f"Insufficient accepted synthetic records for {split}.")
    out.mkdir(exist_ok=False, parents=True)
    for split, rows in splits.items():
        random.Random(20261211).shuffle(rows)
        dump(out / f"axodus_trading_phase2_{split}.jsonl", rows)
    dump(out / "provenance.jsonl", provenance)
    report = {
        "release": "SYNTHETIC_REVIEW_ONLY",
        "tokenization": "LOCAL_TOKENIZERS_MEASURED" if counters else "UNMEASURED",
        "train": len(splits["train"]), "eval": len(splits["eval"]),
        "rejects": dict(rejected),
        "sha256": {p.name: filehash(p) for p in sorted(out.glob("*.jsonl"))},
    }
    (out / "build_report.json").write_text(compact(report) + "\n", encoding="utf-8")
    return report


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--tokenizer", type=Path)
    parser.add_argument("--reference-tokenizer", type=Path)
    args = parser.parse_args()
    print(compact(build(args.out, args.tokenizer, args.reference_tokenizer)))


if __name__ == "__main__":
    run()
