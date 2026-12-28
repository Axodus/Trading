import assert from 'node:assert/strict';
import test from 'node:test';
import { InMemoryPostgresClient, createInMemoryPostgresStorage } from '../../../../dist/services/trading-core/trading-core/services/trading-core/src/repositories/postgres/InMemoryPostgresClient.js';
import { runDemoLifecycle } from './demo-lifecycle.mjs';

function fixture({ postStatus = 200 } = {}) {
  const calls = [];
  let cancelled = false;
  const transport = {
    calls,
    async get(url, query = {}) {
      calls.push({ method: 'GET', url });
      if (url.endsWith('/exchangeInfo')) return { status: 200, json: async () => ({ symbols: [{ symbol: 'BTCUSDT', status: 'TRADING', filters: [
        { filterType: 'PRICE_FILTER', tickSize: '0.1' },
        { filterType: 'LOT_SIZE', minQty: '0.001', stepSize: '0.001' },
        { filterType: 'MIN_NOTIONAL', notional: '5' },
      ] }] }) };
      if (url.endsWith('/premiumIndex')) return { status: 200, json: async () => ({ markPrice: '10000' }) };
      if (url.endsWith('/openOrders')) return { status: 200, json: async () => [] };
      if (url.endsWith('/positionRisk')) return { status: 200, json: async () => [] };
      if (url.endsWith('/order')) return { status: 200, json: async () => ({ orderId: 'demo-1',
        clientOrderId: query.origClientOrderId, status: cancelled ? 'CANCELED' : 'NEW',
        origQty: '0.001', executedQty: '0' }) };
      throw new Error('unexpected path');
    },
    async post(url, query) {
      calls.push({ method: 'POST', url, timeInForce: query.timeInForce });
      return { status: postStatus, json: async () => ({ orderId: 'demo-1', clientOrderId: query.newClientOrderId,
        status: 'NEW', origQty: query.quantity, executedQty: '0' }) };
    },
    async delete(url, query) {
      calls.push({ method: 'DELETE', url });
      cancelled = true;
      return { status: 200, json: async () => ({ orderId: 'demo-1', clientOrderId: query.origClientOrderId,
        status: 'CANCELED', origQty: '0.001', executedQty: '0' }) };
    },
  };
  return transport;
}

const credential = { resolveEphemeralMaterial: async () => ({ apiKey: 'fixture', apiSecret: 'fixture' }) };
const balance = async () => ({ status: 'SIGNED_BALANCE_OK' });

test('one Core Demo lifecycle reaches confirmed terminal and replay cannot POST again', async () => {
  const storage = createInMemoryPostgresStorage();
  const transport = fixture();
  const first = await runDemoLifecycle({ database: new InMemoryPostgresClient(storage), transport, credential, balance });
  assert.equal(first.code, 'DEMO_TERMINAL_CONFIRMED');
  assert.equal(first.state, 'cancelled');
  assert.equal(transport.calls.find(call => call.method === 'POST').timeInForce, 'GTX');
  const second = await runDemoLifecycle({ database: new InMemoryPostgresClient(storage), transport, credential, balance });
  assert.equal(second.code, 'DEMO_TERMINAL_CONFIRMED');
  assert.equal(transport.calls.filter(call => call.method === 'POST').length, 1);
});

test('ambiguous HTTP 503 resolves through exact lookup without second submission', async () => {
  const storage = createInMemoryPostgresStorage();
  const transport = fixture({ postStatus: 503 });
  const result = await runDemoLifecycle({ database: new InMemoryPostgresClient(storage), transport, credential, balance });
  assert.equal(result.code, 'DEMO_TERMINAL_CONFIRMED');
  assert.equal(transport.calls.filter(call => call.method === 'POST').length, 1);
});

test('mismatched exact lookup cannot falsely confirm terminal', async () => {
  const storage = createInMemoryPostgresStorage();
  const transport = fixture();
  const original = transport.get;
  transport.get = async (url, query) => url.endsWith('/order')
    ? { status: 200, json: async () => ({ orderId: 'demo-1', clientOrderId: 'wrong-id', status: 'NEW' }) }
    : original(url, query);
  const result = await runDemoLifecycle({ database: new InMemoryPostgresClient(storage), transport, credential, balance });
  assert.equal(result.code, 'DEMO_ORDER_UNRESOLVED');
  assert.equal(transport.calls.filter(call => call.method === 'POST').length, 1);
});
