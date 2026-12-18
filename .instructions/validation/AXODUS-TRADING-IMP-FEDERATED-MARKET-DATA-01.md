# Federated market data — DEV candidate record

**Status:** `OFFLINE_HTTP_INTEGRATION_PASS / OPERATIONAL_ACCESS_BLOCKED / M1_GATE_CLOSED`
**Worktree:** `codex/trading-federated-market-data`
**Scope:** FED-01–FED-05 implementation candidate and isolated offline checks. No external market access, active service changes, paper, orders, or capital.

## Source baseline and provenance

| Component | Fixed source baseline | Candidate delta |
| --- | --- | --- |
| Hummingbot API | `d171a714a709da44f5d0780f72bb323bf1b00617` | `becdcd5e2baa88a4d77275161664c06d6defa161` |
| Hummingbot API client | `dae015a3c513879ed06a55cf2b2c10e5772c0962` | unchanged |
| Hummingbot Core (`tradingbot`) | `3a28e762b8a39cb5d57432e5eed9f50ec30b7425` | `8695d730b89f0ca16d62923b3765f2f90dac6326` |

Trading's former server baseline `2494e847…` is superseded for this candidate by the authorized API gitlink `d171a714…`. `hummingbot-api/environment.yml` now pins the Axodus Core VCS source to `8695d730…`. The isolated runner also verifies both submodule HEADs, builds the Core wheel from the local pinned source, and installs that wheel only into a disposable API container. The installed package's `20260729` version string is not treated as source identity; the runner reports the source commit and wheel digest separately.

## Candidate behavior

- The Axodus Core's existing M1 lifecycle now requests P0 position feeds before candidates, limits initial demand to at most 3 position symbols, 5 additional P1 HOT/ADMITTED candidates, 2 residual P2 PENDING candidates, 10 unique symbols, and 50 M1 candles. Existing positions above the initial P0 target remain monitored; all new candidates are blocked.
- The Hummingbot API owns a single process-local native `AsyncThrottler` for admitted Binance perpetual 1m feeds. Every attached feed shares its `REQUEST_WEIGHT` pool, endpoint limits, and P0/P1/P2 lane limits across pair validation, initialization, background history/backfill, retries, and reconnections. Unknown REST endpoint IDs fail closed while that throttler is attached.
- REST is capped at no more than 600 weight/60 seconds for the Trading M1 allocation. The actual split among P0/P1/P2 must come from a separately authorized policy whose lane sum does not exceed the configured REST allocation. The 300/200/100 values in tests are fixtures only, not an allocation decision.
- WebSocket connections, subscriptions, control messages, and reconnect attempts have independent limits. Automatic client heartbeats are disabled in federated mode; ping/pong and subscription control traffic pass through the priority budget. Reconnect delay is bounded and retry attempts are capped per five-minute window.
- A new scoped bearer credential is accepted only on `POST /market-data/candles`; the route further restricts it to `binance_perpetual` + `1m`. It does not grant Hummingbot order, account, connector, or other API access. Existing Basic Auth behavior remains available to existing API users.
- Both Core and API require a hash-pinned, unexpired policy; exact base and candidate source revisions; one API worker; and `AXODUS_FED_M1_TRANSPORT_ENABLED=1`. Missing gate, token, policy, identity, revision, capacity, or valid timestamps fail closed. No operational policy or token is included in the repository.

## Offline integration reproduction

Build the Trading TypeScript output, then run from the Trading repository root. The runner uses local images by immutable digest, `--network none` for the API/build containers, a read-only workspace mount, an ephemeral hash-pinned fixture policy, and no Docker socket inside either container:

```sh
(cd trading-core/services/trading-core && npm run build && npm run typecheck)
trading-core/services/trading-core/dev/white-rabbit/federated-runtime/run-offline-http.sh
```

The runner compiles the `tradingbot` gitlink using the local `wp00-canonical-build` image, installs the resulting wheel into a disposable container based on the WP-00 locked runtime image, and serves the candidate Hummingbot API candle route over that container's loopback. A fixture REST assistant returns synthetic OHLCV and enters the candidate `FederatedPriorityAsyncThrottler`, which subclasses Hummingbot's installed native `AsyncThrottler`. The Node client shares only that disposable container's network namespace and runs the existing `createHummingbotM1Lifecycle` through `HummingbotHttpMarketDataProvider` and the real HTTP route. No public interface or external route is opened.

Observed in the final run:

- Core source: `8695d730b89f0ca16d62923b3765f2f90dac6326`; built wheel SHA-256 `40e84d083f1401f9f43d3d019806ff9c393dcfcb823a1f7825d9d5ebcfa7607c`.
- API source: `becdcd5e2baa88a4d77275161664c06d6defa161`; runtime image: `wp00-canonical-market` digest `sha256:1b128be7da9b60866b06d4819ec6298578e435f8a1ee0ee431a18d7f6295864c`.
- Lifecycle status `READY`; two P1 fixture candidates (`BTCUSDT`, `ETHUSDT`) each produced `AVAILABLE` with the latest closed M1 fixture candle.
- Wrong bearer credential rejected with HTTP 401. Two feeds caused exactly two simulated REST calls through one shared `FederatedPriorityAsyncThrottler` instance.
- API health reported `connectedToExternalNetwork=false`, `dockerSocketMounted=false`; the Node result reported no execution provider, orders, or capital.

