// Offline only: injected transport and REST client, no network construction.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir, cpus, totalmem, release, platform, arch } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { BinanceL2Collector, BinancePublicMarketDataPilot, BinancePilotArtifactSink } from '../../../../dist-test/trading-core/services/trading-core/src/index.js';

globalThis.fetch = () => { throw new Error('OFFLINE_BENCHMARK_NETWORK_FORBIDDEN'); };
globalThis.WebSocket = class { constructor() { throw new Error('OFFLINE_BENCHMARK_NETWORK_FORBIDDEN'); } };

const snapshot = { lastUpdateId: 100, bids: [['99', '1']], asks: [['101', '1']] };
const events = Array.from({ length: 500 }, (_, index) => ({
  type: 'DEPTH', symbol: 'BTCUSDT', receivedAt: '2026-11-30T00:00:00.000Z',
  rawPayload: JSON.stringify({ U: 100 + index, u: 101 + index, pu: index ? 100 + index : 1, E: index, b: [['99', String(index + 1)]], a: [] }),
  data: { U: 100 + index, u: 101 + index, pu: index ? 100 + index : 1, E: index, b: [['99', String(index + 1)]], a: [] },
}));
function replay() {
  const collector = new BinanceL2Collector();
  collector.bootstrap(snapshot);
  for (const event of events) assert.equal(collector.ingestDepth(event.data)[0].type, 'DEPTH_APPLIED');
  assert.equal(collector.getState(), 'LIVE');
  return createHash('sha256').update(JSON.stringify(collector.book())).digest('hex');
}
const replayDigest = replay();
assert.equal(replay(), replayDigest);
const base = await mkdtemp(join(tmpdir(), 'axodus-binance-offline-benchmark-'));
const samples = [];
try {
  for (let trial = 0; trial < 3; trial++) {
    for (const mode of ['memory', 'filesystem']) {
      let receipt;
      const sink = mode === 'filesystem'
        ? await BinancePilotArtifactSink.create({ artifactRoot: base, runId: `trial-${trial}`, maxTotalBytes: 10_000_000, maxFileBytes: 5_000_000, maxRecordBytes: 100_000 })
        : { async append() {}, async finalize(value) { receipt = value; return { receiptPath: '/memory', receiptSha256: '0'.repeat(64), artifacts: [] }; } };
      const callbacks = new Map();
      const pilot = new BinancePublicMarketDataPilot({
        runId: `trial-${trial}`, sink, includeBookTicker: false,
        now: () => new Date('2026-11-30T00:00:00.000Z'),
        client: { async getDepthWithRaw() { return { snapshot, rawPayload: JSON.stringify(snapshot) }; } },
        transport: { connectStreams(_symbols, group, callback) { callbacks.set(group, callback); return { url: 'fixture://offline', close() {} }; } },
      });
      const started = performance.now();
      await pilot.start();
      for (const event of events) callbacks.get('PUBLIC')(event);
      const result = await pilot.stop('OPERATOR_STOP');
      const elapsedMs = performance.now() - started;
      if (mode === 'filesystem') {
        receipt = JSON.parse(await readFile(result.receiptPath, 'utf8'));
        assert.equal(createHash('sha256').update(await readFile(result.receiptPath)).digest('hex'), result.receiptSha256);
        for (const artifact of receipt.artifacts) {
          const bytes = await readFile(join(base, `trial-${trial}`, artifact.relativePath));
          assert.equal(bytes.byteLength, artifact.bytes);
          assert.equal(createHash('sha256').update(bytes).digest('hex'), artifact.sha256);
          assert.equal(bytes.toString().trim().split('\n').length, artifact.records);
        }
      }
      const metrics = receipt.resourceObservations;
      assert.equal(metrics.admitted, events.length);
      assert.equal(metrics.processed, events.length);
      assert.equal(metrics.pendingAtStop, 0);
      assert.equal(receipt.integrity, 'COMPLETE');
      samples.push({ trial, mode, elapsedMs, eventsPerSecond: events.length * 1000 / elapsedMs, metrics });
    }
  }
  process.stdout.write(JSON.stringify({ schemaVersion: '1', scope: 'DEVELOPMENT_ONLY', network: 'NOT_USED', baseline: '46b872690a9ca6c1ab56de4daf68a56458199bc7', runtime: { node: process.version, platform: platform(), arch: arch(), release: release(), cpu: cpus()[0]?.model, logicalCpus: cpus().length, totalMemoryBytes: totalmem() }, eventCount: events.length, replayDigest, samples, limitations: 'Synthetic fixed-depth workload; filesystem cache and JIT affect results. No cross-host or historical performance comparison. Not a saturation qualification or production benchmark.' }, null, 2) + '\n');
} finally { await rm(base, { recursive: true, force: true }); }
