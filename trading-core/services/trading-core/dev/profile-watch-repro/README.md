# Reproduce Profile Watch offline

From the Trading repository root, run:

```sh
bash trading-core/services/trading-core/dev/profile-watch-repro/run.sh e2e
bash trading-core/services/trading-core/dev/profile-watch-repro/run.sh integrated
```

Use Linux with Node.js, Bash, Git, tar, sha256sum, unshare, iproute2, and
unprivileged user and network namespaces enabled. The runner exports the
pinned commit into a temporary directory, verifies and supplies the missing
dependencies, and enables only loopback in a new network namespace. Namespace
setup must succeed before tests run. The runner removes its temporary export
on exit. No package download or Docker is needed.

| Suite | Commit | Expected |
| --- | --- | --- |
| Profile Watch E2E | `379970d` | 12 passing tests |
| Profile Watch, bounded cycle and five-pair allocation | `62ddb11` | 25 passing tests |

The files in `support/` are byte-for-byte replay dependencies from the
validated Three-Close package (archive SHA-256
`54e142c07943c26031c11324c9bb2da73ace04a6cad92dd2dca44d582fcbfada`).
The three JavaScript files are the compiled market data modules expected
under `dist-test`. The offline selector fills the missing import in the
E2E commit. The integration commit supplies its own selector. These copies
serve the pinned fixture suites.
