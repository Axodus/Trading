import { NodePostgresClient, PostgresDurableExecutionRepository, DurableCexExecutionLifecycleService } from '../../../../dist/services/trading-core/trading-core/services/trading-core/src/index.js';

const config = { host: 'db', port: 5432, database: 'axodus_demo_one_shot', user: 'axodus_demo_one_shot',
  password: 'local_isolated_db_only', max: 1, maxRetries: 0 };
const tables = [
  `CREATE TABLE IF NOT EXISTS trading_submission_attempts (
    attempt_id text PRIMARY KEY, intent_id text NOT NULL, correlation_id text NOT NULL,
    provider_id text NOT NULL, connector text NOT NULL, market text NOT NULL,
    side text NOT NULL, order_type text NOT NULL, quantity text NOT NULL, price text,
    execution_client_order_id text NOT NULL UNIQUE, state text NOT NULL,
    provider_order_id text, evidence jsonb, last_failure text, version integer NOT NULL,
    created_at text NOT NULL, updated_at text NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS trading_execution_outbox (
    outbox_id text PRIMARY KEY, aggregate_id text NOT NULL, aggregate_version integer NOT NULL,
    event_type text NOT NULL, correlation_id text NOT NULL, payload jsonb,
    created_at text NOT NULL)`,
];

let first;
let second;
try {
  first = await NodePostgresClient.create(config);
  for (const sql of tables) await first.query(sql);
  const one = new DurableCexExecutionLifecycleService(new PostgresDurableExecutionRepository(first), first);
  const attemptId = 'demo-db-offline-smoke-01';
  let stored = await one.get(attemptId);
  if (!stored) {
    stored = await one.createAttempt({ attemptId, intentId: attemptId, correlationId: attemptId,
      providerId: 'binance-perpetual-demo', connector: 'binance-futures-demo', market: 'BTCUSDT',
      side: 'buy', orderType: 'limit', quantity: '0.001', price: '8000' });
    stored = await one.markSubmissionInProgress(attemptId);
    stored = await one.recordUnknown(attemptId, 'offline synthetic ambiguous submission');
  }
  if (stored.state !== 'execution-unknown') throw new Error('OFFLINE_DB_STATE_INVALID');
  await first.close();
  first = undefined;
  second = await NodePostgresClient.create(config);
  const two = new DurableCexExecutionLifecycleService(new PostgresDurableExecutionRepository(second), second);
  const recovered = await two.get(attemptId);
  if (recovered?.state !== 'execution-unknown' || recovered.executionClientOrderId !== stored.executionClientOrderId) {
    throw new Error('OFFLINE_DB_RECOVERY_FAILED');
  }
  console.log(JSON.stringify({ status: 'OFFLINE_DB_RESTART_PASS', durableIdentity: true, publicRequests: 0 }));
} catch {
  console.error('OFFLINE_DB_SMOKE_FAILED');
  process.exitCode = 2;
} finally {
  if (first) await first.close().catch(() => undefined);
  if (second) await second.close().catch(() => undefined);
}
