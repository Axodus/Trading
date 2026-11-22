# AXODUS Trading — Binance Public Market Data Pilot Preparation

Request: `AXODUS-TRADING-VAL-BINANCE-PUBLIC-MARKET-DATA-PILOT-01`
Gate: `CTO_BINANCE_PUBLIC_MARKET_DATA_PILOT_REVIEW`
Local disposition: `PILOT_DESIGN_READY_WITH_CORRECTIONS / NETWORK_EXECUTION_PENDING`
Recorded at: `2026-11-22T15:12:21Z`

## 1. Review boundary

This review performed static inspection, deterministic fixture validation, resource planning, security-boundary inspection and creation of an empty isolated DEV destination.

No Binance REST or WebSocket endpoint was contacted. No prospective market data was captured. No credentials, exchange account, strategy, order route, capital, historical OOS payload or external provider download was used.

## 2. Baseline and implementation identity

- Trading branch: `dev`
- Trading HEAD: `8f1c830d9564428dc519f6a8d71d94f5babd2a11`
- Condor submodule: `3e3c5fd57d98a4ab5561967613d188831e7837c1`
- Hummingbot API submodule: `d171a714a709da44f5d0780f72bb323bf1b00617`
- Quants-Lab submodule: `e46bdc74e19adfdce3bb0c2325a999ca66c35cab`

The Binance market-data implementation remains uncommitted in the existing worktree. Key inspected identities:

| File | SHA-256 |
|---|---|
| `BinanceUsdMFuturesPublicClient.ts` | `95e9ca31d3487c56c4980d5a522faa7f2acb76ee5fcf9f5667cad4dbda0f3d8e` |
| `BinanceUsdMFuturesPublicWebSocketTransport.ts` | `f7975621ad958c1ee39123ad05f4459e1e3b777cf659712e302da19d153b9424` |
| `BinanceL2Collector.ts` | `668ab647936d7af8579d0b844e4b28d2438c4be095f7329dffdf6540ab452249` |
| `BinancePublicCollectorSession.ts` | `bbf1d4c167a5be711b4584d62ae88a00b102cc4f30ef9934aa4ca36adf5c7809` |
| `BinanceMarketEventNormalizer.ts` | `a0a646d072d79d04279d2d40024eba1225ffb3ec6323ffa42e5ffdf562264dee` |
| `binance-market-data-dev.test.mjs` | `d86f9f4ee838c33cc6ab3aaa6612334fe9cd6e727f85eb2f691eeac287e31a85` |

Pre-existing WLD records and all other unrelated worktree changes were preserved.

## 3. Static endpoint and authority review

The inspected Binance adapter admits public market-data traffic only:

- REST host: `fapi.binance.com`
- live REST route required by this pilot: `/fapi/v1/depth`
- WebSocket host: `fstream.binance.com`
- per-symbol combined streams: depth `100ms`, aggregate trades and book ticker

No private credential lookup, API-key header, signature, listen key, order route, leverage route, account route or position route was found in the inspected acquisition modules.

This is static source evidence. A future pilot process must still start with a sanitized environment and filesystem confinement; absence of credential use in the adapter does not prove that an unconstrained process cannot read unrelated environment variables or files.

## 4. Deterministic validation receipt

Focused fixture suite executed in this review:

- tests: `10`
- passed: `10`
- failed: `0`
- skipped: `0`

Covered behaviors include public endpoint admission, dynamic contract discovery, snapshot/diff checks, bounded buffering, invalidation, duplicate trade handling, normalization, explicit reconnect, historical source policy and deterministic manifests.

No live transport was exercised.

## 5. Precondition matrix

