# White Rabbit M30 qualification recovery

The original local baseline is `bc57a06c59032796b88182562de9d02c9e350a10`.
This public recovery is a scoped reconstruction on `dev`, not that commit
or its full tree. The qualification reader and its focused test are copied
from the baseline; the standalone DEV worker exposes the same reader through
`GET /qualification`. The existing Compass adapter is reused unchanged.

The reader is off unless `AXODUS_WR_QUALIFICATION_READS=1` and an absolute
trusted read-only projection script is configured via
`AXODUS_WR_READ_ONCE_PATH`. The script must return the White Rabbit projection,
not generic Compass data. Sentinel is read from its existing local GET route;
the reader checks the snapshot again after reading the projection. The endpoint
returns `entryAllowed:false` and does not authorize execution. No service or
script is provisioned by this change. Container use requires an independently
authorized read-only route to the projection; none is added here.

Validate offline from the repository root:

```bash
node --test trading-core/services/trading-core/dev/white-rabbit/qualified-candidates.test.mjs
node --check trading-core/services/trading-core/dev/core-docker/core-dev-worker.mjs
```

The recovery excludes the original history's operational provisioning,
Shared Meter, runtime installation and unrelated execution changes. It does
not establish live qualification, market access or paper readiness. Revert
this change to remove the DEV reader and route; no service state is migrated.
