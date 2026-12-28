# Integrated synthetic Positions candidate

The composition and OCI pins are sealed. The trial has not run. It requires
a separately released window and verified placement of the three pinned OCI
images in the target's local image store. This delivery does not use the live
Sentinel/Compass, Hummingbot API, databases, credentials, volumes or networks.

## Selected case

Rogerinho prepared a deterministic TESTUSDT series with 1,515 synthetic M1
bars. The producer derives the M5 and M15 aggregates from those bytes. The
same source supplies the Core's touch and next quote and the subsequent marks
consumed by the simulator. The sealed A1 advisory is a synthetic rule, bound
to the same source, instrument, side and cutoffs. No model response is assumed.

The predecessor's single trial stopped before publication because 9,800,940
USDT of 24-hour volume was below the existing threshold. This revision uses
409 instead of 400 synthetic base units per M1 bar while preserving every
price and timestamp. The offline selection returned ELIGIBLE/LONG at
10,021,461.15 USDT. The Compass and Core qualification functions accepted the
same-source evidence in a synthetic test envelope. The integrated flow
through the RiskGateway, native simulator and Positions still requires a
separately authorized trial.

The unchanged risk arithmetic found a candidate entry of 60.8, quantity 7.48,
stop 59.55, target 63.47024 and notional 454.784. The first mark above target
in the sealed series is followed by a separate fill frame. These are static
expectations. The producer, binder, planner and RiskGateway must reach their
own decisions during the trial. A refusal remains a valid result with the
native stage unexercised.

## Composition

1. A one-shot producer publishes its correlated pair to a private per-run
   directory. The Core consumes and verifies this publication and its
   underlying series. The existing policy and RiskGateway control proposal
   admission.
2. The Core exchanges two hash-bound requests using private files. The
   separately invoked PCM receiver validates the configuration with the
   native ExecutorService and leaves the executor at NOT_STARTED.
3. The disconnected PositionExecutor driver receives only the admitted
   configuration and a tape from the same run. It uses the existing absolute
   barriers and the native control loop and event forwarders, with an
   in-memory venue. It fills only at a later tape frame. The first case
   requires A1–A3, TEST-USDT, leverage 2 and a completed flat position. Any
   missing terminal evidence fails closed. No execution authority is issued.
4. The Core validates the lifecycle reply before it writes the run receipt.
   The Positions service reads the sealed return and calls the existing
   Dashboard GET /dashboard/data handler without a socket. This verifies the
   same run's data contract. Visual browser acceptance is a separate check
   in the authorized trial.

All five services have no network, published ports or capabilities. They run
with UID/GID 1001:1001, read-only roots and no new privileges. The Core cannot
launch subprocesses. The host-side supervisor invokes only the pinned
one-shot services with private file handoffs. It records logs and tears down
its newly named project while retaining the per-run evidence. It never loads
images or reuses a prior attempt directory.

## Pins and evidence

See [pins.json](pins.json) for the complete image manifest, configuration and
archive digests and for the sealed scenario and source references. The current
bundle is specified by integratedCandidate.path under the Axodus state
directory. Check its SHA256SUMS and the staged SCENARIO.sha256 before the
trial. Both OCI archives were reproduced byte for byte. Syntax, source
integrity, compiled payload hashes and the effective Compose model were
checked without running an application or connecting to the Docker daemon.

revise-volume.py derives the corrected overlay from the pinned predecessor
overlay and verifies that only volume changed in the M1 series.
check-volume-eligibility.mjs evaluates the staged fixture with Node's
permission model and read access to the checker and staging only.
stage-integrated.py reads the revised overlay and the existing
component input pins. build-oci.py writes and verifies the candidate tar
archives. trial-compose.py renders the final Compose from the OCI receipt.
The bundle's execute-isolated.py is the future trial entry point for an
explicitly authorized seal. It requires the pinned images to be locally
available before running.

## PCM and lifecycle marker correction

The corrected-volume trial published CP01 and reached PCM_REQUESTED. Core failed
closed before the simulator received the request. The resealed candidate grants
the Node process read access to the two temporary marker files required as hard
link sources. The runner still rejects duplicate publication, and the probe
verified that unrelated files in /out remain unreadable.

The pinned bundle records the marker probe, scenario verification and matching
offline OCI rebuilds. End-to-end Positions acceptance is pending a new
authorization for the resealed package.
