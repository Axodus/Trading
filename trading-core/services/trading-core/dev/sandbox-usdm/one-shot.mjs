#!/usr/bin/env node
import { createHmac } from 'node:crypto';
import { readFileSync, lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const ORIGIN = 'https://demo-fapi.binance.com';
const ALLOWED = new Set(['GET /fapi/v1/time', 'GET /fapi/v3/balance']);
const CREDENTIALS = join(homedir(), '.config/axodus/binance-usdm-demo.json');

export function credentialsPresent(path = CREDENTIALS) {
  try {
    const st = lstatSync(path);
    return st.isFile() && !st.isSymbolicLink() && st.uid === process.getuid() && (st.mode & 0o077) === 0;
  } catch { return false; }
}

export function readDedicatedCredentials(path = CREDENTIALS) {
  if (!credentialsPresent(path)) throw new Error('DEDICATED_SANDBOX_CREDENTIALS_UNAVAILABLE');
  const value = JSON.parse(readFileSync(path, 'utf8'));
  if (Object.keys(value).sort().join(',') !== 'apiKey,apiSecret,environment' ||
      value.environment !== 'BINANCE_USDM_DEMO' ||
      typeof value.apiKey !== 'string' || !value.apiKey ||
      typeof value.apiSecret !== 'string' || !value.apiSecret) {
    throw new Error('DEDICATED_SANDBOX_IDENTITY_INVALID');
  }
  return value;
}

export async function sandboxRequest(method, path, params = {}, credentials, transport = fetch) {
  if (!ALLOWED.has(`${method} ${path}`)) throw new Error('SANDBOX_ENDPOINT_DENIED');
  if (path === '/fapi/v3/balance' && !credentials) throw new Error('SANDBOX_AUTH_REQUIRED');
  const url = new URL(path, ORIGIN);
  if (url.origin !== ORIGIN) throw new Error('SANDBOX_HOST_DENIED');
  let query = new URLSearchParams(params);
  const headers = {};
  if (credentials) {
    if (credentials.environment !== 'BINANCE_USDM_DEMO') throw new Error('SANDBOX_IDENTITY_INVALID');
    query = new URLSearchParams({ ...params, recvWindow: '5000', timestamp: String(Date.now()) });
    query.set('signature', createHmac('sha256', credentials.apiSecret).update(query.toString()).digest('hex'));
    headers['X-MBX-APIKEY'] = credentials.apiKey;
  }
  url.search = query.toString();
  const response = await transport(url, { method, headers, redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (response.status !== 200) throw new Error(`SANDBOX_HTTP_${response.status}`);
  return response.json();
}

export async function signedBalance(credentials, transport = fetch) {
  const body = await sandboxRequest('GET', '/fapi/v3/balance', {}, credentials, transport);
  if (!Array.isArray(body) || !body.every(row => typeof row.asset === 'string' && typeof row.balance === 'string')) {
    throw new Error('SANDBOX_BALANCE_SCHEMA_INVALID');
  }
  return { status: 'SIGNED_BALANCE_OK', assets: body.length };
}

export async function offlineSmoke() {
  const calls = [];
  const transport = async (url, options) => {
    calls.push({ origin: url.origin, path: url.pathname, method: options.method, redirect: options.redirect });
    return { status: 200, json: async () => [{ asset: 'USDT', balance: '1000.00000000' }] };
  };
  const balance = await signedBalance({ environment: 'BINANCE_USDM_DEMO', apiKey: 'fixture', apiSecret: 'fixture' }, transport);
  if (balance.status !== 'SIGNED_BALANCE_OK' || calls.length !== 1) throw new Error('OFFLINE_SMOKE_FAILED');
  // Lifecycle remains a fixture: no exchange submission or test credential is implied.
  const lifecycle = ['SUBMITTED', 'QUERIED', 'CANCELED', 'RECONCILED'];
  return { mode: 'OFFLINE_SYNTHETIC', host: ORIGIN, balance: balance.status, lifecycle, requests: calls.length, sockets: 0 };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  try {
    if (process.argv.length !== 3 || process.argv[2] !== '--offline') throw new Error('OFFLINE_ONLY_NO_DEDICATED_CREDENTIALS');
    console.log(JSON.stringify(await offlineSmoke()));
  } catch (error) { console.error(error.message); process.exitCode = 2; }
}
