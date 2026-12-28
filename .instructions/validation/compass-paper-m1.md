# Trading Core • paired Microtrend v3 paper trial

**Prepared offline. No six-hour run started.** The Trading consumer is local to
`codex/compass-core-paper`. Sentinel owns acquisition and the session. No
modification to the running stacks, new port, database or exchange connection
is required. The old single-read probe remains separate.

## Reproduction

From the dedicated Trading worktree, run the offline command below. It uses
temporary data, a synthetic UTC clock, a loopback HTTP double, the actual
Microtrend v3 implementation and the actual Core services in disposable
Docker containers. No gateway or running stack is required.

```bash
python3 -B trading-core/services/trading-core/dev/core-docker/paper_ab.py --self-test
```

Prerequisites are system Python 3.14 with jsonschema, populated Quants-Lab
e46bdc74e19adfdce3bb0c2325a999ca66c35cab and the locally pinned Core image
sha256:b0386defec86e0d35c2cb6546957e97a88d05b37ac19d6103ab892e2a7fcfba3.
The bridge verifies source hash dc6e398865a942500c55393d099a61f5ed5b1eee0ad3bfbe4c515edb92e5a034.
Docker uses stdin/stdout, no network, a read-only filesystem and two
read-only JS mounts. The child runs the compiled Core simulation, session
and risk services directly. It does not call the permanent worker or Postgres.

## Future use only

Wait for the separate Compass observation to finish and for the Sentinel
owner to install and arm PAPER_M1. Start once as the ordinary local reader
immediately after arming. This command does not install or arm anything.

```bash
python3 -B trading-core/services/trading-core/dev/core-docker/paper_ab.py --run
```

For an unattended terminal use the same command under nohup, with private
stdout/stderr and stdin from /dev/null. No automatic restart. The PREFLIGHT
line identifies the PID and the private journal. Only START means both arms
processed a joined current sample. Check the last complete record with
`python3 -B trading-core/services/trading-core/dev/core-docker/paper_ab.py --status`.
Compare its UTC time with the current time. A historical START or frozen
journal alone cannot establish liveness. Interrupt the foreground process
or send SIGTERM to that exact verified runner PID for early stop. Gateway
revocation belongs to Sentinel. No signals go to Sentinel or Compass.

The first valid joined smoke starts measurement. At least one AVAILABLE
CANDIDATE with a current Compass snapshot is required, including when that
symbol is COLD. No synthetic warm-up in this mode. An empty or delayed feed
stays in PREFLIGHT with NO_DECISION observations and stops after 120 seconds
without a join. Permission metadata must be visible at the fixed root-owned
0440 scope path. Trading only stats it. The producer independently checks the
private grant before publishing. An inode or ctime change or disappearance
stops the consumer at the next check (every poll and before simulation).
An in-flight paper step cannot be atomically revoked across processes.

The producer's six hours start at arming. Validity of each export ends at
the earlier of its next minute and the producer deadline. The runner adds
a six-hour ceiling from scope ctime and a monotonic bound. It never extends
the lease to recover startup time. Exact issuer timestamps are private.
Report measuredSeconds and observedMinutes, never assume six hours of data.
A scope can be reserved once per local user via an exclusive 0600 journal in
`~/.local/state/axodus-paper-m1/` (0700). Duplicate invocation refuses. Leave
journals intact. An interrupted comparison is incomplete and cannot resume.

## Evidence and assumptions

- Sentinel release 90f9f62eaf16a2c8f86f90c77db7e917ccbd27ae. The copied closed
  schema SHA-256 is 676cae572fd22bea197fbd30d0bba72b573b47133cc30db1064ed04a3819165d.
  Read the group export once per five-second poll and join one fixed
  loopback GET /api/compass?profile=M30. Require the same M30 close and
  symbol. Keep snapshot hashes and receipt time. There is no fallback.
- Each available window has 50 closed UTC M1 bars. Preserve original
  receivedAt, use exclusive close minus 1 ms as closeTime. Never act on
  backfill. Process each available symbol-minute once, including progressive
  publication. Conflicting history stops the trial. Gaps interrupt flat
  warm-up. Open positions stay marked separately with markAt and stale.
  CONTINUITY_ONLY can maintain or close an existing position. No exit
  requires Compass. Missing M1 precludes a simulated fill. No forced close.
- Equal deterministic paper balances of 100,000 simulated USDT, one base
  unit per proposal and gross entry notional capped at available equity
  using entry costs. The v3 DEV parameters from compass-paper-fixture.py
  are frozen in PREFLIGHT. No random sampling, optimization or Jev feed.
  Both arms observe the same stream. Only HOT or, in the expanded arm,
  HOT plus OBSERVING admits a new matching strategy signal. A refused
  proposal rewarms the flat model from the window and restores its closed
  trade callbacks because v3 has no rejected-entry acknowledgement.
- Simulate at decision time after receiving the next closed M1. Its close
  is the reference then available, with adverse 2 bps slippage and 5 bps
  fee per fill. The previous signal must precede that close. Entries need
  uninterrupted evidence, original unexpired TTL and a fresh matching gate
  again. A missed entry expires. A pending exit awaits the next available
  mark. Every fill crosses the closed real risk gate, SimulationProvider
  and paper risk evaluation. No spread, funding or liquidity model.
- Gross closed P&L includes slippage. Net closed deducts both fees.
  markedNet includes open marks and all paid fees. maxDrawdown is the
  peak-to-trough amount on sampled marked equity, including stale marks
  flagged in open. Coverage is the latest observed status per symbol-minute
  divided over observed symbol-minutes. Missing polls and absent full
  publications are counted separately in sourceFailures. No inference
  about profitability or unobserved symbols.
- Offline result on the Trading worktree was 14/14 tests. Identical HOT
  fixture fills in both arms, OBSERVING entry only in the expanded arm,
  continuity exit without Compass, expiry, capacity, overlapping windows,
  duplicate/conflict, revocation and replay covered. The ten-window test
  processed 60 available symbol-minutes and six capacity refusals. Core
  typecheck passed in the pinned offline image. No live gateway, protected
  session or six-hour evidence was exercised.
