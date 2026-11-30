import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { chmod, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BINANCE_DEV_RUNTIME_CONTRACT as contract, assertBinanceDevSessionAuthorization,
  isBinanceDevPublicEndpointAllowed as allowed, assertBinanceDevRuntimeNetworkAdmission,
  binanceDevArtifactSinkOptions, BinanceDevSessionLedger, BinancePilotArtifactSink, BinancePublicMarketDataPilot,
} from '../../../../dist-test/trading-core/services/trading-core/src/index.js';

const now = Date.parse('2026-11-30T10:00:00.000Z');
const authorization = (changes = {}) => ({ schemaVersion: '1', authorizationId: 'auth-1', runId: 'run-1',
  profile: 'DEV_PUBLIC_DATA', environment: 'DEV', authorityMode: 'DEV_LOCAL', qualificationScope: 'DEVELOPMENT_ONLY',
  issuedAt: '2026-11-30T09:59:00.000Z', expiresAt: '2026-11-30T11:00:00.000Z', durationMs: 60000, ...changes });

async function fixture(work) {
  const root = await mkdtemp(join(tmpdir(), 'axodus-runtime02-'));
  await chmod(root, 0o700);
  try { await work(root, new BinanceDevSessionLedger(root)); }
  finally { await rm(root, { recursive: true, force: true }); }
}

