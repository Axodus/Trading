# Synthetic execution handoff to Positions

**HOLD for the integrated run.** Rogerinho reviewed the source staging from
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
