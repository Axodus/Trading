# AXODUS Trading — Binance Market Data DEV Implementation Handoff

Mandate: `AXODUS-CTO-MANDATE-TRADING-BINANCE-MARKET-DATA-DEV-01`
Gate: `CTO_BINANCE_MARKET_DATA_DEV_IMPLEMENTATION_REVIEW`
Local disposition: `IMPLEMENTED_WITH_BLOCKERS`
Recorded at: `2026-11-22T14:52:44Z`

## 1. Baseline and protected state

- Trading: `dev@8f1c830d9564428dc519f6a8d71d94f5babd2a11`
- Condor submodule: `3e3c5fd57d98a4ab5561967613d188831e7837c1`
- Hummingbot API submodule: `d171a714a709da44f5d0780f72bb323bf1b00617`
- Quants-Lab submodule: `e46bdc74e19adfdce3bb0c2325a999ca66c35cab`
- Branch and submodule pointers were not changed.
- No commit, push, merge or deployment occurred.

Pre-existing worktree changes were preserved and excluded from this implementation:

- modified `.instructions/research/AXODUS-TRADING-IMP-WLD-ABSORPTION-EXECUTION-QUALIFICATION-01.md`
- untracked `.instructions/handoffs/Trading/20261120T165738Z-AXODUS-TRADING-IMP-WLD-EXECUTION-CONTRACT-CORRECTIONS-01.md`
- untracked `.instructions/handoffs/Trading/20261120T174500Z-AXODUS-TRADING-HANDOFF-WLD-OFFLINE-IMPLEMENTATION-01.md`
- untracked `.instructions/research/AXODUS-TRADING-IMP-WLD-EXECUTION-CONTRACT-CORRECTIONS-01.md`

## 2. Architecture inspection and reuse map

| Existing capability | Disposition | Implementation use |
|---|---|---|
| Trading market-data contracts and `MarketDataProvider` | `REUSE / EXTEND` | Existing observation contracts remain authoritative; acquisition contracts were added beside them. |
| `HummingbotHttpMarketDataProvider` | `REUSE_FOR_EXISTING_HTTP_ONLY` | Preserved for existing snapshots/candles/funding; not treated as a research-grade incremental L2 transport. |
| `MarketObservationNormalizer` | `REUSE` | Binance depth and trade events project into the existing canonical observation boundary. |
| Quants-Lab `SimulationEngine` | `REUSE_AS_IS` | No second simulation or backtest engine was created. |
| Quants-Lab Microtrend/Jev feature identities | `REUSE_AS_CONTRACT` | All nine required Jev features remain explicit and fail closed until qualified. |
| Accepted C01/C02 concepts | `REUSE` | Coverage, source order, cross-stream ambiguity, quarantine and sequence continuity remain separate states. |
| Condor/Jev runtime | `INSPECTED / UNCHANGED` | Consumer wiring was not added inside the Condor submodule. |
| CryptoHFTData internal archive | `ADAPTER_BOUNDARY_IMPLEMENTED / NOT_ACCESSED` | Same-venue fallback adapter accepts only an approved archive source injected at composition time. |

No Trading execution provider, treasury authority, signing interface or strategy economic behavior was modified.

## 3. Files implemented

Contracts and exports:

- `trading-core/packages/trading-contracts/src/market-data/acquisition.ts`
- `trading-core/packages/trading-contracts/src/index.ts`

Core acquisition and qualification:

- `trading-core/services/trading-core/src/market-data/HistoricalDataRequestResolver.ts`
- `trading-core/services/trading-core/src/market-data/HistoricalAcquisitionCoordinator.ts`
- `trading-core/services/trading-core/src/market-data/CryptoHftDataHistoricalAcquisitionProvider.ts`
- `trading-core/services/trading-core/src/market-data/CanonicalMarketDatasetService.ts`

Binance adapter:

