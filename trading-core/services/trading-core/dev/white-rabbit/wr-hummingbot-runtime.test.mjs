import test from 'node:test';
import assert from 'node:assert/strict';
import { createCandleClient, createHummingbotM1Lifecycle } from './wr-hummingbot-runtime.mjs';

function observation() {
  const open = Math.floor(Date.now() / 60000) * 60000 - 60000;
  return { metadata: { receivedAt: new Date().toISOString() }, candles: [{
    metadata: { sourceTimestamp: new Date(open).toISOString() },
    open: '100', high: '102', low: '99', close: '101', volume: '1',
  }] };
}

test('internal client constrains operations and disables redirects', async () => {
  const calls = [];
  const client = createCandleClient({ fetchImpl: async (...args) => {
    calls.push(args); return { ok: true, json: async () => [] };
  } });
  await client.get_candles('binance_perpetual', 'BTCUSDT', '1m', 50);
  assert.equal(calls[0][0], 'http://hummingbot-api:8000/market-data/candles');
  assert.equal(calls[0][1].redirect, 'error');
  assert.equal(JSON.parse(calls[0][1].body).trading_pair, 'BTC-USDT');
  await assert.rejects(client.get_candles('other', 'BTCUSDT', '1m', 50));
  await assert.rejects(client.get_candles('binance_perpetual', 'BTCUSDT', '1m', 51));
  await assert.rejects(client.get_prices());
  assert.equal(calls.length, 1);
});

test('unbound authority never dispatches', async () => {
  const lifecycle = createHummingbotM1Lifecycle({
    provider: { id: 'fixture', getCandleWindow: () => assert.fail('unexpected dispatch') },
    getPositions: () => assert.fail('unexpected read'), getCandidates: () => [],
  });
  lifecycle.start(); await lifecycle.tick();
  assert.equal(lifecycle.status(), 'BLOCKED_SHARED_METER');
  await lifecycle.stop();
});

test('position protection precedes candidates, survives qualification failure and caches', async () => {
  const calls = [], batches = [];
  let qualificationFails = true, priceFails = false, authorized = true;
  const lifecycle = createHummingbotM1Lifecycle({
    provider: { id: 'fixture', async getCandleWindow({ instrument }) {
      calls.push(instrument);
      if (priceFails) throw Error('fixture failure');
      return observation();
    } },
    authority: { isCurrent: () => authorized, withFeedLease: async (_, dispatch) => dispatch() },
    getPositions: async () => ['OLDUSDT'],
    getCandidates: async () => { if (qualificationFails) throw Error('fixture'); return ['NEWUSDT']; },
    onObservation: rows => batches.push(rows),
  });
  lifecycle.start(); await lifecycle.tick();
  assert.equal(lifecycle.status(), 'DEGRADED_QUALIFICATION');
  assert.deepEqual(calls, ['OLDUSDT']);
  qualificationFails = false;
  await lifecycle.tick();
  assert.deepEqual(calls, ['OLDUSDT', 'NEWUSDT']);
  assert.deepEqual(batches.at(-1).map(x => x.priority), ['POSITION', 'CANDIDATE']);
  await lifecycle.tick(); assert.equal(calls.length, 2);
  authorized = false; await lifecycle.tick();
  assert.equal(lifecycle.status(), 'BLOCKED_SHARED_METER');
  authorized = true; priceFails = true; await lifecycle.tick();
  assert.deepEqual(batches.at(-1).map(x => x.status), ['UNAVAILABLE', 'BLOCKED_PROTECTION']);
  await lifecycle.stop(); assert.equal(lifecycle.status(), 'STOPPED');
});
