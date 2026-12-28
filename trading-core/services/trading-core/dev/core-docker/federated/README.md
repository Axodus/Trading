# White Rabbit M1 integrated DEV release

The images contain the merged read-only Dashboard, Core worker and restricted
Hummingbot candle API. The release defaults to a closed M1 gate and does not
contain operational policy, tokens or exchange credentials. The internal network
has no published ports. No service is started by the build.

## Build

From a clean checkout with the pinned hummingbot-api and tradingbot submodules
initialized, and the pinned WP-00 images and postgres:16-alpine available locally:

```sh
python3 trading-core/services/trading-core/dev/core-docker/federated/build-release.py /path/to/new-release
```

The build acquires only npm lockfile packages from the npm registry. Docker build
steps and the wheel builder run with networking disabled. The selected wheel is
identified by its actual SHA, not assumed equal to earlier wheels. The output
contains images.tar, manifest.json and compose.yml. Verify the tar SHA against
manifest.json before loading. The build requires Docker BuildKit and the local
wp00-canonical-market:locked tag to match the pinned image ID.

## Installation and rollback (only after operational authorization)

Use a new isolated Compose project and its own database volume. Never reuse an
active project name or volume. Verify the manifest and image IDs after loading:

```sh
sha256sum images.tar
docker load -i images.tar
docker image inspect --format '{{.Id}}' <image-tag>
```

Supply a private environment file outside the repository with WR_CORE_IMAGE,
WR_API_IMAGE and WR_POSTGRES_IMAGE set to the manifest image IDs, and a fresh
WR_DB_PASSWORD for the isolated database. Check the project is not already in
use. Installation is intentionally not run by the build:

```sh
docker compose --env-file /private/path/release.env -p axodus-wr-m1-candidate -f compose.yml config --quiet
docker compose --env-file /private/path/release.env -p axodus-wr-m1-candidate -f compose.yml up -d --pull never
```

Rollback stops only this isolated project and preserves its database volume:

```sh
docker compose --env-file /private/path/release.env -p axodus-wr-m1-candidate -f compose.yml down
```

The candidate cannot acquire market data: the gate is disabled, no policy or
token is provisioned, and the network is internal. Enabling acquisition requires
a separately authorized, verified policy, scoped token, deployment identity and
approved egress topology. The current Core Sentinel URL is loopback 4177; access
from an isolated container to the authorized producer must be resolved before
operational acceptance. Do not change active services or expose host ports to
work around this. Dashboard is available inside Core at /dashboard; no host
publication is configured. No paper or live execution is enabled.