- `trading-core/services/trading-core/src/market-data/binance/BinanceUsdMFuturesPublicClient.ts`
- `trading-core/services/trading-core/src/market-data/binance/BinanceUniverseScanner.ts`
- `trading-core/services/trading-core/src/market-data/binance/BinanceL2Collector.ts`
- `trading-core/services/trading-core/src/market-data/binance/BinanceUsdMFuturesPublicWebSocketTransport.ts`
- `trading-core/services/trading-core/src/market-data/binance/BinancePublicCollectorSession.ts`
- `trading-core/services/trading-core/src/market-data/binance/BinanceMarketEventNormalizer.ts`
- `trading-core/services/trading-core/src/market-data/binance/BinanceNativeHistoricalAcquisitionProvider.ts`
- `trading-core/services/trading-core/src/index.ts`

Tests:

- `trading-core/services/trading-core/test/binance-market-data-dev.test.mjs`
- `trading-core/services/trading-core/test/test-classification.manifest.json`

This handoff is the only local instruction record created by this mandate.

## 4. Contracts and provider resolution

Implemented contracts cover:

- venue/provider identity and same-venue fallback;
- `DISCOVERED -> CANDIDATE -> DATA_ELIGIBLE -> STRATEGY_ELIGIBLE`;
- `RAW_CAPTURED -> NORMALIZED -> STRUCTURALLY_VALIDATED -> CAUSALLY_QUALIFIED -> STRATEGY_INPUT_QUALIFIED -> ECONOMICALLY_EVALUATED`;
- versioned `UniverseSnapshotV1`;
- exact historical request timestamp and lookback window;
- full-window local coverage verification;
- per-data-kind provider assignment;
- explicit acquisition authorization bound to request, window, providers, data kinds, expiry and resource limits;
- immutable artifact references and deterministic manifest hashes;
- explicit historical, paper, Testnet and DEV real-execution data handoffs.

Provider rules:

- active venue implemented: `BINANCE / USD_M_FUTURES`;
- native Binance source has priority for supported data;
- native REST supports candles, aggregate trades and funding history under bounded authorization;
- native REST returns a blocker for continuous historical L2;
- CryptoHFTData is accepted only when separately approved, available, compatible and tied to Binance USD-M Futures;
- mixed native/CryptoHFTData manifests are labeled `MULTI_SOURCE_SAME_VENUE` and preserve provider identity per artifact;
- cross-venue or cross-market substitution fails closed;
- Tenderly is not used for Binance CEX data.

## 5. Binance universe scanner

Implemented:

- dynamic discovery of all active `TRADING / PERPETUAL / USDT` contracts from exchange metadata;
- explicit retention of requested unsupported or missing candidates with exclusion reasons;
- broad light metrics from 24-hour tickers and repeated book-ticker observations;
- deep observations only for configured candidate/watchlist symbols;
- closed-candle realized volatility, L2 depth, indicative impact and funding evidence;
- instrument filters and quantity/price/notional constraints;
- ranking components, source references, quality state and strategy applicability;
- no automatic `STRATEGY_ELIGIBLE` promotion.

The initial candidate and high-amplitude lists remain configuration inputs, not hardcoded eligibility decisions.

## 6. Native collector and recovery

Implemented:

- public REST bootstrap and public combined WebSocket stream construction;
- incremental depth, aggregate trades and book ticker parsing;
- native `U/u/pu` continuity checks;
- bounded pre-snapshot buffering;
- zero-quantity level removal;
- duplicate trade rejection;
- malformed and crossed-book fail-closed behavior;
- connection interruption invalidation;
- explicit reconnect and resubscription path;
- snapshot resynchronization requirement after continuity loss;
- exchange event time, transaction time and local receipt time preservation;
- no API key, listen key, execution credential or order endpoint.

No unattended collector was started and no live Binance socket or REST endpoint was called by the validation suite.

## 7. Historical refresh and fallback

Implemented:

