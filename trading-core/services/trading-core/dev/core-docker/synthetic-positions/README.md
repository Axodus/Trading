# Trading Docker trial through Positions

The integrated candidate is **prepared and unexecuted**. See
[the final composition and image pins](CANDIDATE.md) for the sealed positive
scenario. This document describes the separate CP05 reference preparation.
The reference staging command seals the known Sentinel/Compass, Trading
Core, native Hummingbot and Dashboard inputs. The
Compose reference contains the two CP05 services with established entrypoints.
Its `reference-only` profile is disabled by default. See the
[product integration delta](INTEGRATION.md) for the agreement on the missing
positive path and the offline base archive. The CP05 worker ends at
the planner by design, including when an eligible variant is found. The
simulator and the current-run Positions projection have no runnable services
in this package.

## Static preparation

From this directory, choose a new child of the Axodus state directory.

```bash
python3 -I -B prepare.py /home/axodus/.local/state/axodus/NEW-TRIAL-DIRECTORY \
  --state /home/axodus/.local/state/axodus \
  --native-source /home/axodus/.codex/worktrees/trading-fed-guard/Trading
```

The command uses only the sealed local CP05 inputs, local Git blobs at the
recorded revisions, and the reference evidence. It renders Compose with the
daemon socket disabled. Inside the output directory,
`sha256sum --strict -c SHA256SUMS` verifies the staged files. The all-zero run
ID in the render is for static inspection. A future trial must use a new ID and
an empty private directory. It must preserve the producer-to-Core sequencing,
including the regular 0600 publication file before the Core mount is created.

## Pins and limits

| Stage | Input pinned here | Required for a full run |
|---|---|---|
| Sentinel/Compass | CP01 manifest, 1,463 synthetic M1, 96 M5 and 97 M15 and the exact correlated pair. The Compose reference uses the original Node base digest. | A sealed synthetic scenario that provides the producer, policy and simulator with one coherent input. The CP01 scenario is the negative reference. |
| Trading Core | CP05 image identity and source overlay are distinct pins. The historical build context and permission checks are staged. | A Core image whose reviewed synthetic entrypoint reads the fresh pair, preserves existing policy and carries an eligible proposal through the existing risk decision into the isolated simulator. The CP05 Node and Core digests are historical and must be available or rebuilt with verification before use. |
| Native Hummingbot | Native engine and API source revisions, the ten native/registry blobs verified against NE, the standalone native test source and the PCM receipt manifest. | A sealed simulator image and a binding from this run's admitted proposal to its exact native executor. The NE test has a standalone scenario and stubbed venue boundaries. PCM validates a configuration with an inert receiver. Each proof has a distinct scope. |
| Dashboard / Positions | The existing PS reader and UI reference sealed by their file manifest. | A current-run projection that validates the native result and correlates it to the run, proposal, executor and position. The existing reader only accepts the sealed archived A1-BUY receipt. |

The active `hummingbot/hummingbot-api:latest` image and its PostgreSQL and broker
are outside the trial. The active Sentinel, keeper and lease are also outside
the trial. Keep all trial components non-root with read-only roots, dropped
capabilities, no new privileges and disconnected network namespaces. Use
private, explicitly allowlisted file handoffs. Bind no Docker socket, host
state, account configuration, or published port. Use a disposable local state
store only if the selected Core persistence path requires it.

## Acceptance for the first full synthetic run

1. Start only a separately authorized, newly sealed revision. Verify effective
   image IDs, user, paths, mount directions and isolation. Record a baseline of
   the incumbent identities. The output tree must be fresh and private.
2. The real synthetic producer publishes a correlated pair. The Core verifies
   the bytes, original series, pair digest, observation and synthetic clock.
   Record the run ID, envelope hash, pair digest and planner decision in the
   same run. For a valid refusal, stop there and report **Hummingbot not
   exercised**. Keep the historical CP05 exercise closed.
3. On admission by the existing risk policy, deliver the same proposal to the
   native executor through the isolated simulation boundary. Bind the run ID,
   proposal ID and digest, simulated intent, executor ID and position ID.
   Verify one executor per intent, deduplicated fills, partial-fill handling,
   absolute barriers, close reason and terminal exposure. Deliberately retain
   any unresolved residual and show its reconciliation disposition.
4. Open the existing Dashboard in an isolated viewer. Positions must read
   this run's sealed result and show the same IDs, state, fills, fees,
   exposure, protection and reconciliation. Test rejection of a substituted
   receipt, stale or different run ID and provider events unrelated to the
   proposal. The archived A1-BUY projection is a reference only. Do not use
   the archive to populate the current-run view.
5. Record source and output digests, decision, event sequence, visual Positions
   evidence and the end state. Remove only resources owned by the unique trial
   project after capture. Verify the incumbent container IDs, started times
   and Sentinel lease service status against the initial observation.

The scope is synthetic local simulation with authority `NONE` and financial
dispatch disabled. Source or routing changes needed to close the positive
pins belong to the Trading product delivery. A new entrypoint must preserve
the Core's risk and guard boundaries. The CP05 disposition and the archived
NE/Positions results remain independently verifiable.
