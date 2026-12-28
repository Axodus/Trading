# Sentinel V3 Compass read-only contract and Core DEV paper fixtures

## Current Sentinel V3 read-only contract check

The current local GET contract is handled by `compass-v3-readonly.mjs` and can be checked once with:

```bash
node trading-core/services/trading-core/dev/core-docker/compass-v3-readonly-probe.mjs
```

This validates the Sentinel V3 Rev.03 model identity, timestamps, eligibility/classification counts, state counts, rows and expiry. It always returns `entryAllowed: false`; it does not submit strategy proposals, fills, orders or collect M1 data. Its test is `node --test trading-core/services/trading-core/dev/core-docker/compass-v3-readonly.test.mjs`.

The separate simulation pilot below consumes the older Compass v0.3 paper envelope and Microtrend v3 fixture. Its results do not establish compatibility with Sentinel V3 or trading eligibility.

The paired snapshot checker validates the closed PAPER_M1 schema and joins its latest 50 closed bars to the same-symbol Sentinel V3 Compass row at the same M30 close. It is strictly read-only and never enables entries or runs the strategy:

```bash
node trading-core/services/trading-core/dev/core-docker/compass-m1-join.mjs \
  /var/lib/axodus-public/sentinel-profile-watch-dev-v1/paper-m1-v1.json \
  /tmp/compass-v3.json 2026-12-16T13:30:01.000Z
```

The third argument is the actual local receive time for the Compass file. The tool fails closed on expired M1, mismatched M30, malformed rows or stale Compass. Do not treat the current on-disk export as live without checking `validUntil`.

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
risk boundary. Fresh HOT and OBSERVING rows qualify for evaluation. The read-only response
compares all eligible rows against the HOT-only control at one decision time.
Each row includes its state, acceptance, reason and control result. A rejected
snapshot carries a separate rejection reason. Neither state supplies an action,
size or exit. The same
fixture first opens a simulation position under HOT, then sends its
remaining closed candles to the same paper series under COLD. Microtrend's
actual exit closes the acknowledged position while its next entry is
blocked. Pausing is independent of the Compass classification. Existing
ungated DEV worker behavior remains the default outside the isolated pilot.

The trial does not run a strategy loop on live 1m data. The fixture exercises
one resumed paper series in the same worker/database and does not certify
crash recovery, risk-stop generation or replay after stack removal.

## Observed on the IdeaPad

- Real local API, M30 close 2026-12-13 04:30 UTC, M5 close 04:50 UTC.
  Seven eligible rows included three fresh OBSERVING and four COLD.
  The same snapshot produced zero HOT-only candidates and three expanded
  candidates. The read-only operation produced zero fills.
- Synthetic Microtrend v3 replay for both HOT and OBSERVING produced zero
  fills before an independent entry signal and one simulated entry after it.
  Each expired feed allowed the strategy exit, blocked the next entry and
  ended paused with zero position. HOT to COLD also preserved the exit.
- Removal, wrong pair, wrong side, expiry, future evidence, conflicting
  duplicate, wrong model, unavailable feed and UNKNOWN blocked entry.
  The real-order gate was CLOSED throughout.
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