describe('Recovered DEV runtime contract — offline only', () => {
  it('freezes the historical resource ceilings without enlarging them', () => {
    assert.deepEqual(contract.collector, { cpu: 2, memoryBytes: 1024 ** 3, pids: 64, pendingEvents: 4000, artifactBytes: 2 * 1024 ** 3, diskWatchdogBytes: 7 * 1024 ** 3 / 4 });
    assert.deepEqual(contract.gateway, { cpu: 0.5, memoryBytes: 256 * 1024 ** 2, pids: 32 });
    assert.equal(Object.isFrozen(contract), true);
    assert.equal(Object.isFrozen(contract.collector), true);
    assert.throws(() => { contract.collector.pids = 128; }, TypeError);
    assert.equal(binanceDevArtifactSinkOptions('/tmp', 'fixture').diskWatchdogBytes, 1879048192);
  });

  it('admits local DEV authority without an institutional signature', () => {
    assert.doesNotThrow(() => assertBinanceDevSessionAuthorization(authorization(), 'DEV', now, ['PATH', 'NODE_ENV']));
  });

  it('rejects PRE_PROD, PROD, malformed profiles and unknown environments', () => {
    for (const environment of ['PRE_PROD', 'PROD', 'dev', 'TESTNET', '']) {
      assert.throws(() => assertBinanceDevSessionAuthorization(authorization(), environment, now), /ENVIRONMENT_PROHIBITED/);
      assert.throws(() => assertBinanceDevSessionAuthorization(authorization({ environment }), 'DEV', now), /ENVIRONMENT_PROHIBITED/);
    }
    for (const changes of [{ profile: 'PRODUCTION' }, { authorityMode: 'INSTITUTIONAL' }, { qualificationScope: 'PRODUCTION' }, { schemaVersion: '2' }]) {
      assert.throws(() => assertBinanceDevSessionAuthorization(authorization(changes), 'DEV', now));
    }
  });

  it('fails closed on missing, expired, future, oversized and traversing session inputs', () => {
    for (const value of [null, [], {}, authorization({ expiresAt: 'invalid' }), authorization({ expiresAt: '2026-11-30T10:00:00.000Z' }), authorization({ issuedAt: '2026-11-30T10:01:00.000Z' }), authorization({ durationMs: 1800001 }), authorization({ durationMs: 0 }), authorization({ authorizationId: '../escape' }), authorization({ exchangeSecret: 'forbidden-fixture' }), authorization({ expiresAt: '2026-11-30T10:00:01.000Z' })]) {
      assert.throws(() => assertBinanceDevSessionAuthorization(value, 'DEV', now));
    }
  });

  it('rejects private credential variable names without reading their values', () => {
    for (const key of ['TRADING_BINANCE_API_KEY', 'BINANCE_API_SECRET', 'EXCHANGE_TOKEN']) {
      assert.throws(() => assertBinanceDevSessionAuthorization(authorization(), 'DEV', now, [key]), /CREDENTIAL_VARIABLE_NAME/);
    }
  });

  it('limits endpoint policy to the required snapshot and L2/trade subscriptions', () => {
    for (const url of ['https://fapi.binance.com/fapi/v1/depth?symbol=BTCUSDT&limit=1000', 'wss://fstream.binance.com/public/stream?streams=btcusdt@depth@100ms/ethusdt@depth@100ms', 'wss://fstream.binance.com/market/stream?streams=btcusdt@aggTrade']) assert.equal(allowed('GET', url), true, url);
    for (const url of ['http://fapi.binance.com/fapi/v1/depth?symbol=BTCUSDT&limit=1000', 'https://fapi.binance.com.evil.test/fapi/v1/depth?symbol=BTCUSDT&limit=1000', 'https://user@fapi.binance.com/fapi/v1/depth?symbol=BTCUSDT&limit=1000', 'https://fapi.binance.com/fapi/v1/order', 'https://fapi.binance.com/fapi/v1/depth?symbol=BTCUSDT&symbol=ETHUSDT&limit=1000', 'https://fapi.binance.com/fapi/v1/depth?symbol=WLDUSDT&limit=1000', 'wss://fstream.binance.com/public/stream?streams=btcusdt@bookTicker', 'wss://fstream.binance.com/public/stream?streams=btcusdt@aggTrade', 'wss://fstream.binance.com/market/stream?streams=btcusdt@aggTrade&signature=x']) assert.equal(allowed('GET', url), false, url);
    assert.equal(allowed('POST', 'https://fapi.binance.com/fapi/v1/depth?symbol=BTCUSDT&limit=1000'), false);
  });

  it('keeps network admission blocked regardless of a valid DEV authorization', () => {
    assert.throws(() => assertBinanceDevRuntimeNetworkAdmission(), /BLOCKED_RUNTIME_ISOLATION_NOT_VALIDATED/);
  });

  it('durably consumes one authorization and rejects reuse after ledger reconstruction', async () => fixture(async (root, ledger) => {
    await ledger.consume(authorization(), 'DEV', now);
    const recovered = new BinanceDevSessionLedger(root);
    await assert.rejects(() => recovered.consume(authorization({ runId: 'another-run' }), 'DEV', now), /EEXIST/);
    assert.equal(JSON.parse(await readFile(join(root, 'authorization-auth-1.json'), 'utf8')).consumedAt, '2026-11-30T10:00:00.000Z');
  }));

  it('allows exactly one concurrent reservation and rejects run ID reuse', async () => fixture(async (_root, ledger) => {
    const results = await Promise.allSettled([ledger.consume(authorization(), 'DEV', now), ledger.consume(authorization(), 'DEV', now)]);
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    await assert.rejects(() => ledger.consume(authorization({ authorizationId: 'auth-2' }), 'DEV', now), /EEXIST/);
    await assert.rejects(() => ledger.consume(authorization({ authorizationId: 'auth-2', runId: 'run-2' }), 'DEV', now), /EEXIST/);
  }));

  it('rejects invalid authority before consuming and rejects unsafe ledger roots', async () => fixture(async (root, ledger) => {
    await assert.rejects(() => ledger.consume(authorization(), 'PROD', now), /ENVIRONMENT_PROHIBITED/);
    assert.deepEqual(await readdir(root), []);
    await chmod(root, 0o755);
    await assert.rejects(() => ledger.consume(authorization(), 'DEV', now), /ROOT_UNSAFE/);
    await chmod(root, 0o700);
    const link = join(root, 'link'); await symlink(root, link);
    await assert.rejects(() => new BinanceDevSessionLedger(link).consume(authorization(), 'DEV', now), /ROOT_UNSAFE/);
  }));

  it('records one terminal result after expiry and retains consumption', async () => fixture(async (root, ledger) => {
    await ledger.consume(authorization(), 'DEV', now);
    await ledger.recordTerminal(authorization(), 'HARD_STOP', now + 7200000);
    const terminal = JSON.parse(await readFile(join(root, 'terminal-auth-1.json'), 'utf8'));
    assert.equal(terminal.result, 'HARD_STOP');
    assert.equal(terminal.qualificationScope, 'DEVELOPMENT_ONLY');
    await assert.rejects(() => ledger.recordTerminal(authorization(), 'COMPLETED', now + 7200001), /EEXIST/);
    await assert.rejects(() => ledger.consume(authorization(), 'DEV', now), /EEXIST/);
  }));

  it('rejects unconsumed, mismatched and invalid terminal results', async () => fixture(async (_root, ledger) => {
    await assert.rejects(() => ledger.recordTerminal(authorization(), 'COMPLETED', now));
    await ledger.consume(authorization(), 'DEV', now);
    await assert.rejects(() => ledger.recordTerminal(authorization({ runId: 'run-2' }), 'FAILED', now));
    await assert.rejects(() => ledger.recordTerminal(authorization(), 'UNKNOWN', now), /TERMINAL_INVALID/);
    await assert.rejects(() => ledger.recordTerminal(authorization(), 'COMPLETED', now - 1), /TERMINAL_TIME_INVALID/);
  }));

  it('stops artifact admission at the watchdog threshold and reserves room for the terminal receipt', async () => fixture(async (root) => {
    const sink = await BinancePilotArtifactSink.create({ artifactRoot: root, runId: 'disk', maxTotalBytes: 4096, maxFileBytes: 2048, maxRecordBytes: 1024, diskWatchdogBytes: 80 });
    await sink.append('raw', 'BTCUSDT', 'depth', { payload: 'x'.repeat(40) });
    await assert.rejects(() => sink.append('raw', 'BTCUSDT', 'depth', { payload: 'x'.repeat(40) }), /DISK_WATCHDOG_LIMIT/);
    const result = await sink.finalize({ schemaVersion: '1', runId: 'disk', integrity: 'PARTIAL' });
    const receipt = JSON.parse(await readFile(result.receiptPath, 'utf8'));
    assert.equal(receipt.artifacts[0].records, 1);
    assert.equal(receipt.integrity, 'PARTIAL');
  }));

  it('keeps interrupted reservations consumed and refuses symlink terminal inputs', async () => fixture(async (root, ledger) => {
    await writeFile(join(root, 'authorization-auth-1.json'), 'interrupted', { mode: 0o600 });
    await assert.rejects(() => ledger.consume(authorization(), 'DEV', now), /EEXIST/);
    const second = authorization({ authorizationId: 'auth-2', runId: 'run-2' });
    await ledger.consume(second, 'DEV', now);
    await rm(join(root, 'run-run-2.json'));
    await symlink(join(root, 'authorization-auth-2.json'), join(root, 'run-run-2.json'));
    await assert.rejects(() => ledger.recordTerminal(second, 'COMPLETED', now));
    assert.equal((await readdir(root)).some((name) => name.startsWith('terminal-')), false);
  }));

  it('fails the pilot closed at the disk watchdog and persists an incomplete terminal receipt', async () => fixture(async (root) => {
    const sink = await BinancePilotArtifactSink.create({ artifactRoot: root, runId: 'watchdog-pilot', maxTotalBytes: 32768, maxFileBytes: 16384, maxRecordBytes: 8192, diskWatchdogBytes: 4096 });
    const callbacks = new Map();
    const pilot = new BinancePublicMarketDataPilot({
      runId: 'watchdog-pilot', sink, includeBookTicker: false,
      monotonicNow: () => 0, rssNow: () => 1, setTimer: () => 1, clearTimer: () => {},
      client: { async getDepthWithRaw() { return { snapshot: { lastUpdateId: 100, bids: [['99', '1']], asks: [['101', '1']] }, rawPayload: '{}' }; } },
      transport: { connectStreams(_symbols, group, callback) { callbacks.set(group, callback); return { url: 'fixture://offline', close() {} }; } },
    });
    await pilot.start();
    callbacks.get('MARKET')({ type: 'TRADE', symbol: 'BTCUSDT', receivedAt: '2026-11-30T10:00:00.000Z', rawPayload: 'x'.repeat(4000), data: { a: 1, p: '100', q: '1', T: 1, m: false } });
    const result = await pilot.waitForStop();
    const receipt = JSON.parse(await readFile(result.receiptPath, 'utf8'));
    assert.equal(receipt.terminationReason, 'CAPTURE_FAILED:PILOT_DISK_WATCHDOG_LIMIT');
    assert.equal(receipt.integrity, 'PARTIAL');
    assert.equal(receipt.resourceObservations.failed, 1);
    assert.equal(receipt.resourceObservations.pendingAtStop, 0);
    assert.equal((await readdir(join(root, 'watchdog-pilot'))).some((name) => name.includes('aggtrade')), false);
  }));

  it('rejects watchdog thresholds that exceed the artifact ceiling', async () => fixture(async (root) => {
    for (const diskWatchdogBytes of [0, -1, 4097, NaN, 1.5]) {
      await assert.rejects(() => BinancePilotArtifactSink.create({ artifactRoot: root, runId: 'invalid', maxTotalBytes: 4096, maxFileBytes: 2048, maxRecordBytes: 1024, diskWatchdogBytes }), /DISK_WATCHDOG_INVALID/);
    }
  }));
});
