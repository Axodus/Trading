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
  const authority = { authorizeFeed: ({symbol, priority}) => ({policyId:'p1',policySha256:'a'.repeat(64),
    instanceId:'dev-one',symbol,priority}) };
  const client = createCandleClient({ authority, marketDataToken:'offline-fixture-token', fetchImpl: async (...args) => {
    calls.push(args); return { ok: true, json: async () => [] };
  } });
  await client.get_candles('binance_perpetual', 'BTCUSDT', '1m', 50, 'P1');
  assert.equal(calls[0][0], 'http://hummingbot-api:8000/market-data/candles');
  assert.equal(calls[0][1].redirect, 'error');
  assert.equal(calls[0][1].headers.authorization, 'Bearer offline-fixture-token');
  assert.equal(calls[0][1].headers['x-axodus-fed-policy-id'], 'p1');
  assert.equal(calls[0][1].headers['x-axodus-fed-policy-sha256'], 'a'.repeat(64));
  assert.deepEqual(JSON.parse(calls[0][1].body), {connector_name:'binance_perpetual',trading_pair:'BTC-USDT',
    interval:'1m',max_records:50,transport_priority:'P1'});
  await assert.rejects(client.get_candles('other', 'BTCUSDT', '1m', 50));
  await assert.rejects(client.get_candles('binance_perpetual', 'BTCUSDT', '1m', 51));
  const noAuth = createCandleClient({authority,marketDataToken:'',fetchImpl:async()=>assert.fail('no dispatch')});
  await assert.rejects(noAuth.get_candles('binance_perpetual','BTCUSDT','1m',50,'P1'), /FED_MARKET_DATA_TOKEN_REQUIRED/);
  await assert.rejects(client.get_prices());
  assert.equal(calls.length, 1);
});

test('unbound authority never dispatches', async () => {
  const lifecycle = createHummingbotM1Lifecycle({
    provider: { id: 'fixture', getCandleWindow: () => assert.fail('unexpected dispatch') },
    getPositions: () => assert.fail('unexpected read'), getCandidates: () => [],
  });
  lifecycle.start(); await lifecycle.tick();
  assert.equal(lifecycle.status(), 'BLOCKED_FEDERATED_POLICY');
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
    authority: { isCurrent: () => authorized, authorizeFeed: () => ({policyId:'fixture'}) },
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
  assert.equal(lifecycle.status(), 'BLOCKED_FEDERATED_POLICY');
  authorized = true; priceFails = true; await lifecycle.tick();
  assert.deepEqual(batches.at(-1).map(x => x.status), ['UNAVAILABLE', 'BLOCKED_PROTECTION']);
  await lifecycle.stop(); assert.equal(lifecycle.status(), 'STOPPED');
});

test('P0 capacity is protected and P1/P2 are capped before transport', async () => {
  const seen = [];
  const lifecycle = createHummingbotM1Lifecycle({
    provider: { id:'fixture', async getCandleWindow({instrument,transportPriority}) {
      seen.push([instrument,transportPriority]); return observation();
    } },
    authority:{isCurrent:()=>true,authorizeFeed:({priority})=>({policyId:'fixture',priority})},
    getPositions:async()=>['POS1USDT','POS2USDT'],
    getCandidates:async()=>[
      ...Array.from({length:7},(_,i)=>({symbol:`P${i}USDT`,priority:'P1'})),
      ...Array.from({length:3},(_,i)=>({symbol:`Q${i}USDT`,priority:'P2'})),
    ],
  });
  lifecycle.start(); await lifecycle.tick();
  assert.deepEqual(seen.slice(0,2), [['POS1USDT','P0'],['POS2USDT','P0']]);
  assert.equal(seen.filter(([,priority])=>priority==='P1').length,5);
  assert.equal(seen.filter(([,priority])=>priority==='P2').length,2);
  assert.equal(seen.length,9);
  await lifecycle.stop();
});

test('position count above the initial target keeps every P0 feed and blocks candidates', async () => {
  const seen=[];
  const lifecycle=createHummingbotM1Lifecycle({
    provider:{id:'fixture',async getCandleWindow({instrument,transportPriority}){
      seen.push([instrument,transportPriority]);return observation();
    }},
    authority:{isCurrent:()=>true,authorizeFeed:()=>({policyId:'fixture'})},
    getPositions:async()=>['AUSDT','BUSDT','CUSDT','DUSDT'],
    getCandidates:async()=>['NEWUSDT'],
  });
  lifecycle.start();await lifecycle.tick();
  assert.deepEqual(seen.map(([,priority])=>priority),['P0','P0','P0','P0']);
  assert.equal(seen.some(([symbol])=>symbol==='NEWUSDT'),false);
  assert.equal(lifecycle.status(),'DEGRADED_P0_OVER_TARGET');
  await lifecycle.stop();
});
