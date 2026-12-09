import assert from 'node:assert/strict';
import { test } from 'node:test';
import { offlineSmoke, sandboxRequest, signedBalance, ORIGIN } from './one-shot.mjs';

test('offline smoke uses one signed mock balance before lifecycle fixture', async () => {
  const result = await offlineSmoke();
  assert.equal(result.sockets, 0);
  assert.equal(result.requests, 1);
  assert.deepEqual(result.lifecycle, ['SUBMITTED', 'QUERIED', 'CANCELED', 'RECONCILED']);
});
test('strict demo origin and typed endpoints', async () => {
  await assert.rejects(sandboxRequest('POST', '/fapi/v1/order'), /SANDBOX_ENDPOINT_DENIED/);
  await assert.rejects(sandboxRequest('GET', 'https://fapi.binance.com/fapi/v3/balance'), /SANDBOX_ENDPOINT_DENIED/);
  let seen;
  await signedBalance({ environment: 'BINANCE_USDM_DEMO', apiKey: 'fixture', apiSecret: 'fixture' }, async (url, options) => {
    seen = { origin: url.origin, path: url.pathname, redirect: options.redirect, signed: url.searchParams.has('signature') };
    return { status: 200, json: async () => [{ asset: 'USDT', balance: '1' }] };
  });
  assert.deepEqual(seen, { origin: ORIGIN, path: '/fapi/v3/balance', redirect: 'error', signed: true });
});
test('bad identity and response fail closed', async () => {
  await assert.rejects(signedBalance({ environment: 'MAINNET' }, () => { throw new Error('transport called'); }), /SANDBOX_IDENTITY_INVALID/);
  await assert.rejects(signedBalance({ environment: 'BINANCE_USDM_DEMO', apiKey: 'fixture', apiSecret: 'fixture' }, async () => ({ status: 200, json: async () => ({}) })), /SANDBOX_BALANCE_SCHEMA_INVALID/);
});
