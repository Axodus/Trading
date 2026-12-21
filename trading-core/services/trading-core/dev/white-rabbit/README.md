# White Rabbit MicroTrend Scalper v1.0 DEV

Run from the Trading worktree root.

```sh
node --test trading-core/services/trading-core/dev/white-rabbit/replay.test.mjs
node trading-core/services/trading-core/dev/white-rabbit/replay.mjs < replay.json
```

The CLI accepts schemaVersion 1, strategyId white-rabbit.microtrend-scalper,
revision 1.0.0-dev, optional references, and frames in evaluation order. Each
frame carries symbol, side (LONG/SHORT), evaluatedAt, optional openPositionId
from Core, and independent m15, m5 and m1 records. Each record contains
canonical UTC closeAt, availableAt and expiresAt, with deadlines capped at the
next close. Supply close/ema9 for M15, ema5/ema9 for M5, and close/ema5/ema9/ema21
for M1. Use closed observations with upstream EMA provenance. The CLI assumes
one trusted fixture producer and a full replay. It does not persist state.

M15 equality is neutral. An opposing M15 close invalidates context. In this
DEV interpretation, touching equality on M5 is neither an adverse crossover
nor a favorable recovery close. A strict adverse crossover from a nonadverse
previous close records COLD, and two consecutive favorable closes recover HOT.
Initial temperature is UNKNOWN. A gap drops a previously HOT state to UNKNOWN
and interrupts recovery. The M1 zone observation is informational. It does
not define EMA5 touch or a trigger. EMA21 is validated but no new relationship
to EMA21 is assumed. Extension alone never generates an exit. A current
M15 invalidation with an open position in B1–B3 can yield a DEV market exit
intent. Each position identity can emit at most one exit intention per replay.

## Handoff to Sentinel and Core

Exchange the strategy/version, instrument, side, close/availability/deadline
for each timeframe, independent M15 context, M5 temperature and M1 advisory
state, and reason. For operational use, add trusted source identity and bind
all observations to the authoritative source snapshot. Core independently
validates freshness, symbol/side, position ownership, capacity and risk.
Reserve the proposed entry key atomically across arms/sides and restarts
before any future submission. Its dimensions are strategy/revision,
instrument and canonical M5 close. It represents one entry per pair and M5
close, with no cumulative count ceiling. This increment emits no entry and
makes no reservation. A persistent consumer must deduplicate exit intents
using their deterministic position key.

Operational zone precedence, ranking calibration and
gross/net P&L basis are open. Stop and take-profit references default to
-10/+25 bps and can be configured independently of temperature. They do not
produce triggers or orders in this increment. No provider, registry or
service wiring is included. The existing catalog edit remains with Tank.

## Compass endpoint consumer

`compass-adapter.mjs` consumes the actual GET response from Sentinel
`81e78c9`. It normalizes the producer's product label and version to Trading's
DEV identity. It preserves the producer's M15 direction, M5 temperature,
recovery count, and reason. Compass owns those states on this path. The
standalone replay is independent. The adapter checks timestamps against an
explicit consumer clock and preserves the producer's shared evidence deadline.
An eligible row can have UNKNOWN evidence. PENDING admission is a separate
field. Expired data retains its reported state for diagnostics only.

Repeated identical rows deduplicate within one response. Conflicting
duplicates and multiple sides for one symbol in the same snapshot fail.
Consumers can use observationKey to correlate successive reads and must
handle revisions explicitly. The proposed reservation key deliberately omits
side. EMA21 is an informational reference. The adapter preserves producer HOT
through recovery and always blocks entry under the unresolved entry policy. It exposes no execution
path. Core owns risk and execution.

Run from the Trading worktree root with the exact Sentinel DEV fixture archive.

```sh
bash trading-core/services/trading-core/dev/white-rabbit/verify-compass.sh \
  /path/to/SENTINEL-MICROTREND-DEV.tar.gz
```

The pinned archive is copied, verified and extracted into temporary storage.
The packaged server and its GET handler run in a loopback-only namespace on
an ephemeral port with synthetic state and injected candle evidence.
LONG, SHORT, missing evidence, strategy rejection and replays traverse the
adapter. The packaged projector is tested directly with explicit prior fixture admission
for LONG and SHORT recovery. The HTTP handler requires no injected admission for first HOT. The pinned
producer HTTP fixture exports the first and second closes for both sides.
At an M30 rollover the current snapshot begins a new admission proof;
older candles can warm indicators but carry no eligibility confirmations. The fixture does not qualify real data acquisition.

The adapter requires contractVersion 1.0.0 and checks the emitted cutoffs,
observation hashes and order-independent snapshot hash against the documented
producer preimages. Hashes provide consistency checks. EMA21 display data is
outside the producer digest. Admission comes from the explicit admission field,
including when the legacy PENDING_ADMISSION temperature is present.
The first HOT classification is evidence only. Operational PnL basis and
operational entry policy remain open.

## Closed M1 touch candidate

The independent `touch-replay.mjs` CLI accepts a version 1 JSON replay on
stdin. Each chronological frame supplies symbol, side, evaluatedAt, a
Compass 1.0.0 response, a final M1 OHLC candle with openAt, closeAt,
availableAt and closed, and a reference marked PRE_INTERVAL_DEV_FIXTURE.
The reference supplies symbol, closeAt, availableAt, ema5 and ema9.
Every timestamp uses canonical UTC milliseconds. The fixture reference
comes from a completed M1 within one minute of the tested interval start
and is available at or before that start. No upstream M1 reference is wired.

