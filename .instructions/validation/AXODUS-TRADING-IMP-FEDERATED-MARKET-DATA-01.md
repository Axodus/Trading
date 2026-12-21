# Federated market data — DEV candidate record

**Status:** `OFFLINE_HTTP_AND_CAPACITY_PASS / OPERATIONAL_ACCESS_BLOCKED / M1_GATE_CLOSED`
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

## Supplemental FED-06 evidence

The independent HTTP pass at `ba64beb0476d7765072d96d671ecf9bf81eb8c7a` is retained. The additional [capacity probe](../../trading-core/services/trading-core/dev/white-rabbit/federated-runtime/capacity_probe.py) covers the ten-feed case without rebuilding the runtime. It uses the candidate API budget and candidate priority throttler with the native `AsyncThrottler` and Binance rate-limit definitions from the pinned local image; their source files were verified byte-identical to the candidate Core files. No exchange transport is invoked.

| Dimension | Simulated result |
| --- | --- |
| REST, startup | 10 pair validations + 10 initial history calls = 20 weight |
| REST, recovery | 10 backfills + 10 single retries = 20 weight |
| REST, combined | 40 weight: P0 12, P1 20, P2 8; 3/5/2 feeds |
| REST saturation | Separate fixture with total 12, lanes 6/4/2: P0 retained its six after P1/P2 filled; further requests in all lanes lacked capacity |
| WebSocket | Peak 10 connections and 10 subscriptions; 20 control messages over startup/reconnect, observed peak 8/s (P0 3, P1 3, P2 2) against fixture limit 10/s; extra connection rejected |
| Reconnect | 20 attempts in the five-minute budget, delays 0.25–0.5 s; next attempt rejected |
| Deduplication | Re-admitting the same key returned the same throttler and kept ten feed entries |

These are scenario totals, not a bound on the number of retries or a claim of exchange capacity. The scenario assumes one weight unit per 50-candle request and one request per phase per feed; actual pagination, pings, other endpoints, and repeated failures can consume more. The configured native REST lanes and shared pool bound admitted weight per 60 seconds; WS limits are separate. The fixture's 600/300/200/100 and 10/10/10/20 limits are not operational allocations.

The existing M15 `getCandidates()` contract and read-only `entryAllowed=false` remain unchanged. In `dev/core-docker/core-dev-worker.mjs`, `getPositions()` independently queries persisted active positions; M1 prioritizes them before calling qualification. Existing focused tests cover qualification failure and P0 protection. No dashboard or active service was changed.

### Wheel digest reconciliation

