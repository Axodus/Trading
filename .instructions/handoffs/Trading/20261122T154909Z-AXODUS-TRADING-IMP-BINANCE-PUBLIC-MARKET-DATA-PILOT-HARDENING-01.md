# AXODUS Trading — Binance Public Market Data Pilot Hardening Handoff

Request: `AXODUS-TRADING-IMP-BINANCE-PUBLIC-MARKET-DATA-PILOT-HARDENING-01`
Gate: `CTO_BINANCE_PUBLIC_MARKET_DATA_PILOT_READINESS_REVIEW`
Engineering disposition: `IMPLEMENTED_WITH_BLOCKERS / READY_WITH_LIMITATIONS`
Network execution: `NOT AUTHORIZED / NOT PERFORMED`

## 1. Baseline

- Trading branch: `dev`
- Trading HEAD: `8f1c830d9564428dc519f6a8d71d94f5babd2a11`
- Quants-Lab: `e46bdc74e19adfdce3bb0c2325a999ca66c35cab`
- Condor: `3e3c5fd57d98a4ab5561967613d188831e7837c1`
- Hummingbot API: `d171a714a709da44f5d0780f72bb323bf1b00617`
- Existing WLD documentary and source changes were present before this task and were not modified or cleaned.
- Commit, push, merge and deployment were not performed.

## 2. Implemented controls

### C01 — Supervised execution

- Added a bounded runner with explicit `--capture --run-id` admission.
- Added SIGINT/SIGTERM handling and machine-readable termination reasons.
- Added an external `systemd-run` supervisor with `RuntimeMaxSec=2100s`, `MemoryMax=1G`, `TasksMax=32`, `KillMode=control-group`, five-second stop timeout and forced kill.
- Added `bubblewrap` filesystem confinement, a clean environment and no automatic restart.
- A local supervisor self-test terminated a TERM-resistant process by SIGKILL and left the unit inactive.

### C02 — Artifact persistence

- Added separate raw and normalized NDJSON sinks.
- Active artifacts use `.partial.ndjson`; successful finalization seals them to `.ndjson`.
- Added bounded rotation, maximum record/file/session sizes, deterministic serialization, per-file SHA-256 and an atomic final session receipt.
- Receipts record collector, normalization and endpoint-contract revisions.

### C03 — Write confinement

- The only authorized root is `/var/tmp/axodus-binance-public-md-pilot`.
- Absolute canonical-path checks reject symlink roots, traversal, non-regular targets and unexpected run-directory entries.
- Runtime root is read-only except for the explicit pilot artifact bind.
- Adversarial traversal and symlink tests pass.

### C04 — Resource enforcement

- Internal limits cover 30-minute duration, four REST snapshots, two simultaneous WebSocket connections, per-symbol event buffers, pending-message queue, normalization throughput, artifact bytes and RSS observation.
- External limits cover 35-minute hard stop, 1 GiB cgroup memory, process count and process-tree cleanup.
- The artifact sink enforces the exact aggregate disk ceiling. Resource exhaustion fails closed.

### C05 — Native L2 recovery

- Bootstrap buffers updates, applies a native snapshot bridge and then requires `pu` continuity.
- Sequence gaps invalidate the book before resynchronization.
- A public-stream failure permits one bounded two-symbol REST resynchronization, consuming the four-snapshot pilot ceiling including initial bootstrap.
- A trade-stream interruption is recorded as a trade availability gap and does not fabricate an L2 resynchronization.
- A second recovery request terminates the session as partial.

### C06 — Operational evidence

- Session receipts include source identity, endpoint configuration, start/stop times, termination reason, event counters, snapshots, recovery/gap counters, resource observations, artifact digests and integrity disposition.
- Raw payloads remain separate from normalized observations.
- L2 and trade normalization explicitly preserve cross-stream causal uncertainty.

### C07 — Official Binance contract verification

- The implementation separates the USD-M public L2/book-ticker route from the market aggregate-trade route.
- Official documentation page requests returned HTTP 202 with empty bodies in this environment. Official Binance source/document repositories supported the route and stream-contract mapping, but did not establish all endpoint-specific numeric limits required by the mandate.
- Unverified items remain: connection lifetime, connection-attempt window, control-message rate, subscriptions per connection and the request weight of a 1000-level depth snapshot.
- `BINANCE_USDM_PUBLIC_CONTRACT.networkExecutionDisposition` is therefore frozen as `BLOCKED_OFFICIAL_USDM_LIMITS_UNVERIFIED`.
- The runner checks this policy before creating the sink or opening any network connection.
- REST responses preserve `x-mbx-used-weight-1m` and `retry-after` evidence when present. HTTP 418/429 fails closed without automatic retry.

Official references inspected:

