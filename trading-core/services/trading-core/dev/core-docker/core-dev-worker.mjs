import { createServer } from 'node:http';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  DatabaseConnectionManager, DatabaseHealthService, MigrationRunner,
  PostgresBootstrapService, PostgresTradingEventRepository,
  SimulationProvider, RiskGateway,
} from '../../../../dist/services/trading-core/trading-core/services/trading-core/src/index.js';
import { createLocalTradingDatabaseConfig } from '../../../../dist/services/trading-core/trading-core/services/trading-core/src/config/TradingDatabaseConfig.js';
import { createNodePostgresEnvConfig } from '../../../../dist/services/trading-core/trading-core/services/trading-core/src/config/PostgresEnvConfig.js';
import { NodePostgresClient } from '../../../../dist/services/trading-core/trading-core/services/trading-core/src/repositories/postgres/NodePostgresClient.js';

if (process.env.AXODUS_CORE_DEV_MODE !== 'simulation_only' || process.env.TRADING_ENV !== 'local') {
  throw new Error('CORE_DEV_SIMULATION_ONLY_REQUIRED');
}
for (const key of Object.keys(process.env)) {
  if (/BINANCE|API_KEY|API_SECRET|PRIVATE_KEY|WALLET/i.test(key)) throw new Error('CORE_DEV_EXCHANGE_ENV_FORBIDDEN');
}

const migrations = readdirSync('migrations').filter(x => x.endsWith('.sql')).sort()
  .map(id => ({ id, sql: readFileSync(join('migrations', id), 'utf8') }));
const runtime = createLocalTradingDatabaseConfig(process.env, migrations);
const client = await NodePostgresClient.create(createNodePostgresEnvConfig(process.env));
const connection = new DatabaseConnectionManager({ client, database: runtime.database });
const migrationRunner = new MigrationRunner(client);
const health = new DatabaseHealthService(connection, migrationRunner);
const bootstrap = new PostgresBootstrapService(connection, migrationRunner, health);
const provider = new SimulationProvider({ deterministicPrice: '100' });
const risk = new RiskGateway(false);
const repository = new PostgresTradingEventRepository(client);
let server;
try {
  const initial = await bootstrap.bootstrap();
  if (initial.health.status === 'unhealthy') throw new Error('CORE_DEV_BOOTSTRAP_UNHEALTHY');
  const smoke = spawnSync(process.execPath, ['--experimental-strip-types', 'scripts/smoke-local-postgres.ts'],
    { encoding: 'utf8', timeout: 30_000, env: process.env });
  if (smoke.status !== 0 || JSON.parse(smoke.stdout).ok !== true) throw new Error('CORE_DEV_DATABASE_SMOKE_FAILED');
  await provider.connect();
  server = createServer(async (request, response) => {
    const send = (code, payload) => { response.writeHead(code, { 'content-type': 'application/json' }); response.end(`${JSON.stringify(payload)}\n`); };
    if (request.method === 'GET' && request.url === '/ready') {
      try {
        await connection.connect();
        const state = await health.check(runtime.database);
        const status = await provider.getStatus();
        const safe = state.status !== 'unhealthy' && status.connected && status.type === 'simulation';
        return send(safe ? 200 : 503, { ready: safe, database: state.status, provider: status.type,
          realOrderGate: 'CLOSED' });
      } catch { return send(503, { ready: false, realOrderGate: 'CLOSED' }); }
    }
    if (request.method === 'POST' && request.url === '/smoke') {
      try {
        const id = `core-dev-${Date.now()}`;
        const requestOrder = { requestId: id, providerId: 'simulation', market: 'SYNTH-USDT',
          side: 'buy', orderType: 'market', quantity: '0.1' };
        const gate = await risk.check({ request: requestOrder });
        if (gate.status !== 'rejected') throw new Error('REAL_ORDER_GATE_NOT_CLOSED');
        const result = await provider.executeOrder(requestOrder);
        await provider.cancelOrder({ requestId: `${id}-cancel`, providerId: 'simulation',
          providerOrderId: result.providerOrderId, reason: 'dev-smoke' });
        await repository.append({ id, type: 'EXECUTION_REQUESTED', occurredAt: new Date().toISOString(),
          correlationId: id, source: 'core', userId: 'dev-sim-user', strategyId: 'dev-simulation',
          strategyProductId: 'dev-simulation', runtimeInstanceId: 'dev-core-worker',
          payload: { providerId: 'simulation', mock: true, simulationOnly: true, tenantId: 'dev-sim' } });
        const replay = await repository.replayByCorrelationId(id);
        return send(replay.length === 1 ? 200 : 503, { ok: replay.length === 1,
          provider: 'simulation', syntheticFillCount: result.fills?.length ?? 0,
          syntheticCancel: true, durableReplayCount: replay.length, realOrderGate: 'CLOSED' });
      } catch { return send(503, { ok: false, realOrderGate: 'CLOSED' }); }
    }
    return send(404, { error: 'NOT_FOUND' });
  });
  server.listen(4319, '127.0.0.1');
  process.stdout.write('CORE_DEV_WORKER_READY simulation-only\n');
} catch (error) {
  await provider.disconnect().catch(() => {});
  await bootstrap.shutdown().catch(() => {});
  throw error;
}
const shutdown = async () => { server.close(); await provider.disconnect(); await bootstrap.shutdown(); };
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
