# Trading Dashboard read-only DEV

The Visual baseline is Design `trading-dashboard-v01` (Overview, Strategies, Positions).
The Core serves the dashboard at `/dashboard` and the read model at `/dashboard/data`.
The M15 reader validates the Sentinel/Compass contracts; the position query is
independent and reads the latest recorded simulation snapshots only. Snapshot
timestamps are shown. Missing snapshots are unavailable, not zero positions.

## Loopback preview

From the repository root:

```sh
env -i PATH="$PATH" AXODUS_CORE_DEV_MODE=simulation_only TRADING_ENV=local \
  AXODUS_WR_QUALIFICATION_READS=1 AXODUS_WR_QUALIFICATION_PROFILE=M15 \
  AXODUS_DASHBOARD_PORT=4197 node trading-core/services/trading-core/dev/core-docker/core-dev-worker.mjs --qualification-preview
```

Open http://127.0.0.1:4197/dashboard . This preview reads the existing local
4177 intelligence endpoint and does not initialize PostgreSQL or execution.
Without an explicitly configured read-only database connection, positions are unavailable in preview.
The normal Core worker supplies its independent PostgreSQL reader. Stop the preview with Ctrl+C.
No M1 transport, paper session, or order gate is enabled by this command.

## Validation receipt

The authorized DEV browser review confirmed the read-only Dashboard rendered
current White Rabbit qualifications and freshness, with entry disabled.
The independent PostgreSQL read completed successfully and displayed an empty
position set. This receipt is a reported point-in-time observation; no market
rows, position records, connection details, or browser logs are included.

Preview requires the existing PostgreSQL client dependency and explicitly
configured read-only database access to display recorded positions. Without it,
the preview reports UNAVAILABLE. The normal Core worker supplies the independent
reader. Never include connection credentials in a publication.
