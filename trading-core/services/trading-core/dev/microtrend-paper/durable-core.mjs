import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire('/app/trading-core/services/trading-core/package.json');
const { Client } = require('pg');
const [bundlePath, limitText] = process.argv.slice(2);
const bundleBytes = readFileSync(bundlePath);
const bundle = JSON.parse(bundleBytes);
const limit = Number(limitText);
assert.equal(bundle.strategyId, 'trend.microtrend.scalper');
assert.equal(bundle.revision, 'microtrend-v3');
assert.equal(bundle.sourceHash, 'dc6e398865a942500c55393d099a61f5ed5b1eee0ad3bfbe4c515edb92e5a034');
assert.ok(Number.isInteger(limit) && limit > 0 && limit <= bundle.decisions.length);
assert.ok(['entry', 'jev'].includes(bundle.scenario));
const core = await import('/app/dist/services/trading-core/trading-core/services/trading-core/src/index.js');
const client = new Client({ host: 'microtrend-pg', user: 'paper', password: 'paper-local', database: 'paper' });
await client.connect();

const runtimeId = `microtrend-v3-dev-paper-${bundle.scenario}`;
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const context = { executionDomain: 'user', userId: 'paper', strategyProductId: 'microtrend-v3-dev-paper',
  runtimeInstanceId: runtimeId, providerId: 'simulation', strategyId: bundle.strategyId };
