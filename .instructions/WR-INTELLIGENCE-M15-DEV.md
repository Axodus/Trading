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

Focused offline check:

```bash
node --test trading-core/services/trading-core/dev/white-rabbit/qualified-m15.test.mjs
```

Read-only entry, in an authorized DEV environment with the producer available:

```bash
AXODUS_CORE_DEV_MODE=simulation_only TRADING_ENV=local AXODUS_WR_QUALIFICATION_READS=1 \
  AXODUS_WR_QUALIFICATION_PROFILE=M15 node trading-core/services/trading-core/dev/core-docker/core-dev-worker.mjs --qualification-readonly
```

Live acceptance requires the specific 1.1.0 producer endpoint and consecutive
complete M15 closes. The currently observed endpoint returned
`400 PROFILE_NOT_AVAILABLE`; generic Compass is not a substitute. No active
service was changed. The dashboard view is a DEV worker surface, not a
deployment to a separate product frontend.