- `https://developers.binance.com/docs/derivatives/usds-margined-futures/websocket-market-streams/Connect`
- `https://developers.binance.com/docs/derivatives/usds-margined-futures/websocket-market-streams/How-to-manage-a-local-order-book-correctly`
- `https://developers.binance.com/docs/derivatives/usds-margined-futures/websocket-market-streams/Diff-Book-Depth-Streams`
- `https://developers.binance.com/docs/derivatives/usds-margined-futures/websocket-market-streams/Aggregate-Trade-Streams`
- `https://developers.binance.com/docs/derivatives/usds-margined-futures/market-data/rest-api/Order-Book`
- `https://github.com/binance/binance-connector-python/blob/master/clients/derivatives_trading_usds_futures/src/binance_sdk_derivatives_trading_usds_futures/websocket_streams/base_connection.py`
- `https://github.com/binance/binance-skills-hub/blob/main/skills/derivatives-trading-usds-futures/README.md`

### C08 — Bootstrap acceptance plan

- Fixture tests cover buffering, first bridge, subsequent `pu` continuity, invalidation, REST resynchronization, budget exhaustion and prohibition on publishing qualified strategy data.
- No live bootstrap was performed.

## 3. File inventory

Created for this hardening:

- `trading-core/services/trading-core/src/market-data/binance/BinancePilotArtifactSink.ts`
- `trading-core/services/trading-core/src/market-data/binance/BinancePilotResourceGuard.ts`
- `trading-core/services/trading-core/src/market-data/binance/BinancePublicMarketDataPilot.ts`
- `trading-core/services/trading-core/src/market-data/binance/BinanceUsdMOfficialContract.ts`
- `trading-core/services/trading-core/src/market-data/binance/binance-public-pilot-runner.ts`
- `trading-core/services/trading-core/src/node-runtime.d.ts`
- `trading-core/services/trading-core/scripts/run-binance-public-md-pilot-supervised.sh`
- `trading-core/services/trading-core/test/binance-public-market-data-pilot-hardening.test.mjs`
- This handoff.

Extended within the previously untracked Binance market-data implementation:

- `BinanceL2Collector.ts`
- `BinanceUsdMFuturesPublicClient.ts`
- `BinanceUsdMFuturesPublicWebSocketTransport.ts`
- `src/index.ts`
- `test/binance-market-data-dev.test.mjs`
- `test/test-classification.manifest.json`

## 4. Validation evidence

| Validation | Result |
|---|---|
| TypeScript typecheck | PASS |
| Focused Binance DEV + hardening suites | 20 PASS / 0 FAIL |
| Full classified SAFE suite | 891 PASS / 0 FAIL / 1 SKIP across 892 tests; executed before the final receipt-revision metadata addition |
| Post-metadata regression | Typecheck plus 20 focused tests PASS / 0 FAIL |
| Supervisor forced-stop self-test | PASS — result `timeout`, process killed with SIGKILL, unit inactive |
| Shell syntax | PASS |
| `git diff --check` | PASS |
| Live Binance REST/WebSocket capture | NOT RUN / NOT AUTHORIZED |

No protected OOS dataset, historical market payload, exchange credential or private endpoint was accessed.

## 5. Proposed future command — not executable at current gate

The exact future entry point is:

```bash
/opt/Axodus/Trading/trading-core/services/trading-core/scripts/run-binance-public-md-pilot-supervised.sh \
  --execute-supervised axodus-binance-public-md-pilot-<UTC-RUN-ID>
```

Its expanded plan uses `systemd-run`, `bubblewrap`, an empty environment and the built Node runner. It was printed with `--print-plan`; `--execute-supervised` was not invoked. The runner currently exits before network access with `BLOCKED_OFFICIAL_USDM_LIMITS_UNVERIFIED`.

## 6. Remaining blockers and risks

1. Endpoint-specific USD-M numeric limits remain independently unverified; this is the sole explicit network-readiness blocker.
2. Real message volume, CPU, memory and disk rates remain unmeasured until a separately authorized prospective capture.
3. Real snapshot/update bridging and recovery remain fixture-validated only.
4. The collector does not establish cross-stream matching-engine causality and cannot qualify Jev or strategy inputs by itself.
5. No persistent service, deployment or unattended restart exists.

## 7. Global Coordination Handoff

- Workspace: `/opt/Axodus/Trading`
- Scope: DEV hardening of the bounded Binance USD-M public market-data pilot.
- Local status: `IMPLEMENTED_WITH_BLOCKERS / READY_WITH_LIMITATIONS`.
- Validation: typecheck, 20 focused tests, 891 SAFE passes on the immediately preceding implementation, post-metadata focused regression, supervisor self-test, shell syntax and diff checks passed.
- Local records changed: this handoff plus the file inventory above.
- Dependencies: Node 24, systemd user manager, bubblewrap, read-only project tree and the isolated `/var/tmp` artifact root.
- Blocker: official endpoint-specific USD-M connection/control/subscription/snapshot-weight limits are not frozen; network execution remains fail-closed.
- Priority impact: P0 readiness review can proceed; live pilot authorization should remain blocked until C07 is resolved.
- Requested portfolio action: CTO review of the local hardening and a decision on how to establish the remaining official limits.
- Preserved boundaries: no network capture, no persistent collector, no credentials, no orders, no strategy execution, no PnL/backtest, no OOS reclassification, no commit/push/merge/deploy, no capital.
