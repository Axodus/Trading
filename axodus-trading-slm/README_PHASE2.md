# Axodus Trading SLM Phase 2 source package

Draft prototype for offline, non-production review. This public edition contains
source, schema, configuration templates and tests. The builder creates 500
original synthetic order-book triage examples using deterministic Python
calculations, with 450 train rows and 50 eval rows. The validator checks the
schema, evidence ordering, closed execution gate, group separation and exact
row and normalized prompt hashes. The held-out generator produces 25 separate
synthetic canaries for triage and audit, without reference answers in the prompts.
These examples provide engineering coverage. They establish neither market
performance nor Phase 1 retention.

From this directory, in a Python environment with the dependencies in
`requirements-validation.txt` available, use a fresh output path:

```bash
python -B scripts/build_phase2_dataset.py --out data/processed
python -B scripts/build_golden.py --out evals/golden_set_trading.jsonl
python -B scripts/validate_dataset.py --out data/processed --golden evals/golden_set_trading.jsonl
python -B -m pytest -q -p no:cacheprovider tests
```

Without tokenizers, the report explicitly records `UNMEASURED`. To apply the
≤950 rendered-token limit, supply both `--tokenizer /local/target-tokenizer`
and `--reference-tokenizer /local/gemma-reference-tokenizer` to the builder and
validator. Use the pre-existing local Gemma tokenizer and its native chat
template. These commands load tokenizer assets locally and do not fetch weights.
Use the same measured inputs for independent validation.

The Studio YAML is a configuration reference for later supervised work. This
synthetic corpus omits Phase 1 replay, third-party market/news corpora and real
market data. It is not a training release. The Ollama Modelfile is a template
for an independently approved local GGUF. For a separately authorized benchmark
against an already available loopback model, use
`scripts/evaluate_ollama.py --model LOCAL_ALIAS --golden evals/golden_set_trading.jsonl --output evals/result.json`.
No model or benchmark report is included.

Before retaining or redistributing additional sources, establish provenance and
redistribution rights for the inputs and derived artifacts. Keep generated
corpora, reports, model files and local data out of version control.
