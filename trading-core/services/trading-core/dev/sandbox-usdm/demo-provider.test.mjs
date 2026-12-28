import assert from 'node:assert/strict';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const root = process.env.AXODUS_COMPILED_ROOT;
if (!root) throw new Error('AXODUS_COMPILED_ROOT_REQUIRED');
const base = join(root, 'trading-core/services/trading-core/src');
const core = {
  InMemoryPostgresClient: (await import(pathToFileURL(join(base, 'repositories/postgres/InMemoryPostgresClient.js')).href)).InMemoryPostgresClient,
  createInMemoryPostgresStorage: (await import(pathToFileURL(join(base, 'repositories/postgres/InMemoryPostgresClient.js')).href)).createInMemoryPostgresStorage,
  PostgresDurableExecutionRepository: (await import(pathToFileURL(join(base, 'repositories/postgres/PostgresDurableExecutionRepository.js')).href)).PostgresDurableExecutionRepository,
  DurableCexExecutionLifecycleService: (await import(pathToFileURL(join(base, 'execution/DurableCexExecutionLifecycleService.js')).href)).DurableCexExecutionLifecycleService,
  ContinuousExecutionRuntime: (await import(pathToFileURL(join(base, 'execution/continuous/ContinuousExecutionRuntime.js')).href)).ContinuousExecutionRuntime,
};
const demo = await import(pathToFileURL(join(root, 'trading-core/services/trading-core/src/execution/providers/binance/ContinuousBinanceDemoProvider.js')).href);
const credentials = { resolveEphemeralMaterial: async () => ({ apiKey: 'fixture-key', apiSecret: 'fixture-secret' }) };

function fixtureTransport({ ambiguous = false, mismatch = false } = {}) {
  const calls = [];
  return {
    calls,
    async get(url, query = {}) {
      calls.push({ method: 'GET', url });
      if (url.endsWith('/fapi/v1/order')) return { status: 200, json: async () => ({
        orderId: 'demo-order-1', clientOrderId: mismatch ? 'wrong-id' : query.origClientOrderId,
        status: 'NEW', origQty: '0.001', executedQty: '0',
      }) };
      return { status: 200, json: async () => [] };
    },
    async post(url, query = {}) {
      calls.push({ method: 'POST', url });
      if (ambiguous) throw new Error('secret transport detail');
      return { status: 200, json: async () => ({ orderId: 'demo-order-1', clientOrderId: query.newClientOrderId,
        status: 'NEW', origQty: query.quantity, executedQty: '0' }) };
    },
    async delete(url, query = {}) {
      calls.push({ method: 'DELETE', url });
      return { status: 200, json: async () => ({ orderId: 'demo-order-1', clientOrderId: query.origClientOrderId,
        status: 'CANCELED', origQty: '0.001', executedQty: '0' }) };
    },
  };
}

function runtime(storage, transport) {
  const db = new core.InMemoryPostgresClient(storage);
  const repo = new core.PostgresDurableExecutionRepository(db);
  const lifecycle = new core.DurableCexExecutionLifecycleService(repo, db);
  const provider = new demo.ContinuousBinanceDemoProvider(credentials, transport);
  return { runtime: new core.ContinuousExecutionRuntime(lifecycle, provider, provider, provider), lifecycle, provider };
}

const options = { attemptId: 'demo-attempt-1', intentId: 'demo-intent-1', correlationId: 'demo-corr-1',
  providerId: demo.CONTINUOUS_BINANCE_DEMO_PROVIDER_ID, connector: demo.CONTINUOUS_BINANCE_DEMO_CONNECTOR,
  market: 'BTCUSDT', symbol: 'BTCUSDT', instrument: 'BTC-USDT', side: 'buy', orderType: 'limit',
  quantity: '0.001', price: '10000', environment: 'sandbox', maxOrderNotional: 20,
  maxTotalRunNotional: 20, maxOutstandingOrders: 1 };

test('Demo provider rejects every non-Demo origin before I/O', () => {
  const transport = fixtureTransport();
  for (const origin of ['https://fapi.binance.com', 'https://testnet.binancefuture.com',
    'http://demo-fapi.binance.com', 'https://demo-fapi.binance.com.evil.test']) {
    assert.throws(() => new demo.ContinuousBinanceDemoProvider(credentials, transport, origin), /Demo provider admits only/);
  }
  assert.equal(transport.calls.length, 0);
});

test('Core durable lifecycle submits once, queries exact identity, cancels and confirms terminal', async () => {
  const storage = core.createInMemoryPostgresStorage();
  const transport = fixtureTransport();
  const { runtime: run, lifecycle } = runtime(storage, transport);
  const submitted = await run.execute(options);
  assert.equal(submitted.status, 'SUBMITTED');
  const queried = await run.reconcile(options.attemptId);
  assert.equal(queried.state, 'reconciled-found');
  const cancelled = await run.cancel(options.attemptId);
  assert.equal(cancelled.state, 'cancelled');
  assert.equal((await lifecycle.get(options.attemptId)).executionClientOrderId, submitted.executionClientOrderId);
  assert.deepEqual(transport.calls.map(call => call.method), ['POST', 'GET', 'DELETE']);
  assert(transport.calls.every(call => call.url.startsWith(demo.BINANCE_DEMO_ORIGIN + '/fapi/')));
});

test('ambiguous POST survives runtime restart with no second POST; mismatch stays indeterminate', async () => {
  const storage = core.createInMemoryPostgresStorage();
  const transport = fixtureTransport({ ambiguous: true, mismatch: true });
  const first = runtime(storage, transport);
  const unknown = await first.runtime.execute(options);
  assert.equal(unknown.status, 'UNKNOWN');
  assert.equal(unknown.durableAttempt.state, 'execution-unknown');
  const restarted = runtime(storage, transport);
  assert.equal((await restarted.runtime.execute(options)).status, 'UNKNOWN');
  assert.equal(transport.calls.filter(call => call.method === 'POST').length, 1);
  const unresolved = await restarted.runtime.reconcile(options.attemptId);
  assert.equal(unresolved.state, 'reconciled-indeterminate');
  assert.equal(transport.calls.filter(call => call.method === 'POST').length, 1);
});