| Precondition | Status | Evidence / blocker |
|---|---|---|
| Exact revision and file inventory | `VERIFIED` | HEAD, status and key file digests recorded. |
| Public endpoint list | `STATICALLY_VERIFIED` | Adapter contains public REST and public combined WebSocket URLs only. |
| Separation from private credentials and order routes | `STATICALLY_VERIFIED_WITH_RUNTIME_CONDITION` | No forbidden source pattern found; sanitized runtime environment is not implemented. |
| Exact network limits | `PROPOSED_NOT_ENFORCED` | Two WebSockets and bounded REST snapshots are specified below; no pilot runner enforces them. |
| Exact storage, memory and process limits | `PROPOSED_NOT_ENFORCED` | Host capacity inspected; no runner/cgroup/container applies hard limits. |
| Isolated artifact sink | `PARTIAL` | Empty `/var/tmp/axodus-binance-public-md-pilot` exists with mode `0700`; no concrete raw/normalized sink implementation or write confinement exists. |
| Historical/OOS immutability | `DESIGN_READY_NOT_ENFORCED` | Sink is outside repository and historical archives, but an unconstrained process still has broader filesystem access. |
| Termination and emergency stop | `BLOCKED` | Session exposes `close()`, but no wall-clock timer, signal handler, supervisor or forced-stop receipt exists. |
| Exchange rate/connection constraints | `NOT_INDEPENDENTLY_VERIFIED` | Current official limits must be confirmed before network authorization. |
| Native connectivity | `NOT_TESTED` | Explicitly outside this review; prior Hummingbot WebSocket evidence is a different transport path. |

Because unresolved preconditions block execution under the VAL, live network execution is not ready.

## 6. Missing pilot composition

The current source provides transport and domain components, but not an executable capture composition. The minimum correction package is:

1. `BinancePublicMarketDataPilotRunner` or equivalent supervised composition root.
2. One REST bootstrap per symbol, correct buffering/initial sequence selection and explicit resnapshot integration.
3. Raw-message persistence before normalization, including source URL/stream, receipt time and connection identity.
4. Versioned normalized persistence using the existing normalizer.
5. Concrete append-only artifact sink with atomic final manifest and SHA-256 receipts.
6. Message, event, gap, quarantine, reconnect, CPU, RSS and byte counters.
7. Hard duration, storage and buffer limits with fail-closed termination.
8. Signal handling and a forced-stop receipt.
9. Sanitized environment and filesystem policy that exposes the repository/history read-only and only the run directory as writable.
10. Offline deterministic replay of the same raw artifacts twice; reproducibility applies to normalization and manifests, not to two different live captures.

Additional static concerns to resolve before network execution:

- reconnect is caller-driven and does not currently perform REST resnapshot/resynchronization;
- the session does not persist or normalize events and ignores book-ticker events after parsing;
- collector receipt time is not attached by the session path;
- the first buffered update rule and subsequent `pu` continuity rule must be checked against the frozen native Binance contract with adversarial fixtures before relying on live bootstrap;
- current exchange connection and rate-limit rules remain unverified for this run.

## 7. Proposed bounded execution envelope

This is the exact proposed envelope for a later, separately authorized network run:

```yaml
venue: BINANCE
market: USD_M_FUTURES
environment: MAINNET_PUBLIC_DATA
symbols: [BTCUSDT, ETHUSDT]
duration:
  capture_minutes: 30
  graceful_wall_minutes: 32
  forced_stop_minutes: 35
network:
  websocket_connections_max: 2
  streams_per_connection: 3
  initial_rest_snapshots_max: 2
  supervised_resnapshots_max: 2
  unexpected_host_or_route: STOP
buffers:
  depth_events_per_symbol_max: 2000
resources:
  cpu_cores_max: 2
  rss_max_mib: 1024
  artifact_bytes_max: 2147483648
  minimum_free_disk_bytes: 10737418240
storage:
  root: /var/tmp/axodus-binance-public-md-pilot/<run-id>
  mode: APPEND_ONLY_DURING_CAPTURE
  permissions: '0700'
recovery:
  first_sequence_gap: INVALIDATE_AND_ONE_SUPERVISED_RESNAPSHOT
  second_gap_same_symbol: STOP_SYMBOL
  malformed_or_crossed_book: INVALIDATE_AND_STOP_SYMBOL
  buffer_or_storage_limit: STOP_ALL
credentials:
  environment: SANITIZED_ALLOWLIST_ONLY
  private_api_keys: FORBIDDEN
execution:
  strategy: FORBIDDEN
  orders: FORBIDDEN
  capital: FORBIDDEN
```

