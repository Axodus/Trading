# Sentinel Profile Watch — offline DEV demonstration

This is an independent Sentinel data view. It reuses the existing Binance universe scanner and the accepted M30 evaluator through `scripts/asset-selection-offline.mjs`. The default source is the fixed synthetic `fixture.json`. It does not read `.env.local`, use exchange credentials, open a public transport, place orders, or modify the Axodus app.

## Open the UI

From `/home/axodus/.codex/worktrees/trading-baseline-auth19/reconstruction/trading-core/services/trading-core`:

```sh
state_dir="$(mktemp -d /var/tmp/sentinel-profile-watch-dev.XXXXXX)"
node dev/sentinel-profile-watch/server.mjs --state-dir "$state_dir" --port 4177
```

Open `http://127.0.0.1:4177` on the same host. The server binds loopback only. Click **Refresh now** to advance one fixed closed M30 observation; the default fixture contains eight. Use the Eligible, Watching, and New candidates tabs and expand Round history. To demonstrate persistence, stop the process and start it again with the same `--state-dir`. The directory is private (0700), the state file is 0600, and a changed fixture cannot reuse the state. This is a historical replay; no row is actionable market eligibility. A row older than one M30 interval is published as stale even if its recorded historical state was eligible.

An optional in-process schedule is available with `--schedule-interval-ms 1000`; it uses the same cycle lock and state transition as the button, and runs only while this DEV process is open. With the historical fixture, due times are in the past, so this option replays one observation per tick. No host timer or permanent service is installed. An error stops the schedule and is surfaced in the UI.

## Reproduce validation

```sh
node --test dev/sentinel-profile-watch/profile-watch.test.mjs
node --test test/asset-selection-m30.test.mjs test/asset-selection-offline-integration.test.mjs test/asset-selection-manual-offline.test.mjs
node /home/axodus/Documentos/ChatGPT/Trading/reconstruction/.instructions/provisioning/readiness-10/toolchain/typescript/bin/tsc --noEmit -p tsconfig.json
```

All commands are local and offline. The browser smoke check used headless Chrome against the same loopback server and blocked every non-loopback request.

If the existing local Playwright bundle and Chrome are available, reproduce the actual button and tab checks with:

```sh
SENTINEL_PLAYWRIGHT_MODULE=/home/axodus/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs \
  node dev/sentinel-profile-watch/browser-smoke.mjs
```

## M30-specific edge decisions

- An initial candidate appears under New candidates only after a valid M30 assessment passes liquidity and persistent movement checks. A first pass enters WATCH; two passing, distinct M30 close identities within the last three close slots make it eligible.
- Each vote is keyed by profile, pair, and closed-candle timestamp. A repeated close is rejected; manual and scheduled starts share a durable lock. The lock is not silently discarded after an unclean stop.
- Missing, invalid, or stale input is not a negative vote. It suppresses published eligibility and marks the pair stale. A critical liquidity, spread, or depth failure suspends immediately and resets confirmation for readmission. One isolated spike retains an eligible pair conditionally; a second consecutive spike exits. These are pilot rules, not global Sentinel rules.
- Every cycle reevaluates all tracked pairs as well as newly discovered candidates. The test fixture has no live discovery. A future public collector must define a policy for fitting tracked pairs and new candidates into the unchanged five-pair and 30-request round limits.
- State storage is capped at 2 MB, 1,000 tracked pairs and 100 rounds of history; an exceeded budget fails closed. The fixture has at most 100 observations. No source is collected between rounds.

## Public source boundary

`createProfileWatch({ sourceFactory })` is a code-level injection boundary for an already authorized, bounded source. Its input is `{ cutoff, symbols, plan, profileId }`; it returns `{ source, symbols }` using the compatible scanner source contract. The test exercises this boundary using `BinanceUsdMFuturesPublicClient` with a simulated transport. The shipped server does not accept a public-source flag or instantiate a live transport. Connecting the approved public adapter later requires a fresh, valid operational authorization per cycle, a controlled egress route, and a defined policy to reserve budget for tracked pairs independently of rank. The consumed v2 grant is not reusable. No public round was run for this increment.
