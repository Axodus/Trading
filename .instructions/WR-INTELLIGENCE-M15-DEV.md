# White Rabbit M15 read-only integration

Scope: AXODUS-TRADING-IMP-INTELLIGENCE-02 Rev.02. The DEV worker uses
`getCandidates()` with the M15 scheduled Sentinel snapshot and White Rabbit
Compass contract 1.1.0. The M30 1.0.0 adapter remains available through
`AXODUS_WR_QUALIFICATION_PROFILE=M30`. Reads are opt-in via
`AXODUS_WR_QUALIFICATION_READS=1`. No execution permission is returned.

The producer contract is Sentinel `b2dc179`; the synthetic fixture in
`dev/white-rabbit/fixtures/compass-m15-synthetic.json` comes from its
`fixture-white-rabbit-m15.json`. The test rebinds it to synthetic Sentinel
identities. The consumer checks the scheduled snapshot hash, completeness,
UTC cutoff, expiry, profile, row identity and side. M15 direction is checked
against the producer's closed M15 close and EMA9. Missing evidence is
UNAVAILABLE, malformed or mismatched evidence INVALID, and a valid result
without admitted HOT candidates EMPTY.

The worker refreshes every five seconds while enabled, coalescing reads.
`GET /qualification` returns the read-only dashboard projection and
`GET /qualification/view` displays it without action controls. Neither route
changes positions. The worker's existing position and execution paths are
untouched. No transport, market data or paper capability is enabled.
The installed Sentinel v3 wire envelope is also supported: the scheduled
round's close and finish supply the cutoff and availability, and the Compass
snapshot ID and availability must match. The temporary
`--qualification-preview` entry serves only the same read-only routes on an
ephemeral loopback port without initializing the database or execution.

Focused offline check:

```bash
node --test trading-core/services/trading-core/dev/white-rabbit/qualified-m15.test.mjs
```

Read-only entry, in an authorized DEV environment with the producer available:

```bash
AXODUS_CORE_DEV_MODE=simulation_only TRADING_ENV=local AXODUS_WR_QUALIFICATION_READS=1 \
  AXODUS_WR_QUALIFICATION_PROFILE=M15 node trading-core/services/trading-core/dev/core-docker/core-dev-worker.mjs --qualification-readonly
```

Operational validation requires the specific 1.1.0 endpoint and consecutive
M5 closes against the current M15 snapshot. Generic Compass is not a substitute.
The dashboard view is a DEV worker surface, not a deployment to a separate
product frontend. No active service was changed.

## Hummingbot M1 seam

The worker now constructs the existing `HummingbotHttpMarketDataProvider`
and M1 lifecycle. Position symbols are read from the existing DEV paper-run
state and prioritized ahead of qualified candidates; qualification loss does
not remove open positions from the watch set. The lifecycle starts fail-closed
with no meter authority. `GET /market-data/m1/status` reports status and
`transportEnabled:false`; no request reaches Hummingbot without an approved
shared-meter lease. The existing Shared Meter binding is suspended, so this is
integration wiring, not continuous M1 data acceptance. No orders or paper
session are started.
