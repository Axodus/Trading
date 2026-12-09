import assert from 'node:assert/strict';
import { test } from 'node:test';
import { offlineSmoke, sandboxRequest, signedBalance, readDedicatedCredentials, credentialsPresent, runCli, ORIGIN } from './one-shot.mjs';
import { mkdtempSync, writeFileSync, chmodSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
    return { status: 200, text: async () => JSON.stringify([{ asset: 'USDT', balance: '1' }]) };
  });
  assert.deepEqual(seen, { origin: ORIGIN, path: '/fapi/v3/balance', redirect: 'error', signed: true });
});
test('bad identity and response fail closed', async () => {
  await assert.rejects(signedBalance({ environment: 'MAINNET' }, () => { throw new Error('transport called'); }), /SANDBOX_IDENTITY_INVALID/);
  await assert.rejects(signedBalance({ environment: 'BINANCE_USDM_DEMO', apiKey: 'fixture', apiSecret: 'fixture' }, async () => ({ status: 200, text: async () => '{}' })), /SANDBOX_BALANCE_SCHEMA_INVALID/);
});
test('owner-only file, symlink, loose mode, and identity checks', () => {
  const dir = mkdtempSync(join(tmpdir(), 'axd-demo-'));
  const file = join(dir, 'demo.json');
  try {
    writeFileSync(file, JSON.stringify({ environment: 'BINANCE_USDM_DEMO', apiKey: 'fixture', apiSecret: 'fixture' }), { mode: 0o600 });
    assert.equal(credentialsPresent(file), true);
    assert.equal(readDedicatedCredentials(file).environment, 'BINANCE_USDM_DEMO');
    chmodSync(file, 0o644);
    assert.equal(credentialsPresent(file), false);
    assert.throws(() => readDedicatedCredentials(file), /DEDICATED_SANDBOX_CREDENTIALS_UNAVAILABLE/);
    chmodSync(file, 0o600);
    const link = join(dir, 'link.json');
    symlinkSync(file, link);
    assert.equal(credentialsPresent(link), false);
    writeFileSync(file, JSON.stringify({ environment: 'MAINNET', apiKey: 'fixture', apiSecret: 'fixture' }));
    assert.throws(() => readDedicatedCredentials(file), /DEDICATED_SANDBOX_IDENTITY_INVALID/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('opt-in CLI signs exactly one demo balance request without value output', async () => {
  let calls = 0;
  const result = await runCli(['--demo-balance'], {
    readCredentials: () => ({ environment: 'BINANCE_USDM_DEMO', apiKey: 'private-key', apiSecret: 'private-secret' }),
    transport: async (url, options) => {
      calls++;
      assert.equal(url.origin, ORIGIN);
      assert.equal(url.pathname, '/fapi/v3/balance');
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers['X-MBX-APIKEY'], 'private-key');
      return { status: 200, text: async () => '[{"asset":"USDT","balance":"123.4"}]' };
    },
  });
  assert.equal(calls, 1);
  assert.deepEqual(result, { mode: 'DEMO_SIGNED_READ_ONLY', host: ORIGIN, status: 'SIGNED_BALANCE_OK', assets: 1, requests: 1 });
  await assert.rejects(runCli(['--demo-balance'], { readCredentials: () => { throw new Error('DEDICATED_SANDBOX_CREDENTIALS_UNAVAILABLE'); }, transport: () => { throw new Error('must not call'); } }), /DEDICATED_SANDBOX_CREDENTIALS_UNAVAILABLE/);
});
test('transport errors, redirects, HTTP errors and malformed bodies are sanitized', async () => {
  const credentials = { environment: 'BINANCE_USDM_DEMO', apiKey: 'fixture', apiSecret: 'fixture' };
  await assert.rejects(signedBalance(credentials, async () => { throw new Error('secret in transport error'); }), /SANDBOX_TRANSPORT_OR_TLS_FAILED/);
  await assert.rejects(signedBalance(credentials, async () => ({ status: 302 })), /SANDBOX_HTTP_302/);
  await assert.rejects(signedBalance(credentials, async () => ({ status: 429 })), /SANDBOX_HTTP_429/);
  await assert.rejects(signedBalance(credentials, async () => ({ status: 200, text: async () => 'bad' })), /SANDBOX_RESPONSE_INVALID/);
});
