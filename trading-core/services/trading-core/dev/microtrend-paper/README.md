# Microtrend v3 isolated Core paper proof

Run from the reconstruction checkout:

```bash
bash trading-core/services/trading-core/dev/microtrend-paper/run.sh
PYTHONPATH=quants-lab:trading-core/services/trading-core/dev/microtrend-paper PYTHONDONTWRITEBYTECODE=1 python3 -B trading-core/services/trading-core/dev/microtrend-paper/test_bridge.py
```

The runner pins the Quants-Lab `trend.microtrend.scalper` / `microtrend-v3`
implementation hash, executes its unchanged Python decisions on 54 contiguous
closed 1-minute candles, and passes the resulting entry to the compiled Trading
Core `SimulationProvider` and `PaperRiskDecisionService` in a network-disabled,
read-only disposable container. The process exits after disconnecting the
simulation provider. The fixture configuration is explicit and is **not** an
approved trading parameter set. No account or exchange provider is instantiated.

This is a DEV adapter proof, not a registered Core strategy runtime or lifecycle
promotion. Core's generic `StrategySpecialist` context is opportunity-oriented;
Microtrend requires a stateful M1 candle stream, position acknowledgements and
Jev observations. Production registration, durable state, operator controls and
live execution remain outside this proof.
