# Phase 2 public source validation

The offline CLI smoke generated 450 train rows, 50 eval rows and 25 synthetic
evaluation canaries in a disposable directory. Validation passed the schema,
evidence-key ordering, deterministic labels and zero exact row, normalized
prompt and declared family overlap across splits. The test suite passed 38
checks. Tokenization was explicitly unmeasured for this smoke. The smoke did
not exercise a model, public market data, exchange execution or live services.

This source package is for review. Generated corpora, provenance rows, private
replay, original golden rows, benchmark outputs and all model artifacts are
excluded. The tests use original generated fixture inputs and independent
expected outcomes. The repository contains no local policy or state export.
