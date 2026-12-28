# Trading Core standalone DEV simulation

From the reconstruction checkout root, start the isolated PostgreSQL and Core worker, wait for both health checks, then exercise a synthetic fill/cancel and durable replay:

```bash
docker compose -f docker-compose.core-dev.yml up -d --build --wait && docker compose -f docker-compose.core-dev.yml exec -T core node scripts/core-dev-smoke.mjs
```

Inspect status with `docker compose -f docker-compose.core-dev.yml ps`. Stop only this project with `docker compose -f docker-compose.core-dev.yml down` (no `-v`; the dedicated database volume remains). The Core worker runs migrations and the existing local database smoke at startup, then holds the actual `SimulationProvider`, a fail-closed `RiskGateway`, and a live database connection. Its private loopback readiness endpoint is health-checked inside the container. The fixed `/smoke` action executes only the simulation provider, cancels the synthetic order and verifies a persisted/replayed event. It cannot select an exchange provider or accept an order payload.

The Compose project and network are separate from Sentinel. The network is internal, neither service publishes a port, and the Core image copies only the required service sources, contracts, migrations and local simulation scripts. No workspace `.env` is included. No authenticated balance or exchange order test is part of this profile.

Acceptance: both containers healthy; smoke prints `ok:true`, `provider:simulation`, one synthetic fill and durable replay, `realOrderGate:CLOSED`; existing database smoke reports `simulationOnly:true`, `liveTradingEnabled:false` and repository readiness. This is a local DEV process, not a production Core deployment or strategy runtime.
