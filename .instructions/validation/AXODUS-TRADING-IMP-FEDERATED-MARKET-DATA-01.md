# Federated market data — DEV candidate record

**Status:** `IMPLEMENTED_CANDIDATE / RUNTIME_INTEGRATION_UNVERIFIED / M1_GATE_CLOSED`
**Worktree:** `codex/trading-federated-market-data`
**Scope:** FED-01–FED-05 implementation candidate and isolated offline checks. No external market access, active service changes, paper, orders, or capital.

## Source baseline and provenance

| Component | Fixed source baseline | Candidate delta |
| --- | --- | --- |
| Hummingbot API | `d171a714a709da44f5d0780f72bb323bf1b00617` | `41dbd360d15ade38efab86ed4a6e5414eba3d8c8` |
| Hummingbot API client | `dae015a3c513879ed06a55cf2b2c10e5772c0962` | unchanged |
| Hummingbot Core (`tradingbot`) | `3a28e762b8a39cb5d57432e5eed9f50ec30b7425` | `8695d730b89f0ca16d62923b3765f2f90dac6326` |

Trading's former server baseline `2494e847…` is superseded for this candidate by the authorized API gitlink `d171a714…`. The API's `environment.yml` still declares an unpinned `hummingbot` package. Consequently, source gitlinks establish candidate source provenance, but the installed Python package inside an API image has **not** been shown to match the Core gitlink or the candidate patch. No image was rebuilt or installed.

## Candidate behavior

- The Axodus Core's existing M1 lifecycle now requests P0 position feeds before candidates, limits initial demand to at most 3 position symbols, 5 additional P1 HOT/ADMITTED candidates, 2 residual P2 PENDING candidates, 10 unique symbols, and 50 M1 candles. Existing positions above the initial P0 target remain monitored; all new candidates are blocked.
- The Hummingbot API owns a single process-local native `AsyncThrottler` for admitted Binance perpetual 1m feeds. Every attached feed shares its `REQUEST_WEIGHT` pool, endpoint limits, and P0/P1/P2 lane limits across pair validation, initialization, background history/backfill, retries, and reconnections. Unknown REST endpoint IDs fail closed while that throttler is attached.
- REST is capped at no more than 600 weight/60 seconds for the Trading M1 allocation. The actual split among P0/P1/P2 must come from a separately authorized policy whose lane sum does not exceed the configured REST allocation. The 300/200/100 values in tests are fixtures only, not an allocation decision.
- WebSocket connections, subscriptions, control messages, and reconnect attempts have independent limits. Automatic client heartbeats are disabled in federated mode; ping/pong and subscription control traffic pass through the priority budget. Reconnect delay is bounded and retry attempts are capped per five-minute window.
- A new scoped bearer credential is accepted only on `POST /market-data/candles`; the route further restricts it to `binance_perpetual` + `1m`. It does not grant Hummingbot order, account, connector, or other API access. Existing Basic Auth behavior remains available to existing API users.
- Both Core and API require a hash-pinned, unexpired policy; exact base and candidate source revisions; one API worker; and `AXODUS_FED_M1_TRANSPORT_ENABLED=1`. Missing gate, token, policy, identity, revision, capacity, or valid timestamps fail closed. No operational policy or token is included in the repository.

## Offline reproduction

From the Trading repository root:

```sh
python3 -m unittest hummingbot-api.test.test_federated_market_data -v
node --test trading-core/services/trading-core/dev/white-rabbit/federated-market-data-authority.test.mjs trading-core/services/trading-core/dev/white-rabbit/wr-hummingbot-runtime.test.mjs
python3 -m py_compile hummingbot-api/services/federated_market_data.py hummingbot-api/services/market_data_service.py hummingbot-api/routers/market_data.py hummingbot-api/models/market_data.py hummingbot-api/main.py tradingbot/hummingbot/core/api_throttler/federated_priority.py tradingbot/hummingbot/data_feed/candles_feed/candles_base.py tradingbot/hummingbot/core/web_assistant/connections/ws_connection.py
```

The Python checks use only the standard library and an in-memory fake throttler factory for admission behavior. The Node checks exercise the Core's actual M1 lifecycle and scoped client using fixture policies and transport stubs. These checks create no network sockets to market services and do not prove exchange capacity, live API readiness, or an actual Hummingbot REST/WS request.

## Unverified / blocked acceptance

- `npm run typecheck` could not run: this clean worktree has no `node_modules` (`tsc: not found`). Dependencies were not installed.
- The Python Hummingbot/FastAPI runtime is absent (`pandas`, FastAPI, and pytest are not installed); the pinned native throttler could not be imported for execution-level tests. Python syntax and the isolated policy/admission checks passed.
- No API image or Compose service was built, started, or changed. The existing API Dockerfile does not copy the Trading `tradingbot` gitlink, while its environment file installs unpinned `hummingbot`; therefore the exact patched Core package has no verified image-build path yet.
- No operational REST/WebSocket quotas, reserve, or per-lane weight split have been confirmed by the CTO/product owners. The conditional `1800` aggregate and the `600` maximum envelope are not treated as an actual allocation. No policy or transport token was provisioned.
- The existing source Compose files do not provide a complete isolated Core + Hummingbot API candidate. No market egress or paper path was exercised. M1 remains blocked by default, and no candidate/live acceptance is claimed.

## Rollback

This work exists only in the named worktree and its local submodule deltas. No installed service, image, volume, journal, or shared worktree changed. Revert the local parent commit and the two local submodule commits, or discard this worktree after recording the SHAs. Do not change `AXODUS_FED_M1_TRANSPORT_ENABLED`, provision a policy/token, build an image, or connect to Binance as part of rollback.

## Global Coordination Handoff

- **Workspace:** Axodus/Trading isolated worktree `codex/trading-federated-market-data`.
- **Scope/status:** FED-01–FED-05 source candidate prepared; operational M1 gate remains closed; runtime acceptance is unverified.
- **Validation:** 9 focused Node tests and 5 standard-library Python tests pass; Python compile checks pass. TypeScript typecheck and actual API/Core runtime tests were unavailable due missing local dependencies.
- **Local records changed:** this validation record and the Trading provider baseline/contracts/tests; candidate API and Core submodule deltas.
- **Dependencies:** product/CTO authority for numeric per-lane REST/WS allocations; a reproducible image build that binds the API patch and exact Core source; isolated API/Core runtime dependencies.
- **Blockers/risks:** unpinned API `hummingbot` Python package and no build/Compose path for the patched Core; no operational allocation or scoped M1 token; no runtime evidence.
- **Priority impact:** M1 transport remains closed; Sentinel/Compass intelligence and dashboard are unaffected.
- **Requested portfolio action:** CTO/Valfrido/Eurides to supply the authorized numeric allocation and confirm a reproducible pinned image build path before any runtime or egress validation; Tank can review the source candidate and offline evidence meanwhile.
- **Preserved boundaries:** no active services, quotas, market access, credentials, paper, orders, capital, Shared Meter/WP-05, or publication were changed.
