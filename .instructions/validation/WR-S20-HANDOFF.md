# WR-S20 DEV handoff

Tank owns the single operator run. The Trading baseline is 2c13aed. The 2R
control remains available with targetBps set to null. WR-S20 sets targetBps
to 20, rounds inward to the installed instrument tick, and checks that the
resulting gross reward exceeds estimated costs. The approved simulated fill
must match the modeled execution price. The stored target derives from that
fill. The native Core RiskGateway remains in the path. No independent
minimum reward/risk ratio was found in this execution path.

## Prerequisite owned by Eurides and the administrator

The installed isolated M1 worker has no position input. The working source
selects a cohort from eligibility and retains previously served symbols for a
limited interval. Its current export is readable, but
`/run/axodus-wr-evidence/output/wr-s20-priority.json` does not exist. The
runner is blocked until the same source can serve position priority under a
new authority window. Tank cannot write the publisher's acknowledgement.

Provision a dedicated request directory under `/run/axodus-wr-evidence/`
with a fresh request filename namespace, writer Tank and read access for
the isolated service. The worker must bind the run ID and expiry to the
approved scope, retain open symbols independently of qualification, reserve
their actual request weights first against the existing shared 10 weight/min
meter and include pending pairs only if the full protected set fits. Charge
actual endpoint weights, leave other reserved capacity intact, reject stale
requests, and acknowledge priority only after a valid allocation. A temporary
Trading feedback failure must never evict open positions. Revoke at expiry.
No execution credentials, position sizing or price flow upstream.

Trading writes request.json with schemaVersion 1, runId, at (Unix ms),
ordered open and pending arrays, at most three instruments total. The
publisher replies from its service UID in a regular protected
wr-s20-priority.json inside the export directory. Fields are schemaVersion 1,
runId, snapshotSha256 (SHA-256 of JSON.stringify of the paired parsed M1
snapshot), closeAt, expiresAt (same as the paired snapshot), limit 10,
reservedWeight, prioritySatisfied and protected (instrument array).
Any failed or mismatched acknowledgement blocks admissions. The independent
valid M1 export still drives stops and targets. If M1 is missing, mark the gap,
block entries and avoid inventing an outcome. Renew the priority contract for
both phases with the same source, quota and destination. The local runner
checks that /health covers the supplied expiry.

## Tank command after provisioning

From the Trading root, with a private absolute capture directory containing
seed.json or warmN.json snapshots, the pinned ATR archive from the prior
calibration, and a scoped JSON file with runId, expiresAt, requestDirectory,
targetBps and ticks (symbol to verified decimal tick string):

```sh
nohup bash trading-core/services/trading-core/dev/white-rabbit/run-wr-s20.sh "$WR_CAPTURE_DIR" "$WR_ATR_ARCHIVE" "$WR_SESSION_CONFIG" >"$WR_CAPTURE_DIR/supervisor.log" 2>&1 </dev/null &
```

The runner holds the existing pilot lock and starts one network-disabled
container with an isolated persistent SQLite directory. It permits entries
for 120 minutes, then only management until the three-hour deadline.
Collector and consumer diagnostics, state, and outcome are in
session/collector.log, session/consumer.log, session/state/pilot.db and
session/result.jsonl. The input tape is input.jsonl. Check that the first
result records the exact approved deadline. The previous authority is not
sufficient to run this candidate.

## Engineering validation

Two unit tests checked LONG and SHORT rounding, cost veto, unchanged 2R
control behavior and refusal of insufficient, oversized, wrong-run or
unbound capacity acknowledgements. The network-disabled Core container ran
s20-entry-fixture.mjs with the locally archived input tape mounted read-only
at /fixture and disposable /state. The fixture supplied the new acknowledgement,
then removed eligibility and Compass while preserving continuous M1.
APTUSDT reached its rounded 0.3168 target through SimulationProvider.
The virtual clock crossed both the 120-minute and 180-minute boundaries
and recorded WINDOW_COMPLETE and stopped. These checks validate the Trading
boundary. Actual shared-meter reservation and publication by the producer,
operator privileges and three-hour live-data continuity remain unverified.
