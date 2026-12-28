# Sentinel five-pair budget — DEV-only CTO review artifact

This module does not change the accepted Profile Watch UI, fixture, state schema, logs, or M30 v2 evidence. It is a deterministic allocation policy for a **future authorized public round**. It makes no network request and has no command to issue a grant or run a public round.

## Policy

- At most five distinct pairs: three seats reserved for tracked pairs and two for newly discovered pairs. An unused reservation refills from the other pool, still capped at five.
- Among tracked pairs, recently eligible pairs (valid observation within one M30 interval) get the first seats. When the tracked pool exceeds three, one tracked seat is always reserved for deterministic symbol-sorted round-robin rechecks. With a stable pool of `N` tracked pairs, every tracked pair is selected at least once within `N` rounds. The round offset comes from the existing persisted longitudinal cursor, so restart does not reset rotation.
- New-pair seats rotate deterministically over symbol-sorted discoveries. A symbol already tracked belongs to the tracked pool. Duplicate inputs and invalid symbols fail closed.
- Every skipped entry returns `BUDGET_NOT_REEVALUATED`, `rechecked=false`, `voteRecorded=false`, `publishedState=STALE`, and its previous observation time when known. A skipped pair receives no negative vote and no fresh eligibility. Dynamic pool churn can weaken the stable-pool recheck bound; immediate stale publication prevents indefinite fresh eligibility.

## Exact future connection

`selectFromLongitudinalStore({ store, discovered, at })` reads the existing `ProfileWatchStore` (`profiles.M30.pairs` and persisted `cursor`) without changing it. The accepted `createProfileWatch({ sourceFactory })` boundary can call it inside a cycle. The source returned to the existing scanner must expose **only** `budget.selected` as detailed symbols. The accepted controller already marks omitted symbols `data:not-collected`, stale, and without a vote; the offline integration test proves this against the same store. The future receipt/history must also persist the more specific `budget.skipped[].reason=BUDGET_NOT_REEVALUATED` so a budget skip is distinguishable from source absence.

For a public round, candidate discovery must occur before allocation and count against the same 30-attempt budget. The current bounded public adapter chooses its own top-five shortlist; it cannot yet receive this tracked/new allocation without a small authorized integration change. That change must reuse its single-use grant, C06/C07, serial requests, deadline, 50 closed M30 candles per pair, zero retries, and the same longitudinal store. It must not create a second ledger or bypass the existing operational gate. The five-pair cap is an allocation cap, not proof that the remaining 30-request budget is sufficient for every response path; fail closed when it is not.

**Separate CTO decisions required before any live use:** approve the allocation policy and the adapter hook for tracked pairs plus new discovery; issue a fresh public-round grant and operational gate; approve the actual public route. The consumed M30 v2 grant cannot be reused. No live source or production host was exercised here.

## Offline check

From `trading-core/services/trading-core`:

```sh
node --test dev/sentinel-five-pair-budget/five-pair-budget.test.mjs
```

The seven tests cover reservation, refill, recency, stable-pool recheck, deterministic replay, invalid input, persistent cursor reuse, and a mock-source cycle through the accepted longitudinal watch store. The source is synthetic and never opens a socket.
