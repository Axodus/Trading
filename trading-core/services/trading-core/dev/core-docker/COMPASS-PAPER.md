# Compass v0.3 to Trading Core DEV paper

Run from the dedicated Trading worktree on the IdeaPad:

```bash
./trading-core/services/trading-core/dev/core-docker/run-compass-paper.sh
```

The command requires the existing verified Core strategy-paper image and a
local Quants-Lab checkout of `e46bdc74e19adfdce3bb0c2325a999ca66c35cab`. The
strategy bridge independently pins the Microtrend v3 source and indicator
hash `dc6e398865a942500c55393d099a61f5ed5b1eee0ad3bfbe4c515edb92e5a034`.
The isolated Compose project uses its own Postgres volume and an internal
network without published ports. It reuses the prebuilt Node runtime,
does not pull packages or images and runs the existing simulation entry
point. Cleanup removes the uniquely named project and its disposable state.

## What the endpoint proves

The host reads one fixed loopback GET and passes a versioned envelope to
the same worker CLI used by the synthetic scenario. The worker validates
the current Sentinel eligible set projected by Compass v0.3, exact pair and
side, model/source, uniqueness, close alignment, evidence availability and
expiry. The worker does not reuse a prior response. This real-input operation
is a read-only gate check and cannot produce a fill. The host read authenticates
neither an external market-data stream nor a production authorization. The
boundary is the IdeaPad loopback and the operator-controlled pipe into the
isolated worker.

The separate fixture replays historical synthetic 1m candles into the
unchanged Microtrend v3 implementation. The staged worker receives the
strategy's proposals and checks the Compass gate immediately before
processing new entries, then checks it again after the asynchronous Core
risk boundary. HOT alone supplies no action, size or exit. The same
fixture first opens a simulation position under HOT, then sends its
remaining closed candles to the same paper series under COLD. Microtrend's
actual exit closes the acknowledged position while its next entry is
blocked. Pausing is independent of the Compass classification. Existing
ungated DEV worker behavior remains the default outside the isolated pilot.

The trial does not run a strategy loop on live 1m data. The fixture exercises
one resumed paper series in the same worker/database and does not certify
crash recovery, risk-stop generation or replay after stack removal.

## Observed on the IdeaPad

- Real local API, close 2026-12-12 22:00 UTC (19:00 Brasília). Five eligible
  results, with 0 HOT, 1 OBSERVING, 4 COLD. The worker rejected the sampled
  SHORT as `PAIR_NOT_HOT` and produced zero fills.
- Synthetic BTCUSDT LONG. First request evaluated 54 closed candles, produced
  one simulated entry through Core risk/paper execution and paused. Second
  request replayed 54 durable rows, evaluated three new candles, produced one
  simulated exit, ended flat, blocked the next entry and paused.
- Removal, wrong pair, wrong side, expiry, future evidence, conflicting
  duplicate, wrong model, unavailable feed, OBSERVING and UNKNOWN each
  blocked the new entry. The real-order gate was CLOSED throughout.
- Compose verified an internal network as the sole network of each container
  with zero host port bindings. Both original Core workers and PostgreSQL
  containers were healthy after cleanup. The disposable project, network
  and volume were removed.

## Global Coordination Handoff

Trading Core DEV consumer, isolated worktree from `2019d48`. The implementation,
validation driver and this local release record are scoped to Core paper.
The upstream Compass API was read once for the end-to-end command. Sentinel,
Compass, their watchdog and observer, the existing Core stacks and databases,
exchange credentials, orders and capital remain outside the changes. The
live-HOT positive case and any supervised strategy evaluation on genuine
closed 1m data remain unverified.