These values are proposed controls. They must be enforced by the correction package and reviewed before live network authorization.

## 8. Evidence plan for an authorized run

The runner must produce:

- immutable run configuration and implementation digests;
- exact start/stop timestamps and termination reason;
- contacted hosts, routes and stream names;
- counts and bytes by raw and normalized stream;
- snapshot and update IDs, gaps and resnapshot attempts;
- trade IDs, duplicates, malformed/quarantined observations;
- source event, transaction and local receipt clocks kept distinct;
- CPU, peak RSS, free disk and artifact volume observations;
- raw artifact hashes and normalized artifact hashes;
- two offline normalization runs with identical canonical manifests;
- explicit separation of transport connectivity, structural coverage, causal qualification and strategy-input qualification;
- proof that no private credentials or execution routes were present.

A 30-minute successful capture may demonstrate transport and bounded structural behavior. It cannot establish full qualified market-data coverage, Jev reconstructibility, strategy economics or execution readiness.

## 9. Worktree and local artifacts

Created by this VAL preparation:

- `.instructions/handoffs/Trading/20261122T151221Z-AXODUS-TRADING-VAL-BINANCE-PUBLIC-MARKET-DATA-PILOT-01-PLAN.md`
- empty local destination `/var/tmp/axodus-binance-public-md-pilot` with mode `0700`

No source file, test file, manifest, historical dataset or protected evidence was modified by this review. No commit, push, merge or deployment occurred.

## 10. Global Coordination Handoff

```yaml
workspace: /opt/Axodus/Trading
scope: AXODUS-TRADING-VAL-BINANCE-PUBLIC-MARKET-DATA-PILOT-01
local_status: PILOT_DESIGN_READY_WITH_CORRECTIONS
network_execution: NOT_PERFORMED_PENDING_SEPARATE_AUTHORIZATION
validation:
  deterministic_fixtures: 10_pass_0_fail_0_skip
  static_private_route_scan: PASS
  live_connectivity: NOT_TESTED
local_records_changed:
  - .instructions/handoffs/Trading/20261122T151221Z-AXODUS-TRADING-VAL-BINANCE-PUBLIC-MARKET-DATA-PILOT-01-PLAN.md
local_runtime_artifacts:
  - /var/tmp/axodus-binance-public-md-pilot
blockers:
  - PILOT_RUNNER_NOT_IMPLEMENTED
  - RAW_AND_NORMALIZED_ARTIFACT_SINK_NOT_IMPLEMENTED
  - FILESYSTEM_WRITE_CONFINEMENT_NOT_ESTABLISHED
  - HARD_RESOURCE_AND_DURATION_LIMITS_NOT_ENFORCED
  - RESNAPSHOT_RECOVERY_NOT_COMPOSED
  - RECEIPT_AND_RESOURCE_METRICS_NOT_COMPOSED
  - OFFICIAL_CURRENT_RATE_LIMITS_NOT_VERIFIED
  - NATIVE_PUBLIC_CONNECTIVITY_NOT_TESTED
dependencies:
  - bounded_correction_implementation_authorization
  - independent_review_of_corrected_runner
  - separate_live_public_network_authorization
priority_impact: P0_REMAINS_ACTIVE
requested_portfolio_action: AUTHORIZE_MINIMAL_PILOT_COMPOSITION_CORRECTIONS_BEFORE_NETWORK_RUN
preserved_boundaries:
  - NO_TRADING_CREDENTIALS
  - NO_ORDERS
  - NO_CAPITAL
  - NO_STRATEGY_EXECUTION
  - NO_OOS_RECLASSIFICATION
  - NO_COMMIT_PUSH_MERGE_DEPLOY
```