const lifecycle = new core.RuntimeLifecycleService();
const provider = new core.SimulationProvider({ deterministicPrice: '121' });
const registry = new core.ExecutionProviderRegistry();
registry.register(provider);
const sessions = new core.PaperTradingSessionService({ registry });
const sessionId = `microtrend-session-${limit}`;
let processed = 0;
let replayed = 0;
let fills = 0;
let jevObserved = 0;
try {
  await client.query(`CREATE TABLE IF NOT EXISTS microtrend_dev_runs (
    runtime_id text PRIMARY KEY, strategy_id text NOT NULL, revision text NOT NULL,
    source_hash text NOT NULL, config_hash text NOT NULL, status text NOT NULL, position_qty numeric NOT NULL DEFAULT 0
  )`);
  await client.query(`CREATE TABLE IF NOT EXISTS microtrend_dev_observations (
    runtime_id text NOT NULL, seq integer NOT NULL, candle_hash text NOT NULL,
    decision_hash text NOT NULL, action text NOT NULL, state text NOT NULL,
    jev_result text, status text NOT NULL, PRIMARY KEY(runtime_id, seq)
  )`);
  await client.query(`INSERT INTO microtrend_dev_runs(runtime_id,strategy_id,revision,source_hash,config_hash,status)
    VALUES($1,$2,$3,$4,$5,'PAUSED') ON CONFLICT (runtime_id) DO NOTHING`,
  [runtimeId, bundle.strategyId, bundle.revision, bundle.sourceHash, bundle.configHash]);
  const run = (await client.query('SELECT * FROM microtrend_dev_runs WHERE runtime_id=$1', [runtimeId])).rows[0];
  assert.equal(run.strategy_id, bundle.strategyId);
  assert.equal(run.revision, bundle.revision);
  assert.equal(run.source_hash, bundle.sourceHash);
  assert.equal(run.config_hash, bundle.configHash);
  assert.equal(run.status, 'PAUSED');
  const existing = (await client.query('SELECT * FROM microtrend_dev_observations WHERE runtime_id=$1 ORDER BY seq', [runtimeId])).rows;
  assert.equal([0, bundle.replayBoundary, bundle.decisions.length].includes(existing.length), true);
  const started = await client.query(`UPDATE microtrend_dev_runs SET status='ACTIVE'
    WHERE runtime_id=$1 AND status='PAUSED'`, [runtimeId]);
  assert.equal(started.rowCount, 1);
  lifecycle.register({ id: runtimeId, userId: 'paper', strategyProductId: context.strategyProductId,
    providerId: 'simulation', executionDomain: 'user', status: 'active',
    createdAt: '2026-09-30T00:00:00Z', updatedAt: '2026-09-30T00:00:00Z' });
  if (existing.length) {
    lifecycle.markRecovering(runtimeId);
    lifecycle.recover(runtimeId);
  }
  const session = await sessions.requestSession({ id: sessionId, correlationId: sessionId,
    tenantId: 'paper', requestedBy: 'offline-dev', context,
    connectorConfig: { providerId: 'simulation', providerType: 'simulation', mode: 'paper',
      connectorName: 'simulation-paper', market: 'BTC-USDT' } });
  assert.equal(session.status, 'active');
  let replayPosition = 0;
  for (let i = 0; i < limit; i += 1) {
    const candle = bundle.candles[i];
    const decision = bundle.decisions[i];
    assert.equal(candle.closedAt, decision.closedAt);
    assert.equal(candle.closed, true);
    assert.equal(candle.timeframe, '1m');
    assert.equal(Number(candle.positionQuantity ?? 0), replayPosition);
    const candleHash = hash(candle);
    const decisionHash = hash(decision);
    if (i < existing.length) {
      const prior = existing[i];
      assert.equal(prior.seq, i);
      assert.equal(prior.candle_hash, candleHash);
      assert.equal(prior.decision_hash, decisionHash);
      assert.equal(prior.status, 'COMMITTED');
      if (decision.action === 'ENTER') replayPosition = Number(decision.quantity);
      replayed += 1;
      continue;
    }
    await client.query('BEGIN');
    try {
      const locked = (await client.query('SELECT * FROM microtrend_dev_runs WHERE runtime_id=$1 FOR UPDATE', [runtimeId])).rows[0];
      assert.equal(locked.status, 'ACTIVE');
      assert.equal(Number(locked.position_qty), replayPosition);
      if (decision.action === 'ENTER') assert.equal(Number(locked.position_qty), 0);
      await client.query(`INSERT INTO microtrend_dev_observations
        (runtime_id,seq,candle_hash,decision_hash,action,state,jev_result,status)
        VALUES($1,$2,$3,$4,$5,$6,$7,'RESERVED')`,
      [runtimeId, i, candleHash, decisionHash, decision.action, decision.state, decision.jevResult]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
    if (decision.action === 'ENTER') {
      const result = await sessions.ingestOrder(sessionId, { requestId: `microtrend:${i}`,
        clientOrderId: decision.id, providerId: 'simulation', market: 'BTC-USDT',
        side: decision.side.toLowerCase(), orderType: 'market', quantity: decision.quantity });
      assert.equal(result.fills?.length, 1);
      fills += 1;
      const risk = await new core.PaperRiskDecisionService().evaluate({
        correlationId: `microtrend:${i}`, tenantId: 'paper', executionDomain: 'user', userId: 'paper',
        providerId: 'simulation', strategyId: bundle.strategyId, expectedPrice: '121',
        runtimeHealth: { state: 'healthy' }, providerHealth: { state: 'healthy' },
        strategyHealth: { state: 'healthy' }, telemetryIngestionQuality: { state: 'healthy' },
        fills: result.fills.map((fill) => ({ price: fill.price, quantity: fill.quantity, filledAt: fill.filledAt })),
      });
      assert.equal(risk.every((item) => item.authorizedExecution === false), true);
      await client.query('UPDATE microtrend_dev_runs SET position_qty=$2 WHERE runtime_id=$1', [runtimeId, decision.quantity]);
      replayPosition = Number(decision.quantity);
    } else assert.equal(decision.action, 'NO_ACTION');
    await client.query(`UPDATE microtrend_dev_observations SET status='COMMITTED'
      WHERE runtime_id=$1 AND seq=$2 AND status='RESERVED'`, [runtimeId, i]);
    if (decision.jevResult) jevObserved += 1;
    processed += 1;
  }
  await sessions.pause(sessionId, 'offline proof complete');
  lifecycle.pause(runtimeId);
  await provider.disconnect();
  const paused = await client.query(`UPDATE microtrend_dev_runs SET status='PAUSED'
    WHERE runtime_id=$1 AND status='ACTIVE'`, [runtimeId]);
  assert.equal(paused.rowCount, 1);
  console.log(JSON.stringify({ strategyId: bundle.strategyId, revision: bundle.revision,
    loaded: true, started: session.status, evaluated: processed, replayed,
    simulatedFills: fills, jevObserved, positionQty: (await client.query(
      'SELECT position_qty FROM microtrend_dev_runs WHERE runtime_id=$1', [runtimeId])).rows[0].position_qty,
    stopped: lifecycle.get(runtimeId).runtime.status, persistedStatus: 'PAUSED',
    provider: 'simulation', liveAuthorized: false }));
} finally {
  await provider.disconnect();
  await client.end();
}
