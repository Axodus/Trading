import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdtemp, mkdir, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, it } from 'node:test';
import {
  BinanceL2Collector,
  BinancePilotArtifactSink,
  BinancePilotResourceGuard,
  BinancePublicMarketDataPilot,
  BinanceUsdMFuturesPublicClient,
  BINANCE_USDM_PUBLIC_CONTRACT,
  assertBinanceUsdMPublicNetworkContractReady,
} from '../../../../dist-test/trading-core/services/trading-core/src/index.js';

const execFileAsync = promisify(execFile);
const fixedNow = () => new Date('2026-11-22T18:00:00.000Z');

describe('Binance public market-data pilot hardening', () => {
  it('persists partial artifacts explicitly, seals them atomically, and produces deterministic receipts', async () => {
    const first = await createArtifactFixture('deterministic');
    const second = await createArtifactFixture('deterministic');
    try {
      assert.equal(first.beforeFinalize.some((name) => name.endsWith('.partial.ndjson')), true);
      assert.equal(first.afterFinalize.some((name) => name.endsWith('.partial.ndjson')), false);
      assert.equal(first.afterFinalize.includes('session-receipt.json'), true);
      assert.equal(first.receipt.receiptSha256, second.receipt.receiptSha256);
      const body = JSON.parse(await readFile(first.receipt.receiptPath, 'utf8'));
      assert.equal(body.artifacts.length, 2);
      assert.equal(body.artifacts.every((artifact) => /^[a-f0-9]{64}$/.test(artifact.sha256)), true);
    } finally {
      await first.cleanup(); await second.cleanup();
    }
  });

  it('rejects traversal, symlink roots, symlink artifact targets, and exact storage exhaustion', async () => {
    const base = await mkdtemp(join(tmpdir(), 'axodus-binance-pilot-security-'));
    const root = join(base, 'root');
    await mkdir(root, { mode: 0o700 }); await chmod(root, 0o700);
    const rootLink = join(base, 'root-link');
    await symlink(root, rootLink);
    try {
      await assert.rejects(() => BinancePilotArtifactSink.create(options(rootLink, 'symlink-root')), /ROOT_NOT_REAL_DIRECTORY/);
      await assert.rejects(() => BinancePilotArtifactSink.create(options(root, '..\/escape')), /NAME_INVALID/);
      const sink = await BinancePilotArtifactSink.create(options(root, 'symlink-target'));
      await symlink('/dev/null', join(sink.getRunDirectory(), 'raw-BTCUSDT-depth-0000.partial.ndjson'));
      await assert.rejects(() => sink.append('raw', 'BTCUSDT', 'depth', { payload: 'x' }), /TARGET_NOT_REGULAR_FILE/);

      const limitedRoot = join(base, 'limited');
      await mkdir(limitedRoot, { mode: 0o700 }); await chmod(limitedRoot, 0o700);
      const limited = await BinancePilotArtifactSink.create({ artifactRoot: limitedRoot, runId: 'limited', maxTotalBytes: 130, maxFileBytes: 120, maxRecordBytes: 100 });
      await limited.append('raw', 'BTCUSDT', 'depth', { payload: 'x'.repeat(40) });
      await assert.rejects(() => limited.append('raw', 'BTCUSDT', 'depth', { payload: 'x'.repeat(80) }), /RECORD_LIMIT_EXCEEDED|STORAGE_LIMIT_EXCEEDED/);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it('enforces duration, memory, queues, snapshot budgets, and normalization throughput', () => {
    let monotonic = 0;
    let rss = 10;
    const limits = resourceLimits({ maxDurationMs: 100, maxRestSnapshots: 1, maxPendingMessages: 1, maxBufferedEventsPerSymbol: 1, maxRssBytes: 100, maxNormalizedRecordsPerSecond: 1 });
    const guard = new BinancePilotResourceGuard(limits, () => monotonic, () => rss);
    guard.admitRestSnapshot();
    assert.throws(() => guard.admitRestSnapshot(), /SNAPSHOT_BUDGET_EXHAUSTED/);
    guard.setPendingMessages(1);
    assert.throws(() => guard.setPendingMessages(2), /PENDING_QUEUE_LIMIT_EXCEEDED/);
    guard.setBufferedEvents(1);
    assert.throws(() => guard.setBufferedEvents(2), /BUFFER_LIMIT_EXCEEDED/);
    guard.recordNormalizedRecord(1);
    assert.throws(() => guard.recordNormalizedRecord(2), /NORMALIZATION_RATE_LIMIT_EXCEEDED/);
    rss = 101;
    assert.throws(() => guard.check(), /RSS_LIMIT_EXCEEDED/);
    rss = 10; monotonic = 100;
    assert.throws(() => guard.check(), /HARD_DURATION_LIMIT/);
  });

  it('establishes the native snapshot bridge before requiring pu continuity and fails closed on later gaps', () => {
    const collector = new BinanceL2Collector(4);
    collector.ingestDepth({ U: 98, u: 99, pu: 10, E: 1, b: [], a: [] });
    collector.ingestDepth({ U: 100, u: 101, pu: 55, E: 2, b: [['100', '2']], a: [] });
    const bootstrap = collector.bootstrap({ lastUpdateId: 100, bids: [['99', '1']], asks: [['101', '1']] });
    assert.deepEqual(bootstrap.map((event) => event.type), ['DEPTH_STALE_DROPPED', 'DEPTH_APPLIED']);
    assert.equal(collector.getLastUpdateId(), 101);
    assert.deepEqual(collector.ingestDepth({ U: 102, u: 102, pu: 99, E: 3, b: [], a: [] }).map((event) => event.type), ['GAP_DETECTED', 'RESYNC_REQUIRED']);
    assert.equal(collector.getState(), 'INVALIDATED');
  });

  it('runs a complete synthetic capture path and keeps L2 and trade evidence separate', async () => {
    const sink = new MemorySink();
    const client = new FixtureClient();
    const transport = new FixtureTransport();
    let timerCallback;
    const pilot = new BinancePublicMarketDataPilot({
      runId: 'synthetic-path', sink, client, transport, now: fixedNow,
      monotonicNow: () => 0, rssNow: () => 1,
      setTimer: (callback) => { timerCallback = callback; return 1; }, clearTimer: () => {},
      limits: resourceLimits(),
    });
    await pilot.start();
    transport.emit('PUBLIC', depthEvent('BTCUSDT', 101, 100));
    transport.emit('MARKET', tradeEvent('BTCUSDT', 7));
    const result = await pilot.stop('OPERATOR_STOP');
    assert.equal(client.calls.length, 2);
    assert.deepEqual(transport.groups.slice(0, 2), ['PUBLIC', 'MARKET']);
    assert.equal(sink.records.some((record) => record.kind === 'raw' && record.stream === 'depth'), true);
    assert.equal(sink.records.some((record) => record.kind === 'normalized' && record.stream === 'aggtrade'), true);
    assert.equal(sink.receipt.counts['collector:BTCUSDT:depth_applied'], 1);
    assert.equal(sink.receipt.counts['collector:BTCUSDT:trade_accepted'], 1);
    assert.equal(sink.receipt.integrity, 'COMPLETE');
    assert.deepEqual(result, { receiptPath: '/memory/session-receipt.json', receiptSha256: 'a'.repeat(64) });
    assert.equal(typeof timerCallback, 'function');
  });

  it('invalidates L2 and performs one bounded REST resynchronization after public-stream failure', async () => {
    const sink = new MemorySink();
    const client = new FixtureClient();
    const transport = new FixtureTransport();
    const pilot = pilotFixture('public-recovery', sink, client, transport);
    await pilot.start();
    transport.emit('PUBLIC', { type: 'ERROR', group: 'PUBLIC', reason: 'fixture-disconnect' });
    await waitUntil(() => client.calls.length === 4);
    assert.equal(client.calls.length, 4);
    assert.equal(transport.groups.filter((group) => group === 'PUBLIC').length, 2);
    transport.emit('PUBLIC', { type: 'ERROR', group: 'PUBLIC', reason: 'second-disconnect' });
    await pilot.waitForStop();
    assert.match(sink.receipt.terminationReason, /CONNECTION_RECOVERY_BUDGET_EXHAUSTED:PUBLIC/);
    assert.equal(sink.receipt.integrity, 'PARTIAL');
  });

  it('reconnects the trade stream without fabricating an L2 resynchronization', async () => {
    const sink = new MemorySink();
    const client = new FixtureClient();
    const transport = new FixtureTransport();
    const pilot = pilotFixture('market-recovery', sink, client, transport);
    await pilot.start();
    transport.emit('MARKET', { type: 'CLOSE', group: 'MARKET', reason: 'fixture-close' });
    await waitUntil(() => transport.groups.filter((group) => group === 'MARKET').length === 2);
    assert.equal(client.calls.length, 2);
    transport.emit('MARKET', { type: 'CLOSE', group: 'MARKET', reason: 'second-close' });
    await pilot.waitForStop();
    assert.equal(sink.receipt.counts.trade_stream_availability_gap, 2);
    assert.match(sink.receipt.terminationReason, /CONNECTION_RECOVERY_BUDGET_EXHAUSTED:MARKET/);
  });

  it('uses the inclusive snapshot bridge before and after snapshot arrival, then native pu continuity', () => {
    for (const buffered of [false, true]) {
      const collector = new BinanceL2Collector();
      const first = { U: 98, u: 100, pu: 4, E: 1, b: [['99', '2']], a: [] };
      if (buffered) collector.ingestDepth(first);
      collector.bootstrap({ lastUpdateId: 100, bids: [['99', '1']], asks: [['101', '1']] });
      if (!buffered) collector.ingestDepth(first);
      assert.equal(collector.getState(), 'LIVE');
      assert.equal(collector.book().bids[0][1], '2');
      assert.equal(collector.ingestDepth({ ...first, U: 105, u: 110, pu: 100 })[0].type, 'DEPTH_APPLIED');
      assert.equal(collector.ingestDepth({ ...first, U: 111, u: 112, pu: 109 })[0].type, 'GAP_DETECTED');
    }
    const invalid = new BinanceL2Collector();
    invalid.bootstrap({ lastUpdateId: 100, bids: [], asks: [] });
    assert.equal(invalid.ingestDepth({ U: 101, u: 102, pu: 100, E: 1, b: [], a: [] })[0].type, 'GAP_DETECTED');
  });

  it('bounds admission, drains accepted work, and reconciles terminal queue accounting on saturation', async () => {
    const sink = new MemorySink();
    const transport = new FixtureTransport();
    const pilot = new BinancePublicMarketDataPilot({
      runId: 'queue-saturation', sink, client: new FixtureClient(), transport,
      now: fixedNow, monotonicNow: () => 0, rssNow: () => 1,
      setTimer: () => 1, clearTimer: () => {}, limits: resourceLimits({ maxPendingMessages: 2 }),
    });
    await pilot.start();
    for (let id = 0; id < 3; id++) transport.emit('MARKET', tradeEvent('BTCUSDT', id));
    await pilot.waitForStop();
    const m = sink.receipt.resourceObservations;
    assert.equal(m.arrivals, 3);
    assert.equal(m.admitted, 2);
    assert.equal(m.rejected, 1);
    assert.equal(m.processed, 2);
    assert.equal(m.pendingAtStop, 0);
    assert.equal(m.queuePeak, 2);
    assert.equal(m.admitted, m.processed + m.failed + m.discarded);
    assert.equal(sink.receipt.integrity, 'PARTIAL');
  });

  it('admits exactly 4000 waiting events and rejects event 4001', async () => {
    const sink = new MemorySink();
    const transport = new FixtureTransport();
    const pilot = new BinancePublicMarketDataPilot({
      runId: 'queue-4000', sink, client: new FixtureClient(), transport,
      now: fixedNow, monotonicNow: () => 0, rssNow: () => 1,
      setTimer: () => 1, clearTimer: () => {},
      limits: resourceLimits({ maxPendingMessages: 4000, maxNormalizedRecordsPerSecond: 10000, maxArtifactBytes: 10_000_000 }),
    });
    await pilot.start();
    for (let id = 0; id < 4001; id++) transport.emit('MARKET', tradeEvent('BTCUSDT', id));
    await pilot.waitForStop();
    const m = sink.receipt.resourceObservations;
    assert.equal(m.admitted, 4000);
    assert.equal(m.processed, 4000);
    assert.equal(m.rejected, 1);
    assert.equal(m.queuePeak, 4000);
    assert.equal(m.pendingAtStop, 0);
    assert.equal(sink.receipt.terminationReason, 'PILOT_PENDING_QUEUE_LIMIT_EXCEEDED');
  });

  it('integrates queue occupancy and measures queue, persistence, normalization and apply costs', async () => {
    let clock = 0;
    const sink = new MemorySink();
    const transport = new FixtureTransport();
    const pilot = new BinancePublicMarketDataPilot({
      runId: 'queue-timing', sink, client: new FixtureClient(), transport,
      now: () => new Date('2026-11-22T18:00:01.000Z'), monotonicNow: () => clock++, rssNow: () => 1,
      setTimer: () => 1, clearTimer: () => {}, limits: resourceLimits(),
    });
    await pilot.start();
    transport.emit('PUBLIC', depthEvent('BTCUSDT', 101, 100));
    transport.emit('MARKET', tradeEvent('BTCUSDT', 7));
    await pilot.stop('OPERATOR_STOP');
    const m = sink.receipt.resourceObservations;
    for (const name of ['queueEventMilliseconds', 'queueWaitMs', 'queueWaitMaxMs', 'normalizationMs', 'persistenceMs', 'receiveToL2ApplyMs']) assert.ok(m[name] > 0, name);
    assert.equal(m.l2Applications, 1);
    assert.equal(sink.receipt.symbolValidity.BTCUSDT, 'LIVE');
    assert.equal(sink.receipt.symbolValidity.ETHUSDT, 'BOOTSTRAPPED');
  });

  it('accounts failed and discarded events without continuing persistence after a sink failure', async () => {
    const sink = new MemorySink();
    const transport = new FixtureTransport();
    const pilot = pilotFixture('queue-fault', sink, new FixtureClient(), transport);
    await pilot.start();
    sink.append = async () => { throw new Error('fixture-disk-failure'); };
    for (let id = 0; id < 3; id++) transport.emit('MARKET', tradeEvent('BTCUSDT', id));
    await pilot.waitForStop();
    const m = sink.receipt.resourceObservations;
    assert.equal(m.failed, 1);
    assert.equal(m.discarded, 2);
    assert.equal(m.pendingAtStop, 0);
    assert.equal(m.admitted, m.processed + m.failed + m.discarded);
    assert.equal(sink.receipt.integrity, 'PARTIAL');
  });

  it('keeps recovered interruptions incomplete even after an operator stop', async () => {
    const sink = new MemorySink();
    const transport = new FixtureTransport();
    const pilot = pilotFixture('recovered-gap', sink, new FixtureClient(), transport);
    await pilot.start();
    transport.emit('MARKET', { type: 'CLOSE', group: 'MARKET' });
    await waitUntil(() => transport.groups.length === 3);
    await pilot.stop('OPERATOR_STOP');
    assert.equal(sink.receipt.integrity, 'PARTIAL');
    assert.equal(sink.receipt.resourceObservations.arrivals, sink.receipt.resourceObservations.admitted);
  });

  it('uses a supervisor plan with an independent hard stop, cgroup memory limit, clean environment, and confined writable root', async () => {
    const script = new URL('../scripts/run-binance-public-md-pilot-supervised.sh', import.meta.url);
    const { stdout } = await execFileAsync('/usr/bin/bash', [script.pathname, '--print-plan', 'fixture-plan'], { cwd: new URL('..', import.meta.url).pathname });
    assert.match(stdout, /NETWORK_EXECUTION_NOT_PERFORMED/);
    assert.match(stdout, /RuntimeMaxSec=1920s/);
    assert.match(stdout, /MemoryMax=1G/);
    assert.match(stdout, /KillMode=control-group/);
    assert.match(stdout, /ReadWritePaths=\/var\/tmp\/axodus-binance-public-md-pilot/);
    assert.match(stdout, /env -i/);
    assert.match(stdout, /--capture/);
  });

  it('contains no private Binance route or order-submission capability in the pilot composition', async () => {
    const sourceRoot = new URL('../src/market-data/binance/', import.meta.url);
    const names = [
      'BinancePublicMarketDataPilot.ts', 'BinanceUsdMFuturesPublicClient.ts',
      'BinanceUsdMFuturesPublicWebSocketTransport.ts', 'binance-public-pilot-runner.ts',
    ];
    const source = (await Promise.all(names.map((name) => readFile(new URL(name, sourceRoot), 'utf8')))).join('\n');
    assert.doesNotMatch(source, /\/fapi\/v1\/(?:order|listenKey|positionRisk|account)/);
    assert.doesNotMatch(source, /X-MBX-APIKEY|signature=|secretKey|submitOrder|placeOrder/);
    assert.match(source, /PILOT_ENVIRONMENT_CONTAINS_PROHIBITED_CREDENTIAL_VARIABLE_NAME/);
  });

  it('preserves official-limit uncertainty as a network-execution blocker and records REST rate-limit evidence', async () => {
    assert.equal(BINANCE_USDM_PUBLIC_CONTRACT.networkExecutionDisposition, 'BLOCKED_OFFICIAL_USDM_LIMITS_UNVERIFIED');
    assert.equal(BINANCE_USDM_PUBLIC_CONTRACT.unresolvedOfficialLimits.length, 5);
    assert.throws(() => assertBinanceUsdMPublicNetworkContractReady(), /BLOCKED_OFFICIAL_USDM_LIMITS_UNVERIFIED/);
    const client = new BinanceUsdMFuturesPublicClient({ transport: { async get() { return { status: 200, headers: { get: (name) => name.toLowerCase() === 'x-mbx-used-weight-1m' ? '12' : null }, async text() { return JSON.stringify({ lastUpdateId: 100, bids: [['99', '1']], asks: [['101', '1']] }); }, async json() { throw new Error('text path expected'); } }; } } });
    const response = await client.getDepthWithRaw('BTCUSDT', 1000);
    assert.deepEqual(response.rateLimitEvidence, { responseStatus: 200, usedWeight1m: '12' });
    const limited = new BinanceUsdMFuturesPublicClient({ transport: { async get() { return { status: 429, headers: { get: (name) => name.toLowerCase() === 'retry-after' ? '2' : null }, async json() { return {}; } }; } } });
    await assert.rejects(() => limited.getDepth('BTCUSDT', 1000), /rate limited.*retry-after=2/);
  });
});

async function createArtifactFixture(runId) {
  const base = await mkdtemp(join(tmpdir(), 'axodus-binance-pilot-artifacts-'));
  const root = join(base, 'root');
  await mkdir(root, { mode: 0o700 }); await chmod(root, 0o700);
  const sink = await BinancePilotArtifactSink.create(options(root, runId));
  await sink.append('raw', 'BTCUSDT', 'depth', { z: 1, a: 2 });
  await sink.append('normalized', 'BTCUSDT', 'depth', { schemaVersion: '1', value: 3 });
  const beforeFinalize = await readdir(sink.getRunDirectory());
  const receipt = await sink.finalize(sessionReceipt(runId));
  const afterFinalize = await readdir(sink.getRunDirectory());
  return { beforeFinalize, afterFinalize, receipt, cleanup: () => rm(base, { recursive: true, force: true }) };
}

function options(artifactRoot, runId) { return { artifactRoot, runId, maxTotalBytes: 1_000_000, maxFileBytes: 100_000, maxRecordBytes: 10_000 }; }
function sessionReceipt(runId) { return { schemaVersion: '1', runId, source: { venue: 'BINANCE', market: 'USD_M_FUTURES', environment: 'MAINNET_PUBLIC_DATA' }, startedAt: '2026-11-22T18:00:00.000Z', stoppedAt: '2026-11-22T18:01:00.000Z', terminationReason: 'OPERATOR_STOP', implementation: { collectorRevision: 'fixture', normalizationRevision: 'fixture', endpointContractRevision: 'fixture' }, endpointConfiguration: ['fixture'], counts: { raw: 1 }, resourceObservations: { rss: 1 }, artifacts: [], integrity: 'COMPLETE' }; }
function resourceLimits(overrides = {}) { return { maxDurationMs: 60_000, maxRestSnapshots: 4, maxWebSocketConnections: 2, maxBufferedEventsPerSymbol: 4, maxPendingMessages: 16, maxArtifactBytes: 1_000_000, maxRssBytes: 1_000_000, maxNormalizedRecordsPerSecond: 100, ...overrides }; }

class MemorySink {
  records = [];
  receipt;
  async append(kind, symbol, stream, value) { this.records.push({ kind, symbol, stream, value }); }
  async finalize(receipt) { this.receipt = receipt; return { receiptPath: '/memory/session-receipt.json', receiptSha256: 'a'.repeat(64), artifacts: [] }; }
}

class FixtureClient {
  calls = [];
  async getDepthWithRaw(symbol, limit) {
    this.calls.push({ symbol, limit });
    const lastUpdateId = this.calls.length <= 2 ? 100 : 200;
    return { snapshot: { lastUpdateId, bids: [['99', '2']], asks: [['101', '2']] }, rawPayload: JSON.stringify({ lastUpdateId, bids: [['99', '2']], asks: [['101', '2']] }) };
  }
}

class FixtureTransport {
  groups = [];
  callbacks = new Map();
  connectStreams(_symbols, group, callback) {
    this.groups.push(group); this.callbacks.set(group, callback);
    return { url: `fixture://${group.toLowerCase()}`, close() {} };
  }
  emit(group, event) { this.callbacks.get(group)?.(event); }
}

function pilotFixture(runId, sink, client, transport) {
  return new BinancePublicMarketDataPilot({
    runId, sink, client, transport, now: fixedNow, monotonicNow: () => 0, rssNow: () => 1,
    setTimer: () => 1, clearTimer: () => {}, limits: resourceLimits(),
  });
}

function depthEvent(symbol, updateId, previous) { return { type: 'DEPTH', symbol, receivedAt: '2026-11-22T18:00:00.100Z', rawPayload: '{}', data: { U: previous, u: updateId, pu: previous, E: 1, b: [['100', '1']], a: [] } }; }
function tradeEvent(symbol, id) { return { type: 'TRADE', symbol, receivedAt: '2026-11-22T18:00:00.200Z', rawPayload: '{}', data: { a: id, p: '100', q: '1', T: 1, m: false } }; }
async function waitUntil(predicate, timeoutMs = 1000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('fixture timeout');
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}
