import assert from 'node:assert/strict';
import test from 'node:test';
import { DemoOnlyTransport } from './demo-transport.mjs';

test('Demo transport admits only fixed typed HTTPS origin and refuses redirects', async () => {
  let calls = 0;
  const transport = new DemoOnlyTransport(async (url, options) => {
    calls++;
    assert.equal(url.origin, 'https://demo-fapi.binance.com');
    assert.equal(options.redirect, 'error');
    return { status: 200, text: async () => '{}' };
  });
  for (const target of ['https://fapi.binance.com/fapi/v1/order', 'http://demo-fapi.binance.com/fapi/v1/order',
    'https://demo-fapi.binance.com.evil.test/fapi/v1/order', 'https://demo-fapi.binance.com/fapi/v1/allOrders']) {
    await assert.rejects(transport.get(target), /DEMO_TARGET_DENIED/);
  }
  assert.equal(calls, 0);
  await transport.get('https://demo-fapi.binance.com/fapi/v1/exchangeInfo');
  assert.equal(calls, 1);
});
test('one POST attempt including ambiguous failure; no blind retry', async () => {
  let calls = 0;
  const transport = new DemoOnlyTransport(async () => { calls++; throw new Error('secret transport detail'); });
  const target = 'https://demo-fapi.binance.com/fapi/v1/order';
  const params = { signature: 'fixture' };
  const headers = { 'X-MBX-APIKEY': 'fixture' };
  await assert.rejects(transport.post(target, params, headers), /DEMO_TRANSPORT_UNAVAILABLE/);
  await assert.rejects(transport.post(target, params, headers), /DEMO_SECOND_POST_DENIED/);
  assert.equal(calls, 1);
});
test('unexpected headers, unsigned mutation and oversized timeout fail before dispatch', async () => {
  const transport = new DemoOnlyTransport(() => { throw new Error('must not dispatch'); });
  const target = 'https://demo-fapi.binance.com/fapi/v1/order';
  await assert.rejects(transport.post(target), /DEMO_AUTH_REQUIRED/);
  await assert.rejects(transport.get(target), /DEMO_AUTH_REQUIRED/);
  await assert.rejects(transport.get(target, {}, { Authorization: 'fixture' }), /DEMO_HEADER_DENIED/);
  await assert.rejects(transport.get(target, {}, {}, 10000), /DEMO_TIMEOUT_DENIED/);
});
