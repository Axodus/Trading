# Microtrend v3 isolated Core paper proof

Run from the reconstruction checkout:

```bash
bash trading-core/services/trading-core/dev/microtrend-paper/run.sh
PYTHONPATH=quants-lab:trading-core/services/trading-core/dev/microtrend-paper PYTHONDONTWRITEBYTECODE=1 python3 -B trading-core/services/trading-core/dev/microtrend-paper/test_bridge.py
bash trading-core/services/trading-core/dev/microtrend-paper/run-durable.sh entry
bash trading-core/services/trading-core/dev/microtrend-paper/run-durable.sh jev
bash trading-core/services/trading-core/dev/microtrend-paper/run-ema.sh
PYTHONPATH=quants-lab:trading-core/services/trading-core/dev/microtrend-paper PYTHONDONTWRITEBYTECODE=1 python3 -B trading-core/services/trading-core/dev/microtrend-paper/test_ema_bridge.py
```

The runner pins the Quants-Lab `trend.microtrend.scalper` / `microtrend-v3`
implementation hash, executes its unchanged Python decisions on 54 contiguous
closed 1-minute candles, and passes the resulting entry to the compiled Trading
Core `SimulationProvider` and `PaperRiskDecisionService` in a network-disabled,
read-only disposable container. The process exits after disconnecting the
simulation provider. The fixture configuration is explicit and is **not** an
approved trading parameter set. No account or exchange provider is instantiated.

This is a DEV adapter proof, not a production strategy catalog registration or
research lifecycle promotion. Core's generic `StrategySpecialist` context is opportunity-oriented;
Microtrend requires a stateful M1 candle stream, position acknowledgements and
Jev observations. Production registration, operator controls and live execution
remain outside this proof.

`run-durable.sh` starts a separate disposable PostgreSQL 16 container on an
internal Docker network. Its Core process uses `RuntimeLifecycleService`,
`PaperTradingSessionService`, `SimulationProvider` and `PaperRiskDecisionService`.
The DEV journal binds strategy, revision, source and config hashes, candle and
decision hashes, an active/paused state, and a reservation before simulated
execution. A reservation left incomplete or an ACTIVE runtime fails closed on
restart. Three separate Core processes prove first evaluation, controlled
restart, and identical replay without another simulated fill. The `jev`
fixture provides three valid simulated book observations, records the pending
request, then supplies a separately simulated matching Jev continuation on the
next closed M1 candle after restart. It does not call a live Jev service.

The additional EMA proof uses the unchanged Quants-Lab research adapter source
from commit `95f2d8d` (file SHA-256
`27b1f6e79019bec1f5c3ca592a1cd02216ae8f83c03ad93502b6f25bd4690768`).
Current fixed 9/21 parameters retain historical source ID
`trend.ema.5x9.pullback.scalper` / `ema-5x9-v2`; the Core DEV output instead uses
distinct `trend.ema.9x21.pullback.scalper.dev` / `ema-9x21-dev-v1`, with both
source fields recorded. This is an isolated one-shot paper proof, not promotion
or replacement of the original 5/9 strategy. The optimization engine and
`optuna` are unnecessary for evaluating this exact research adapter.

`run-worker-paper.sh` exercises the worker interface in a separate Compose
project, `axodus-core-strategy-paper`, with its own PostgreSQL volume. The
host-side pinned Python adapter evaluates the closed fixture; the worker accepts
only the two exact strategy/revision/source pins and closed 1m candles. The
worker loads each identity, starts a Core paper session, evaluates risk, uses
only `SimulationProvider`, journals observations, and pauses the runtime. A
repeat verifies prior hashes and produces no duplicate fill. Stop this profile
with `docker compose -p axodus-core-strategy-paper -f docker-compose.core-dev.yml
down`; omit `-v` to retain its isolated test journal.

Verified worker commands from the checkout root:

```bash
bash trading-core/services/trading-core/dev/microtrend-paper/run-worker-paper.sh microtrend
bash trading-core/services/trading-core/dev/microtrend-paper/run-worker-paper.sh ema
```

Observed on the isolated worker: Microtrend loaded and started, evaluated 55
closed candles, produced one simulation fill, and paused with its runtime row
`PAUSED`. EMA 9/21 loaded and started, evaluated 27 closed candles, produced
one simulation fill, and paused with its runtime row `PAUSED`. Both outputs
reported `realOrderGate=CLOSED`. The isolated worker stays available and does
not modify or restart `axodus-core-dev`.