The HTTP runs produced different wheel digests (`40e84d08…` and Tank's `3c42c31f…`). The original temporary wheels were discarded, so their exact byte differences cannot be inspected. A targeted [forensic comparison](../../trading-core/services/trading-core/dev/white-rabbit/federated-runtime/compare_wheels.py) built two wheels from the same clean Core source in the same networkless build image. Their SHA-256 values were `e6ac49cfd57babe94e5db6675fb930e4f8815f471180549554fbf5f1f8167c58` and `f83702e7cdbb6b213eba1b8ddd0d25e7b5b07ce1c91586c187ac9f4e689c969e`. Both contained the same 1,000 member names and identical uncompressed bytes for every member; 66 member timestamps differed. This reproduces a packaging timestamp cause for differing wheel hashes without a source/content difference. It does not establish byte equivalence of the discarded original wheels. Pin a retained wheel digest for deployment; source SHA alone is not a reproducible archive digest.

Reproduce the capacity probe from the repository root:

```sh
docker run --rm --network none --read-only --tmpfs /tmp \
  --entrypoint /opt/conda/envs/wp00/bin/python \
  -v "$PWD/tradingbot:/candidate:ro" -v "$PWD/hummingbot-api:/api:ro" \
  -v "$PWD/trading-core/services/trading-core/dev/white-rabbit/federated-runtime/capacity_probe.py:/probe.py:ro" \
  -e PYTHONDONTWRITEBYTECODE=1 \
  wp00-canonical-market@sha256:1b128be7da9b60866b06d4819ec6298578e435f8a1ee0ee431a18d7f6295864c /probe.py
```

Optional forensic reproduction (two wheel builds only, no API runtime build):

```sh
docker run --rm --network none --read-only --tmpfs /tmp:size=8g,exec --tmpfs /root \
  --entrypoint /opt/conda/envs/wp00/bin/python -e PIP_NO_INDEX=1 \
  -v "$PWD/tradingbot:/candidate:ro" \
  -v "$PWD/trading-core/services/trading-core/dev/white-rabbit/federated-runtime/compare_wheels.py:/compare.py:ro" \
  wp00-canonical-build@sha256:197e70a7983d0452f91b7f07dc9d3458f2ce119e3ab6667f2792d1ce66117170 /compare.py
```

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
- **Scope/status:** FED-01–FED-06 offline candidate with accepted HTTP pass and supplemental capacity evidence; operational M1 gate remains closed.
- **Validation:** 9 focused Node tests, 5 Python tests, typecheck, build and offline HTTP integration pass. The Core wheel built from the exact source revision was installed into a disposable WP-00 runtime container. The ten-feed capacity probe and wheel content comparison ran offline in this increment.
- **Local records changed:** this validation record and two supplemental probes; the existing runtime and provider were preserved.
- **Dependencies:** CTO/Product numeric per-lane REST/WS allocation and external acquisition authority before any live access; publishability/reachability of pinned `Axodus/tradingbot@8695d73…` for future ordinary environment builds.
- **Blockers/risks:** live capacity, external REST/WSS behavior, full service/Compose/PostgreSQL integration and paper lifecycle are not proven. The fixture policy is not an operational allocation.
- **Priority impact:** M1 transport remains closed; Sentinel/Compass intelligence and dashboard are unaffected.
- **Requested portfolio action:** Tank may independently review the isolated HTTP integration candidate. CTO/Valfrido/Eurides must still provide an authorized numeric allocation and acquisition authority before market egress; no further offline WP-00/WP-04 retesting is requested.
- **Preserved boundaries:** no active services, quotas, market access, credentials, paper, orders, capital, Shared Meter/WP-05, or publication were changed.

## CTO operational binding: capacity extraction (no new run)

Source: FED `2df4e09`, API `becdcd5`, Core `8695d73`. All numbers below
are code accounting or explicitly bounded examples, not measured Binance usage
or an approved allocation.

### REST

The Binance perpetual constants define a 60-second REQUEST_WEIGHT pool of
1,200, kline endpoint weight 2 and linked REQUEST_WEIGHT weight **1** per
request; ping has linked weight 1. The FED throttler links each endpoint to its
priority lane using that linked weight. Thus endpoint weight and the shared
pool charge are distinct. External Binance charging is not established by these
constants. See `tradingbot/hummingbot/data_feed/candles_feed/binance_perpetual_candles/constants.py`
and `tradingbot/hummingbot/core/api_throttler/federated_priority.py`.

`hummingbot-api/services/market_data_service.py::_validate_pair` calls
initialize_exchange_data and one 50-candle fetch. Native
`candles_base.py::fetch_candles` charges each REST fetch; history fill can
retry and `BinancePerpetualCandles.check_network` uses the ping limit.
The Binance pair mapping is local in get_exchange_trading_pair. The code does
not establish a fixed maximum count of retries, backfills or pings per feed
per minute. With one validation, one history fetch, one backfill and one retry
per feed, the scenario is **12** shared weight for three P0 and **40** for ten
feeds. Adding one ping per feed gives **15** and **50** respectively, provided
those calls are charged to the corresponding lanes. These are scenario costs,
not worst-case demand. Repeated failures can keep requests waiting; admitted
P0 weight per 60 seconds is bounded by the configured p0WeightPer60s, and all
lanes by weightPer60s. The schema caps the latter at 600, and requires positive
lane weights whose sum does not exceed it. The proposed 300 is not an active
allocation; no numeric P0 split has been authorized.

### WebSocket and protection

`hummingbot-api/services/federated_market_data.py::FederatedPolicy.current`
validates maxConnections, maxSubscriptions, controlMessagesPerSecond,
p0/p1/p2ControlMessagesPerSecond, reconnectBaseMs, reconnectMaxMs and
reconnectMaxAttemptsPer5m. Connections/subscriptions must each cover the
10-feed demand and are capped at 1,024 by the API; control messages are capped
at 10/s, with lane sum no greater than the global limit. Reconnect delays grow
exponentially from the base and cap at reconnectMaxMs; the global five-minute
attempt budget rejects further attempts. These are parameters, not a deployed
policy. The offline probe's 10/10 connections/subscriptions, 10/s and 20/5min
are fixture values only.

The shared native throttler uses linked P0/P1/P2 limits, preventing P1/P2
from consuming the P0 lane. `FederatedMarketDataBudget.admit_feed` caps
candidate lanes, deduplicates keys and evicts lower-priority feeds when a P0
needs a full set. `wr-hummingbot-runtime.mjs::limitCandidateDemand` admits
up to 3 P0, 5 additional P1 and 2 residual P2 and blocks candidates when P0
coverage fails. The policy is checked before transport; absent authority keeps
the gate closed. No new tests, market access or allocation were performed.
