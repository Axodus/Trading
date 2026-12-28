import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { test } from 'node:test';

const repo = new URL('../../../', import.meta.url).pathname;
const bundle = process.env.SENTINEL_DEV_BUNDLE
  ?? `${repo}.instructions/validation/sentinel-m30-close-watchdog-v1/SENTINEL-M30-CLOSE-WATCHDOG-V2.tar.gz`;
const pinned = process.env.SENTINEL_DEV_BUNDLE_SHA256;
const firstClose = '2026-12-06T12:00:00.000Z';
const first = Math.floor(Date.now()/1800000)*1800000-1800000;

const localGet = (url) => new Promise((resolve, reject) => http.get(url, (result) => {
  let body = ''; result.setEncoding('utf8'); result.on('data', (chunk) => { body += chunk; });
  result.on('end', () => resolve({ status: result.statusCode, body }));
}).on('error', reject));
const localPost = (url, headers) => new Promise((resolve, reject) => {
  const request = http.request(url, { method: 'POST', headers }, (result) => {
    let body = ''; result.setEncoding('utf8'); result.on('data', (chunk) => { body += chunk; });
    result.on('end', () => resolve({ status: result.statusCode, body }));
  });
  request.on('error', reject); request.end();
});
const response = (body) => ({ status: 200, json: async () => body, text: async () => JSON.stringify(body), headers: { get: () => null } });

const symbols=['HUSDT',...Array.from({length:503},(_,i)=>'ASSET'+i+'USDT')];
function fixtureTransport(now, evidence) {
  let active = 0;
  return { offlineMock: true, async get(path, query, timeout, signal) {
    assert.equal(signal.aborted, false); assert.ok(timeout > 0 && timeout <= 600_000);
    active += 1; evidence.maxActive = Math.max(active, evidence.maxActive); evidence.paths.push(path);
    try {
      if (path.endsWith('/exchangeInfo')) return response({symbols:symbols.map(symbol=>({symbol,baseAsset:symbol.slice(0,-4),quoteAsset:'USDT',contractType:'PERPETUAL',status:'TRADING',filters:[]}))});
      if (path.endsWith('/ticker/24hr')) return response(symbols.map(symbol=>({symbol,quoteVolume:'50000',count:1000,lastPrice:'100',highPrice:'105',lowPrice:'95',priceChangePercent:'2.5',closeTime:now-100})));
      if (path.endsWith('/ticker/bookTicker')) return response([{ symbol: 'AAUSDT', bidPrice: '99.98', askPrice: '100.02',
        bidQty: '20', askQty: '20', time: now - 1000 }]);
      if (path.endsWith('/depth')) return response({ lastUpdateId: 1, E: now - (now === first + 3 * 30 * 60_000 + 30_000 ? 180_000 : 1000), T: now - (now === first + 3 * 30 * 60_000 + 30_000 ? 180_000 : 1000),
        bids: [['99.98', '20']], asks: [['100.02', '20']] });
      if (path.endsWith('/premiumIndex')) return response({ symbol: query.symbol, lastFundingRate: '0.0001', time: now - 1000 });
      if (path.endsWith('/klines')) {
        const interval = query.interval === '30m' ? 1_800_000 : query.interval === '1h' ? 3_600_000 : 14_400_000;
        const count = Number(query.limit); const cutoff = Math.floor(now / interval) * interval;
        return response(Array.from({ length: count }, (_, index) => {
          const open = cutoff - (count - index) * interval;
          const dir=query.symbol==='ASSET0USDT'?-1:1;
          const close = 100*Math.exp(dir*index*.002);
          return [open, String(close - 0.2), String(close + 0.05), String(close - 0.25), String(close), '10', open + interval - 1,index<8?'10000':'20000'];
        }));
      }
      throw new Error(`MOCK_ENDPOINT_NOT_ALLOWED:${path}`);
    } finally { active -= 1; }
  } };
}

