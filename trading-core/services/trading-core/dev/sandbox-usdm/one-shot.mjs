#!/usr/bin/env node
import { createHmac } from 'node:crypto';
import { openSync, readFileSync, closeSync, fstatSync, lstatSync, constants } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ORIGIN = 'https://demo-fapi.binance.com';
const ALLOWED = new Set(['GET /fapi/v3/balance']);
const CREDENTIALS = join(homedir(), '.config/axodus/binance-usdm-demo.json');
const MAX_CREDENTIAL_BYTES = 4096;

export function credentialsPresent(path = CREDENTIALS) {
  try {
    const st = lstatSync(path);
    return st.isFile() && !st.isSymbolicLink() && st.nlink === 1 && st.uid === process.getuid() &&
      (st.mode & 0o777) === 0o600 && st.size > 0 && st.size <= MAX_CREDENTIAL_BYTES;
  } catch { return false; }
}

export function readDedicatedCredentials(path = CREDENTIALS) {
  if (!credentialsPresent(path)) throw new Error('DEDICATED_SANDBOX_CREDENTIALS_UNAVAILABLE');
  let fd;
  let value;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid() ||
        (st.mode & 0o777) !== 0o600 || st.size < 1 || st.size > MAX_CREDENTIAL_BYTES) {
      throw new Error('DEDICATED_SANDBOX_CREDENTIALS_UNAVAILABLE');
    }
    value = JSON.parse(readFileSync(fd, 'utf8'));
  } catch { throw new Error('DEDICATED_SANDBOX_CREDENTIALS_UNAVAILABLE'); }
  finally { if (fd !== undefined) closeSync(fd); }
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
  if (!credentials) throw new Error('SANDBOX_AUTH_REQUIRED');
  const url = new URL(path, ORIGIN);
  if (url.origin !== ORIGIN) throw new Error('SANDBOX_HOST_DENIED');
  if (Object.keys(params).length || credentials.environment !== 'BINANCE_USDM_DEMO' ||
      typeof credentials.apiKey !== 'string' || !credentials.apiKey ||
      typeof credentials.apiSecret !== 'string' || !credentials.apiSecret) throw new Error('SANDBOX_IDENTITY_INVALID');
  const query = new URLSearchParams({ recvWindow: '5000', timestamp: String(Date.now()) });
  query.set('signature', createHmac('sha256', credentials.apiSecret).update(query.toString()).digest('hex'));
  const headers = { 'X-MBX-APIKEY': credentials.apiKey };
  url.search = query.toString();
  let response;
  try { response = await transport(url, { method, headers, redirect: 'error', signal: AbortSignal.timeout(5000) }); }
  catch { throw new Error('SANDBOX_TRANSPORT_OR_TLS_FAILED'); }
  if (!Number.isInteger(response.status) || response.status !== 200) {
    throw new Error(Number.isInteger(response.status) && response.status >= 100 && response.status <= 599
      ? `SANDBOX_HTTP_${response.status}` : 'SANDBOX_HTTP_INVALID');
  }
  try {
    const raw = await response.text();
    if (raw.length > 131072) throw new Error();
    return JSON.parse(raw);
  } catch { throw new Error('SANDBOX_RESPONSE_INVALID'); }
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
    return { status: 200, text: async () => JSON.stringify([{ asset: 'USDT', balance: '1000.00000000' }]) };
  };
  const balance = await signedBalance({ environment: 'BINANCE_USDM_DEMO', apiKey: 'fixture', apiSecret: 'fixture' }, transport);
  if (balance.status !== 'SIGNED_BALANCE_OK' || calls.length !== 1) throw new Error('OFFLINE_SMOKE_FAILED');
  // Lifecycle remains a fixture: no exchange submission or test credential is implied.
  const lifecycle = ['SUBMITTED', 'QUERIED', 'CANCELED', 'RECONCILED'];
  return { mode: 'OFFLINE_SYNTHETIC', host: ORIGIN, balance: balance.status, lifecycle, requests: calls.length, sockets: 0 };
}

export async function runCli(argv = process.argv.slice(2), deps = {}) {
  if (argv.length !== 1) throw new Error('MODE_INVALID');
  if (argv[0] === '--offline') return offlineSmoke();
  if (argv[0] === '--demo-balance') {
    const credentials = (deps.readCredentials ?? readDedicatedCredentials)();
    const balance = await signedBalance(credentials, deps.transport ?? fetch);
    return { mode: 'DEMO_SIGNED_READ_ONLY', host: ORIGIN, ...balance, requests: 1 };
  }
  throw new Error('MODE_INVALID');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await runCli()));
  } catch (error) {
    const safe = new Set(['MODE_INVALID', 'DEDICATED_SANDBOX_CREDENTIALS_UNAVAILABLE',
      'DEDICATED_SANDBOX_IDENTITY_INVALID', 'SANDBOX_BALANCE_SCHEMA_INVALID',
      'SANDBOX_IDENTITY_INVALID', 'SANDBOX_ENDPOINT_DENIED', 'SANDBOX_AUTH_REQUIRED',
      'SANDBOX_TRANSPORT_OR_TLS_FAILED', 'SANDBOX_RESPONSE_INVALID', 'SANDBOX_HTTP_INVALID']);
    const code = safe.has(error.message) || /^SANDBOX_HTTP_[1-5][0-9][0-9]$/.test(error.message)
      ? error.message : 'SANDBOX_CHECK_FAILED';
    console.error(code);
    process.exitCode = 2;
  }
}