The provisional zone interpretation treats the pre-interval EMA5 as the
edge of the ordered EMA5–EMA9 zone on the selected side. The closed candle
range must include that exact edge. The close itself can be outside the zone.
There is no tolerance, breakout, rejection or simulated fill condition.
The decision uses fresh ADMITTED/HOT, valid M15 and current eligibility
from Compass at evaluation time. M1 does not change these fields.
A candle arriving at or after the following M1 close is too late.

Within a replay the first qualifying frame in input order records the
side-independent pair/M5 candidate key. This ordering is for fixture
deduplication and confers no operational precedence. The key creates no
durable reservation. The CLI emits no order, price, or fill. The operational
zone and precedence, PnL basis and entry policy remain open.

From the Trading worktree root run the focused CLI suite:

```sh
node --test trading-core/services/trading-core/dev/white-rabbit/touch-replay.test.mjs
```

### Replay from local PAPER_M1 captures

A frame may supply `paperM1: { history, touch }` in place of `candle` and
`reference`. Each capture is `{ snapshot, capturedAt }`, where snapshot
is one local PAPER_M1 v1 export and capturedAt is the recorder's actual read
time. Record the complete snapshot and timestamp at collection time. The
producer's receivedAt and publishedAt cannot stand in for that read time.
The adapter validates 50 contiguous closed OHLC bars and publication and
capture bounds. It rejects conflicting overlapping OHLC.

History must be captured by touch open and end at that open or one minute
earlier, as in the existing freshness rule. EMA5 and EMA9 are computed on
the 50-bar history window using an SMA seed and the standard
2/(period+1) smoothing factor. This is a bounded DEV calculation.
The touch sample uses the latest bar from its own capture. No request is
made by this CLI.

The producer normally starts processing no earlier than three seconds
into the minute. A historical installed export inspected by metadata
showed its available bar arriving 7.026 s after its close, and the export
publishing 7.030 s after close. The immediately preceding close therefore
cannot be used as an opening reference in that observation. The supported
fallback is the prior snapshot already captured within the existing
one-minute reference-close bound. If that snapshot is unavailable,
expired at capture, or too old, the candidate stays blocked. A single
historical export cannot prove a consumer had read it before touch open.
Paper still needs a paired local capture journal with these timestamps
and suitable Compass snapshots to measure coverage.

## Risk lifecycle experiment 01

Run `sh trading-core/services/trading-core/dev/white-rabbit/run-risk.sh` from this
worktree. Requires the locally pinned Core Docker image. No pull, network, host
database or credentials. The command deletes the disposable SQLite store with
the container. The subprocess opens the first position and exits. The parent
recovers it and checks the same M5 key across sides. The primary key, simulation
acknowledgement and position changes commit together under BEGIN IMMEDIATE.
A veto releases the provisional key. A completed trade retains it. No cumulative cap.
Use one sequential event stream per run. This is a small fixture journal, not a
production repository. The provider is a deterministic fill engine per call.
The SQLite book owns positions, equity and risk across calls. Runtime status
starts paused on recovery. Product and governance scope are synthetic. The
native runtime lifecycle, orchestrator, RiskGateway and simulation provider
come from the image. No production registry or exchange adapter is wired.

Frozen DEV assumptions in risk-policy.mjs precede any holdout. Fixed 1000 USDT
equity, 10 per trade including costs, aggregate planned loss 22, gross marked
notional 900, 550 per predefined group, 3 simultaneous positions. No pyramiding.
Entry quote is a synthetic event at decision after candle availability. Use
the touch bar extreme plus 0.5 ATR14 (Wilder seed on 15 closed M5 bars).
Historical scale check only: BTCUSDT June 23–29 UTC, median absolute next
M5 close change divided by preceding ATR, nearest quarter with minimum 0.25.
No historical arrival times inferred. This diagnostic does not optimize exits.
The remainder is reserved. No historical White Rabbit signal sample was supplied.

Round quantity down to 0.01, minimum 0.01 and 5 USDT. Leverage 2, maximum 3,
maintenance proxy 1%, require initial margin to cover planned loss plus maintenance.
No venue liquidation model. Fees 4 and slippage 3 bps per side on initial notional,
slippage stress 6. No funding. R stays fixed at quantity times stop distance plus
round-trip costs. A/B gross target distances are 2/3/4 times that cost-inclusive
unit loss. C1 alone uses gross price PnL divided by initial margin at fixed 2x,
−10%/+25%, then deducts costs for reporting. No legacy bps references applied.
Exit at first supplied stop-crossing mark (gaps can exceed 1R), target capped
at its level, then optional fresh contrary M15 only in B. M1 alerts and M5
COLD cannot close. Marks remain necessary for protection even without Compass.

Compare identical synthetic signals independently, then in chronological
portfolios. Output includes net USDT, mean net R, profit factor, R distribution,
duration, costs, stops, maximum gross exposure and peak-to-trough USDT drawdown
at supplied marks (worst individual path for isolated mode). Foregone and
avoided are sums of negative and positive B-minus-A differences on matched
signals. These scripted paths test accounting only. Historical validation
requires synchronized scheduled M30, specific Compass snapshots, causal M1
captures, M15, closed M5 ranges and post-decision quotes with availability.