The fixture allocation (REST total 12, lanes 6/4/2 and WS test values) exists only inside the temporary policy used by this harness. It does not set an operational quota or authorize M1 egress.

Focused source checks:

```sh
python3 -m unittest hummingbot-api.test.test_federated_market_data -v
node --test trading-core/services/trading-core/dev/white-rabbit/federated-market-data-authority.test.mjs trading-core/services/trading-core/dev/white-rabbit/wr-hummingbot-runtime.test.mjs
python3 -m py_compile hummingbot-api/services/federated_market_data.py hummingbot-api/services/market_data_service.py hummingbot-api/routers/market_data.py hummingbot-api/models/market_data.py hummingbot-api/main.py tradingbot/hummingbot/core/api_throttler/federated_priority.py tradingbot/hummingbot/data_feed/candles_feed/candles_base.py tradingbot/hummingbot/core/web_assistant/connections/ws_connection.py
(cd trading-core/services/trading-core && npm run typecheck)
```

The focused results were 9/9 Node and 5/5 Python tests passing. `npm run build`, `npm run typecheck`, Python compile checks, shell syntax, and `git diff --check` also passed. The Python unit suite still uses an in-memory fake throttler factory for its isolated admission assertions; the integration runner separately exercised the built candidate Core throttler and candidate API route as described above.

## Unverified / blocked acceptance

- The isolated proof did not run the complete `main.py` lifespan, PostgreSQL, Docker Compose stack, controller strategy, RiskGateway, PositionExecutor, or dashboard together. The endpoint's `CandlesFactory`/Binance perpetual feed, candidate MarketDataService, native throttler subclass, and Trading M1 lifecycle were exercised; the exchange REST assistant and feed start were deliberately replaced by fixture transport/lifecycle hooks.
- WebSocket network transport, external Binance behavior, aggregate Sentinel/Compass consumption, operational capacity, and external quota contention remain unverified. Existing isolated WS tests are not operational capacity evidence.
- The VCS Core pin in `environment.yml` was not installed from GitHub during this no-egress task. The offline integration instead built the exact local submodule revision and installed that wheel. A clean source rebuild of all API transitive dependencies was not attempted; the runtime used the immutable WP-00 image digest.
- No operational federated policy, numeric allocation, bearer token, or external authority was provisioned. The tested policy and credential were ephemeral fixtures. Market egress, paper, orders, and capital remain closed.
- No active service, image, volume, database, quota, journal, or Compose stack was modified. This is a successful isolated HTTP integration candidate, not operational `DEV_PASS` for continuous market data.

## Rollback

This work exists only in the named worktree and its local submodule deltas. No installed service, image, volume, journal, or shared worktree changed. To roll back this increment, revert Trading commit `d60dbd23485930e9e29e9e38b0167d6031adc1b1` (which restores the API gitlink to `41dbd360…`) and restore that API submodule revision in this isolated checkout. Preserve the pre-existing Core candidate `8695d730…`. Do not change `AXODUS_FED_M1_TRANSPORT_ENABLED`, provision a policy/token, build an image, or connect to Binance as part of rollback.

## Global Coordination Handoff

- **Workspace:** Axodus/Trading isolated worktree `codex/trading-federated-market-data`.
- **Scope/status:** FED-01–FED-05 candidate with offline HTTP integration pass; operational M1 gate remains closed.
- **Validation:** 9 focused Node tests, 5 Python tests, typecheck, build and offline HTTP integration pass. The Core wheel built from the exact source revision and was installed into a disposable WP-00 runtime container.
- **Local records changed:** this validation record, offline integration runner/harness, API Core VCS pin and API gitlink; the existing Core provider/lifecycle candidate was preserved.
- **Dependencies:** CTO/Product numeric per-lane REST/WS allocation and external acquisition authority before any live access; publishability/reachability of pinned `Axodus/tradingbot@8695d73…` for future ordinary environment builds.
- **Blockers/risks:** live capacity, external REST/WSS behavior, full service/Compose/PostgreSQL integration and paper lifecycle are not proven. The fixture policy is not an operational allocation.
- **Priority impact:** M1 transport remains closed; Sentinel/Compass intelligence and dashboard are unaffected.
- **Requested portfolio action:** Tank may independently review the isolated HTTP integration candidate. CTO/Valfrido/Eurides must still provide an authorized numeric allocation and acquisition authority before market egress; no further offline WP-00/WP-04 retesting is requested.
- **Preserved boundaries:** no active services, quotas, market access, credentials, paper, orders, capital, Shared Meter/WP-05, or publication were changed.
