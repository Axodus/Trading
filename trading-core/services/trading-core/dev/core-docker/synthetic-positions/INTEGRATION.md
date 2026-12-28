# Synthetic execution handoff to Positions

This records the initial component handoff. See [the final candidate](CANDIDATE.md)
for the integrated preparation over these components. Rogerinho reviewed the source staging from
`91c89834591cd5ad726c6e69f5542260e4892b98` and confirmed the missing links below.
The accepted CP05 negative path, the independent native simulation and the
historical Positions projection remain reusable as separate evidence.
The original 1,154-file staging and its manifest remain the record of that
preparation.

## Agreed integration delta

1. **Trading Core.** Keep the existing CP05 `--synthetic-causal` entrypoint as
   the negative reference. The new DEV entrypoint consumes a single published
   Sentinel/Compass envelope and binds the run ID, byte digest, pair digest,
   series identity, observation and synthetic clock. Reuse the binder, planner
   and existing policy. An independently sealed synthetic scenario must supply
   consistent M15/M5/M1 observations, eligible advisory evidence and the
   lifecycle event tape at the matching times. A fresh V2 proposal may continue
   only after admission by the existing RiskGateway. A legitimate refusal,
   missing advisory or expiry terminates the case with the simulator
   `NOT_EXERCISED`.
2. **Native simulator.** Reuse the PCM serialization and validation and the
   native PositionExecutor lifecycle exercised in NE. The disconnected DEV
   adapter consumes the configuration of this run's admitted proposal. It
   binds run ID, pair digest, proposal ID and digest, intent ID, configuration
   digest, executor ID and position ID. It returns the simulated events and
   fills under the same identity, deduplicates fills and preserves residual
   exposure and reconciliation. Keep `authority=NONE` and financial dispatch
   disabled. Transfer via private local handoffs. The installed Hummingbot API
   and its network and databases are outside the trial.
3. **Positions.** Use the existing Dashboard route and Positions UI with a
   current-run reader that validates the receipt against the expected identity
   and digests bound by the Core. Show the run's fills, costs, protection,
   close reason, exposure and reconciliation. Missing, malformed, stale or
   mismatched evidence must produce an unavailable current-run view. Keep
   the archived A1-BUY reader and dataset in their historical role.

Rogerinho owns the product boundary and the current-run projection. The
infrastructure handoff needs the reviewed source revisions and manifests, the
single synthetic scenario with its seal, and the packaging entrypoints before
a positive Compose and its final image digests can be produced.

## Image pin status

| Role | Verified reference | Final candidate requirement |
| --- | --- | --- |
| Synthetic producer | Node 26.13.1 Linux amd64 OCI `40168539…` from the preserved `base26.tar`. Its archive SHA-256, config digest and four layer digests were verified by reading the file. | Seal the producer entrypoint and the scenario with the accepted Node runtime. |
| Trading Core | The same Node OCI is the original CP05 build base. `98267f5a…` is the historical CP05 Core image. | Record the manifest and config digests of the image with the new synthetic admission and result handoffs. |
| Hummingbot simulation | Native engine `3a28e762…`, API registry reference `d171a714…`, and NE simulation source `99fe3c45…`. | Pin the isolated simulator base, dependency bytes and emitted OCI manifest and config. |
| Positions | Historical dashboard and reader manifest `3376b66b…`. | Pin the current-run reader and assets against the image that serves them. If delivered inside the Core image, seal that same image and the asset manifest. |

The complete archive and source pins are in [pins.json](pins.json). The four
positive-run entries remain unset because corresponding candidate artifacts
have not been delivered. Archive verification was offline. There was no image
import, build, pull, container start, or change to the workstation runtime.

## Implemented and packaged components

Rogerinho's sealed overlay implements the V2/PCM-to-lifecycle exchange
contract and current-run Positions projection. The overlay rejects responses
from another run, identity or plan mismatches, duplicate fills and closes
larger than opened exposure. The existing dashboard uses the current-run
projection when supplied by the Core. The historical projection stays
separate.

The selected CP05 case remains the negative control. Its sealed series and
pair produce a legitimate rejection under the existing policy. The VI/PCM
case and the NE event tape are independent references. They cannot provide
a positive CP05 continuation. A positive scenario still needs a single
provenance and timeline through its series, advisory and simulator events.

Two OCI component archives are recorded in [pins.json](pins.json) with stage
`COMPONENTS_HOLD`. The Core archive packages the current Positions sources
and retains the CP05 planner-only entrypoint. The native archive packages the
original, disconnected PCM receiver and its sixteen engine/API sources, with
the pinned Python 3.12 and Pydantic inputs. The receiver validates the native
configuration and leaves the executor in `NOT_STARTED`. These archives have
no positive trial image assignment.

`stage-components.py STATE OUTPUT` stages from the pinned references and
overlay without invoking application code. `build-oci.py --base BASE
--input INPUT_JSON --input-sha256 SHA256 OUTPUT` writes both archives from
that staged input. Use fresh output paths. The receipts record OCI manifest,
configuration and archive digests. Twice-assembled bytes matched. The
verification also checked the OCI layers, ownership and modes, entrypoint
syntax and availability of the selected Python shared libraries in the base
layers. The archives were never imported or started.

For final trial pins, the remaining product work is the worker invocation
of the admitted-proposal exchange, a native driver for the resulting dynamic
configuration and its event tape, and the Core-owned validated result passed
to Positions. Those steps must share the same new scenario and identifiers.
