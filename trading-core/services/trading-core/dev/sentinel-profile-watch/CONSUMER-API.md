# Sentinel Profile Watch — consumer contract (DEV v1)

The future Axodus → Trading consumer may read `GET /api/state?profile=M30` from the local Sentinel service. No consumer integration is included here. The API is a data product; it does not issue trade signals or orders.

`POST /api/refresh?profile=M30` advances one offline observation. It is accepted only from the page's exact loopback Origin. In an authorized future deployment, manual and scheduled refreshes must use the same single-cycle path. The DEV server is loopback only and exposes no public-source command.

## State response

`schemaVersion=1`, `profileId=M30`, `source=FIXED_SYNTHETIC`, `fixtureIdentity` (SHA-256), `operationallyActionable=false`, `asOfAt`, `parameterRevision`, `health`, `lastRound`, `nextRoundAt`, `newCandidates`, `rows`, `history`, and `cursor`.

- `rows[].symbol`, `profileId`, `state`, `historicalState`, `confirmations`, `confirmationWindow`, `reasons`, `change`, `lastObservedAt`, `lastAttemptAt`, `observationAgeMs`, `votes[]`, and `lastMetrics` are exposed for human inspection. `state` is the current published view. `historicalState` preserves the as-of observation before age gating. Each `votes[].id` includes profile, pair, and close time.
- `lastRound` includes `closeAt`, `trigger`, published `status`, `sourceEvaluationStatus`, `snapshotId`, `parameterRevision`, `universeCount`, `evaluatedCount`, `newCandidates`, and `finishedAt`.
- `history[]` contains bounded round summaries and per-pair changes. It is an audit view, not a full market-data archive.
- `health` describes evidence quality: `NOT_OBSERVED`, `VALID_DATA`, `PARTIAL_OR_STALE`, `COLLECTION_FAILURE`, or `HISTORICAL_OBSERVATION_EXPIRED`. It is not an HTTP liveness check.

## Outcome and compatibility

`lastRound.status` uses the accepted codes `SUCCESS_WITH_CANDIDATES`, `SUCCESS_NO_ELIGIBLE_CANDIDATES`, `INSUFFICIENT_OR_STALE_DATA`, and `COLLECTION_FAILURE`. A valid empty universe is distinct from missing data or acquisition failure. The UI maps existing codes, including legacy Portuguese `change` codes, to English labels; stored identifiers remain compatible. `rows[].state=STALE` suppresses current eligibility once the observation has aged beyond one M30 interval. Historical status and votes remain unchanged. Consumers must require `operationallyActionable=true` from a separately accepted live source before treating a row as current market eligibility.

`newCandidates` includes newly discovered pairs that passed the initial M30 liquidity and movement assessment, even though their state is WATCH until confirmation. Newly discovered illiquid or unassessable pairs remain in the full rows and history, not in this tab.

The source injection boundary is internal code, not an HTTP route. A public collector must preserve the existing authorization, C06, C07, 10-minute, 30-attempt, five-pair, 50-closed-candle, and zero-retry contracts. Its actual round authorization and network approval are separate gates.