async function extractPinnedArchive(target) {
  const bytes = await readFile(bundle);
  const digest = createHash('sha256').update(bytes).digest('hex');
  assert.ok(pinned && digest === pinned, 'the archive must match the separately pinned SHA-256');
  const script = String.raw`import io,os,tarfile,sys
from pathlib import PurePosixPath
data=open(sys.argv[1],'rb').read(); root=sys.argv[2]
with tarfile.open(fileobj=io.BytesIO(data),mode='r:gz') as t:
  members=t.getmembers()
  for m in members:
    p=PurePosixPath(m.name)
    if p.is_absolute() or '..' in p.parts or not (m.isfile() or m.isdir()): raise SystemExit('unsafe archive member')
  t.extractall(root, members=members)
  for m in members:
    p=os.path.join(root,m.name)
    os.chmod(p, 0o555 if m.isdir() else 0o444)`;
  await chmod(target, 0o700);
  execFileSync('/usr/bin/python3', ['-I', '-c', script, bundle, target]);
  return digest;
}

test('pinned staged successor starts its loopback UI and handles repeated clicks without admin prompts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sentinel-packaged-loopback-'));
  const payload = join(root, 'payload'); await mkdir(payload, { mode: 0o700 });
  let server;
  try {
    const packageSha256 = await extractPinnedArchive(payload);
    const stage = join(root, 'opt/axodus/sentinel-profile-watch-dev-v1');
    await mkdir(join(root, 'opt/axodus'), { recursive: true, mode: 0o700 });
    await (await import('node:fs/promises')).rename(payload, stage);
    await chmod(join(root, 'opt/axodus'), 0o700);
    const moduleRoot = join(stage, 'trading-core/services/trading-core');
    const controllerMod = await import(`file://${join(moduleRoot, 'dev/sentinel-profile-watch/dev-service-successor-v1.mjs')}`);
    const serverMod = await import(`file://${join(moduleRoot, 'dev/sentinel-profile-watch/server.mjs')}`);
    const ledgerMod = await import(`file://${join(moduleRoot, 'scripts/asset-selection-authorization-ledger.mjs')}`);
    const manifestBytes = await readFile(join(stage, 'MANIFEST.json'));
    const binding = { schemaVersion: 1, packageSha256,
      manifestSha256: createHash('sha256').update(manifestBytes).digest('hex') };
    const policy = { schemaVersion: 2, policyVersion: 'SENTINEL_DEV_INSTALL_SCOPED_V2', issuer: 'AXODUS_SYSTEM_INSTALLER', policyId: 'package-policy-1',
      serviceId: controllerMod.SERVICE_ID, packageSha256, environment: 'SENTINEL_DEV',
      source: 'BINANCE_USDM_PUBLIC_REST', purpose: 'SENTINEL_PROFILE_WATCH_CONTINUOUS_PUBLIC_READONLY',
      host: 'fixture-host', route: 'SYSTEMD_IP_ALLOWLIST_BINANCE_FAPI_HTTPS', routeAddresses: ['18.154.1.2'],
      resolverAddresses: ['127.0.0.53'], endpoints: controllerMod.servicePolicyContract.endpoints,
      limits: controllerMod.servicePolicyContract.limits, roundBudget: 'UNBOUNDED_WITHIN_WINDOW', notBefore: first - 60_000, expiresAt: first + 43_140_000,
      enabled: true, watchdogAllowed: true };
    const state = join(root, 'state'); const receipts = join(root, 'receipts'); const c06 = join(root, 'c06');
    const publicDir = join(root, 'public');
    for (const path of [state, receipts, c06, publicDir]) await mkdir(path, { mode: 0o700 });
    await chmod(publicDir, 0o750);
    const clock = { value: first + 10 * 60_000 };
    const evidence = { paths: [], maxActive: 0, transports: 0 };
    const controller = controllerMod.createDevServiceController({ readPolicy: async () => policy,
      readBinding: async () => binding, readManifestBytes: async () => manifestBytes,
      identity: { username: 'ax-sentinel', uid: 5001, euid: 5001, gid: 5001, egid: 5001 },
      expectedHost: 'fixture-host', now: () => clock.value, ids: (() => { let n = 0; return () => `packaged-run-${++n}`; })(),
      stateDirectory: state, receiptDirectory: receipts, c06Directory: c06,
      ledgerFactory: () => ledgerMod.createAuthorizationLedger(c06, () => clock.value),
      lookupHost: async () => ['18.154.1.2'], verifyRuntime: async () => {}, offlineMock: true,
      transportFactory: async () => { evidence.transports++; return fixtureTransport(clock.value, evidence); } });
    server = await serverMod.startSystemdDevService({ controller,
      servicePaths: { store: state, receipts, publicModel: join(publicDir, 'read-model.json') },
      publicGroup: process.getgid(), port: 0, initialPreflight: { status: 'PASS' },
      trustedPublicParent: true, liveSource: 'SIMULATED_PUBLIC_REST', clock: () => clock.value });
    const page = await localGet(server.address);
    assert.equal(page.status, 200); assert.match(page.body, /Run Analysis/);
    assert.match(page.body, /Automatically update after a closed M30 candle/);
    const initial = JSON.parse((await localGet(`${server.address}/api/state?profile=M30`)).body);
    assert.equal(initial.watchdog.status, 'OFF');
    const csrf = page.body.match(/name="sentinel-csrf-token" content="([a-f0-9]{64})"/)?.[1];
    assert.ok(csrf);
    const click = () => localPost(`${server.address}/api/refresh?profile=M30`, {
      origin: server.address, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'x-sentinel-csrf': csrf });
    const closes = [];
    for (let index = 0; index < 1; index++) {
      clock.value = first + index * 30 * 60_000 + 10 * 60_000;
      const result = await click(); assert.equal(result.status, 200);
      const body = JSON.parse(result.body); closes.push(body.state.lastRound.closeAt);
      assert.equal(body.state.source, 'SIMULATED_PUBLIC_REST');
      assert.equal(body.state.operationallyActionable, false);
      assert.equal(JSON.stringify(body).includes('authorizationId'), false);
    }
    assert.equal(new Set(closes).size,1); assert.equal(evidence.transports,1);
    assert.ok(evidence.paths.every((path) => controllerMod.servicePolicyContract.endpoints.includes(path)));
    const dupe = JSON.parse((await click()).body); assert.equal(dupe.cycle, 'DUPLICATE_CLOSED_CANDLE');
    assert.equal(evidence.transports,1);
    const toggle = await localPost(`${server.address}/api/watchdog?profile=M30&enabled=true`, {
      origin: server.address, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'x-sentinel-csrf': csrf });
    assert.equal(toggle.status, 200);
    clock.value=first+1_800_000+30_000;
    await server.watchdog.tick();
    const live=JSON.parse((await localGet(server.address+"/api/state?profile=M30")).body);
    assert.equal(live.lastRound.terminalState,'COMPLETED',JSON.stringify(live.lastRound));
    assert.equal(live.lastRound.evaluatedCount,504);
    assert.equal(live.rows.length,504);
    assert.ok(live.rows.filter(p=>p.state==='ELIGIBLE').length>5);
    assert.equal(live.rows.find(p=>p.symbol==='HUSDT').direction,'LONG');
    assert.equal(live.rows.find(p=>p.symbol==='ASSET0USDT').direction,'SHORT');
    assert.equal((await server.watchdog.snapshot()).lastTrigger,'SCHEDULE');
    assert.equal((await server.watchdog.snapshot()).status,'ARMED');
    clock.value = policy.expiresAt;
    await assert.rejects(controller.preflight(), /DEV_SERVICE_POLICY_INVALID_OR_EXPIRED/);
    await server.watchdog.tick();
    assert.equal(evidence.transports, 2, 'expired authorization cannot construct a transport');
    assert.equal((await server.watchdog.snapshot()).lastTrigger, 'SCHEDULE');
  } finally {
    await server?.close();
    const fs = await import('node:fs/promises');
    const directories = [];
    async function visit(directory) {
      directories.push(directory);
      for (const entry of await fs.readdir(directory, { withFileTypes: true }).catch(() => []))
        if (entry.isDirectory()) await visit(join(directory, entry.name));
    }
    await visit(root);
    for (const directory of directories.reverse()) await chmod(directory, 0o755).catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});
