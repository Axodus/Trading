import { readDedicatedCredentials, signedBalance } from './one-shot.mjs';
import { DemoOnlyTransport } from './demo-transport.mjs';
import { randomUUID } from 'node:crypto';
import {
  ContinuousExecutionRuntime, DurableCexExecutionLifecycleService,
  NodePostgresClient, PostgresDurableExecutionRepository,
  deriveMinimumValidLimitOrder,
} from '../../../../dist/services/trading-core/trading-core/services/trading-core/src/index.js';
import {
  ContinuousBinanceDemoProvider, CONTINUOUS_BINANCE_DEMO_PROVIDER_ID,
  CONTINUOUS_BINANCE_DEMO_CONNECTOR,
} from '../../../../dist/services/trading-core/trading-core/services/trading-core/src/execution/providers/binance/ContinuousBinanceDemoProvider.js';

const ATTEMPT = 'axodus-demo-single-order-01';
const MAX_NOTIONAL = 250;
const credentialSource = { resolveEphemeralMaterial: async () => readDedicatedCredentials() };
const schema = [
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

function safeResult(code, state, extra = {}) {
  return { environment: 'BINANCE_USDM_DEMO', code, state, attempt: ATTEMPT, ...extra };
}

export async function runDemoLifecycle({ database, transport, credential = credentialSource, balance = signedBalance } = {}) {
  if (!database) throw new Error('DEMO_ISOLATED_DATABASE_REQUIRED');
  if (!transport) throw new Error('DEMO_TRANSPORT_REQUIRED');
  for (const sql of schema) await database.query(sql);
  const repo = new PostgresDurableExecutionRepository(database);
  const lifecycle = new DurableCexExecutionLifecycleService(repo, database);
  const provider = new ContinuousBinanceDemoProvider(credential, transport);
  const runtime = new ContinuousExecutionRuntime(lifecycle, provider, provider, provider);
  const material = await credential.resolveEphemeralMaterial();
  const balanceResult = await balance({ ...material, environment: 'BINANCE_USDM_DEMO' });
  if (balanceResult.status !== 'SIGNED_BALANCE_OK') throw new Error('DEMO_BALANCE_NOT_VERIFIED');

  let current = await lifecycle.get(ATTEMPT);
  if (!current) {
    const venue = await provider.getVenueSnapshot();
    const prepared = deriveMinimumValidLimitOrder(venue.rules, venue.referencePrice * 0.98,
      MAX_NOTIONAL, 'axd-demo-preflight-01', 'BUY');
    const result = await runtime.execute({
      attemptId: ATTEMPT, intentId: ATTEMPT, correlationId: randomUUID(),
      providerId: CONTINUOUS_BINANCE_DEMO_PROVIDER_ID, connector: CONTINUOUS_BINANCE_DEMO_CONNECTOR,
      market: 'BTCUSDT', symbol: 'BTCUSDT', instrument: 'BTC-USDT', side: 'buy', orderType: 'limit',
      quantity: String(prepared.quantity), price: String(prepared.price), environment: 'sandbox',
      maxOrderNotional: MAX_NOTIONAL, maxTotalRunNotional: MAX_NOTIONAL, maxOutstandingOrders: 1,
    });
    current = result.durableAttempt;
  }
  if (current.state === 'submission-in-progress') {
    current = await lifecycle.recordUnknown(ATTEMPT, 'Recovered after interrupted submission');
  }
  if (current.state === 'execution-unknown' || current.state === 'provider-acknowledged') {
    current = await runtime.reconcile(ATTEMPT);
  }
  if (current.state === 'reconciled-found') current = await runtime.cancel(ATTEMPT);
  if (current.state === 'cancel-requested' || current.state === 'cancellation-unknown') {
    current = await runtime.reconcile(ATTEMPT);
  }
  if (current.state !== 'cancelled') return safeResult('DEMO_ORDER_UNRESOLVED', current.state,
    { clientOrderId: current.executionClientOrderId });

  const exact = await provider.reconcileByClientOrderId({
    attemptId: ATTEMPT, providerId: CONTINUOUS_BINANCE_DEMO_PROVIDER_ID,
    connector: CONTINUOUS_BINANCE_DEMO_CONNECTOR, market: 'BTCUSDT',
    executionClientOrderId: current.executionClientOrderId, requestedAt: new Date().toISOString(),
  });
  const open = await provider.getOpenOrders('BTCUSDT');
  const positions = await provider.getPositions('BTCUSDT');
  if (exact.outcome !== 'found' || exact.evidence?.providerStatus !== 'CANCELED' ||
      Number(exact.evidence?.filledQuantity ?? NaN) !== 0 ||
      open.some(order => order.clientOrderId === current.executionClientOrderId) || positions.length !== 0) {
    return safeResult('DEMO_TERMINAL_NOT_CONFIRMED', current.state,
      { clientOrderId: current.executionClientOrderId });
  }
  return safeResult('DEMO_TERMINAL_CONFIRMED', current.state, { ordersSubmitted: 1, openOwnOrders: 0, positions: 0 });
}

if (process.argv[1]?.endsWith('/demo-lifecycle.mjs')) {
  let database;
  try {
    if (process.argv.length !== 3 || process.argv[2] !== '--demo-once' ||
        process.env.AXODUS_DEMO_ORDER_OPT_IN !== 'ONE_SHOT') throw new Error('DEMO_ONE_SHOT_GATE_CLOSED');
    database = await NodePostgresClient.create({ host: 'db', port: 5432, database: 'axodus_demo_one_shot',
      user: 'axodus_demo_one_shot', password: 'local_isolated_db_only', max: 1, maxRetries: 0 });
    const result = await runDemoLifecycle({ database, transport: new DemoOnlyTransport() });
    console.log(JSON.stringify(result));
    if (result.code !== 'DEMO_TERMINAL_CONFIRMED') process.exitCode = 2;
  } catch {
    let state = 'NOT_OBSERVED';
    let clientOrderId;
    if (database) {
      try {
        const query = await database.query('SELECT state, execution_client_order_id FROM trading_submission_attempts WHERE attempt_id = $1', [ATTEMPT]);
        state = String(query.rows[0]?.state ?? 'NOT_CREATED');
        clientOrderId = query.rows[0]?.execution_client_order_id;
      } catch { state = 'UNAVAILABLE'; }
    }
    console.error(JSON.stringify(safeResult('DEMO_ONE_SHOT_UNRESOLVED_OR_BLOCKED', state,
      clientOrderId ? { clientOrderId } : {})));
    process.exitCode = 2;
  } finally { if (database) await database.close().catch(() => undefined); }
}