- deterministic 15/30-day and bounded configurable lookback planning;
- exact requested window derivation;
- full-window coverage checks rather than presence-only checks;
- native/fallback assignment per data kind;
- acquisition authorization gate before any provider call;
- global request, record and artifact budgets across providers;
- native pagination for candles, aggregate trades and funding;
- approved CryptoHFTData archive adapter boundary;
- explicit continuous-L2 blocker when native historical evidence is unavailable;
- artifact identity, provider and digest validation before qualification.

No historical download or internal CryptoHFTData payload read was performed. The concrete CryptoHFTData archive source and artifact sink remain composition dependencies.

## 8. Canonical dataset and strategy delivery

Implemented:

- deterministic SHA-256 manifest identity;
- one-step qualification-state progression;
- protected and consumed OOS rejection;
- quarantine and coverage interval preservation;
- provider and environment identity;
- separation of Mainnet public reference data from Testnet fills;
- permanent data-only status for the DEV real-execution handoff;
- all nine canonical Microtrend v3 Jev features remain blocked until the dataset reaches `STRATEGY_INPUT_QUALIFIED`.

The delivery contract is implemented in Trading. Direct runtime consumption inside Quants-Lab and Condor remains unwired and is a declared integration blocker, not an inferred success.

## 9. Validation receipts

Focused Binance market-data suite:

- tests: `10`
- passed: `10`
- failed: `0`
- skipped: `0`

Trading SAFE suite:

- tests: `882`
- passed: `881`
- failed: `0`
- skipped: `1`
- suites: `149`

Additional checks:

- Trading build: `PASS`
- Trading typecheck/test compilation: `PASS`
- Trading contracts typecheck: `PASS`
- `git diff --check`: `PASS`

All added tests use injected fixtures and local transports. No exchange mutation, historical acquisition, strategy run or economic computation occurred.

## 10. External resources and scope controls

- No Binance market-data endpoint was called by implementation validation.
- No WebSocket connection was opened.
- No API key, exchange account, execution credential or capital was accessed.
- No CryptoHFTData archive was read or downloaded.
- One public documentation search was attempted during implementation review; it did not produce runtime evidence or external mutation.
- A broad initial read-only repository search surfaced unrelated research-result paths. Classification: `READ_ONLY_SCOPE_EXCURSION / NO_RESULT_USED`. Subsequent reads used explicit path allowlists. No protected OOS payload was used in implementation or validation.

## 11. Stage status

| Stage | Status | Boundary |
|---|---|---|
| IMP-01 — architecture and frozen contract mapping | `IMPLEMENTED / LOCAL_VALIDATED` | Reuse map and provider-neutral contracts completed. |
| IMP-02 — universe scanner | `IMPLEMENTED / LOCAL_VALIDATED` | Dynamic discovery and deterministic fixture tests completed. |
| IMP-03 — public transport and collector lifecycle | `IMPLEMENTED / LOCAL_VALIDATED` | Synthetic transport validated; live public smoke not run. |
| IMP-04 — historical resolver and fallback policy | `IMPLEMENTED / LOCAL_VALIDATED_WITH_EXTERNAL_DEPENDENCIES` | Executable providers and authorization gate exist; no acquisition authorized or executed. |
| IMP-05 — canonical evidence and delivery | `PARTIALLY_IMPLEMENTED / LOCAL_VALIDATED` | Trading contracts and gates exist; Quants-Lab/Condor runtime wiring and a real qualified dataset remain pending. |

## 12. Blockers and risks

1. `BLOCKER_BINANCE_MD_01`: no authorized live-data capture pilot has run; real reconnect/rate-limit behavior is unverified.
2. `BLOCKER_BINANCE_MD_02`: no concrete approved CryptoHFTData archive composition or artifact sink was supplied.
3. `BLOCKER_BINANCE_MD_03`: Binance native historical REST cannot establish continuous L2; a qualified same-venue archive remains required for Jev features that depend on L2 history.
4. `BLOCKER_BINANCE_MD_04`: no dataset has passed structural, causal and strategy-input qualification in this implementation cycle.
5. `BLOCKER_BINANCE_MD_05`: Quants-Lab and Condor consumer wiring remains pending; their source and submodule pointers are unchanged.
6. `BLOCKER_BINANCE_MD_06`: cross-stream book/trade causal precedence remains ambiguous unless future source evidence proves an event-specific relationship.
7. `BLOCKER_BINANCE_MD_07`: exchange rate limits, operational storage sizing and long-running backpressure have not been measured against a real capture.

## 13. Proposed bounded public capture pilot — not authorized by this handoff

Proposed request: `AXODUS-TRADING-VAL-BINANCE-PUBLIC-MARKET-DATA-PILOT-01`

- instrument: `BTCUSDT` only;
- environment: Binance USD-M Futures Mainnet public market data;
- duration: 15 minutes, supervised, non-recurring;
- streams: depth `100ms`, aggregate trades and book ticker;
- bootstrap: one public depth snapshot;
- credentials: none;
- output: isolated DEV capture directory with fixed byte limit and manifest;
- stop conditions: sequence gap without successful bounded resync, buffer limit, disk limit, network instability or unexpected endpoint request;
- validation: source IDs, local receipt clocks, reconnect/resync, bounded storage, deterministic normalization and zero order-route access;
- exclusions: no strategy signals, Jev computation, fills, PnL, orders or capital.

## 14. Global Coordination Handoff

```yaml
workspace: /opt/Axodus/Trading
scope: AXODUS-CTO-MANDATE-TRADING-BINANCE-MARKET-DATA-DEV-01
local_status: IMPLEMENTED_WITH_BLOCKERS
validation:
  focused: 10_pass_0_fail
  safe: 881_pass_0_fail_1_skip
  build: PASS
  trading_typecheck: PASS
  contracts_typecheck: PASS
  diff_check: PASS
local_records_changed:
  - .instructions/handoffs/Trading/20261122T145244Z-AXODUS-TRADING-HANDOFF-BINANCE-MARKET-DATA-DEV-01.md
dependencies:
  - approved_artifact_sink
  - approved_CryptoHFTData_archive_composition
  - bounded_public_capture_authorization
  - Quants-Lab_and_Condor_consumer_wiring
blockers:
  - BLOCKER_BINANCE_MD_01
  - BLOCKER_BINANCE_MD_02
  - BLOCKER_BINANCE_MD_03
  - BLOCKER_BINANCE_MD_04
  - BLOCKER_BINANCE_MD_05
  - BLOCKER_BINANCE_MD_06
  - BLOCKER_BINANCE_MD_07
priority_impact: P0_market_data_foundation_available_for_review
requested_portfolio_action: CTO_BINANCE_MARKET_DATA_DEV_IMPLEMENTATION_REVIEW
preserved_boundaries:
  commit: NOT_AUTHORIZED
  push_merge_deploy: NOT_AUTHORIZED
  persistent_capture: NOT_STARTED
  historical_download: NOT_PERFORMED
  protected_oos: NOT_ACCESSED_FOR_RESULTS
  trading_execution: NOT_AUTHORIZED
  real_capital: NOT_AUTHORIZED
```

## 15. Final local record

```yaml
mandate: AXODUS-CTO-MANDATE-TRADING-BINANCE-MARKET-DATA-DEV-01
disposition: IMPLEMENTED_WITH_BLOCKERS
source_implementation: COMPLETE_WITH_DECLARED_INTEGRATION_BOUNDARIES
local_validation: PASS
live_public_smoke: NOT_RUN
persistent_collector: NOT_STARTED
historical_acquisition: NOT_EXECUTED
qualified_dataset: NONE
microtrend_economic_evaluation: NOT_PERFORMED
commit: NOT_PERFORMED
push: NOT_PERFORMED
merge: NOT_PERFORMED
deploy: NOT_PERFORMED
live_trading: NOT_AUTHORIZED
capital: NOT_AUTHORIZED
next_gate: CTO_BINANCE_MARKET_DATA_DEV_IMPLEMENTATION_REVIEW
```
