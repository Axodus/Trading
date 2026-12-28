import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { normalizeCompass, route } from './compass-adapter.mjs';

test('packaged Sentinel GET feeds Trading for LONG, SHORT and missing evidence', async () => {
  const stage = process.env.WHITE_RABBIT_SENTINEL_FIXTURE_STAGE;
  assert.ok(stage, 'provide the extracted DEV fixture archive');
  const { startProfileWatchServer } = await import(pathToFileURL(join(stage,
    'trading-core/services/trading-core/dev/sentinel-profile-watch/server.mjs')));
  const scratch = await mkdtemp(join(tmpdir(), 'white-rabbit-contract-'));
  const C = 1800000000000;
  let now = C + 500, cutoff = C, candleClose = C;
  const iso = ms => new Date(ms).toISOString();
  const model = join(scratch, 'model.json');
  const rows = [['LONG', 'LONG'], ['SHORT', 'SHORT'], ['MISS', 'LONG']].map(([name, direction]) =>
    ({ symbol: name + 'USDT', direction, state: 'ELIGIBLE', lastObservedAt: iso(C) }));
  const candles = sign => Array.from({ length: 96 }, (_, i) => {
    const close = candleClose - (95 - i) * 300000;
    return { closeAt: iso(close), availableAt: iso(close + 100), close: 200 + sign * i, closed: true };
  });
  let app;
  try {
    const writeModel = () => writeFile(model, JSON.stringify({ readModelVersion: 1, mode: 'RECORDED_R1M3',
      operationallyActionable: false, profileId: 'M30', health: 'VALID_DATA', rows: rows.map(row => ({ ...row, lastObservedAt: iso(cutoff) })),
      lastRound: { closeAt: iso(cutoff), finishedAt: iso(cutoff + 200), terminalState: 'COMPLETED' } }), { mode: 0o600 });
    await writeModel();
    app = await startProfileWatchServer({ port: 0, clock: () => now, readModelPath: model,
      compassWorker: { tick: async () => {}, getEvidence: async () => Object.fromEntries(rows.slice(0, 2).map((r, i) =>
        [r.symbol, { m5: candles(i === 0 ? 1 : -1), evidenceDeadlineAt: iso(candleClose + 1000) }])) } });
    const response = await fetch(app.address + route);
    assert.equal(response.status, 200);
    const wire = await response.json();
    const [long, short, missing] = normalizeCompass(wire, now);
    assert.deepEqual([long, short].map(r => [r.side, r.directionM15, r.temperatureM5, r.admission, r.entryAllowed]),
      [['LONG', 'VALID', 'PENDING_ADMISSION', 'PENDING', false], ['SHORT', 'VALID', 'PENDING_ADMISSION', 'PENDING', false]]);
    assert.equal(missing.evidenceStatus, 'UNKNOWN');
    assert.equal(missing.reason, 'M5_EVIDENCE_UNAVAILABLE');
    assert.equal(missing.entryAllowed, false);
    assert.equal(normalizeCompass(wire, C + 1000)[0].evidenceStatus, 'EXPIRED');
    assert.equal(long.snapshotSha256, wire.snapshotSha256);
    assert.equal(short.observationSha256, wire.rows[1].observationSha256);
    assert.throws(() => normalizeCompass({ ...wire, contractVersion: '2.0.0' }, now), /ENVELOPE_INVALID/);
    assert.throws(() => normalizeCompass({ ...wire, snapshotSha256: '0'.repeat(64) }, now), /SNAPSHOT_HASH_INVALID/);
    assert.throws(() => normalizeCompass({ ...wire, rows: [{ ...wire.rows[0], reason: 'OTHER' }, ...wire.rows.slice(1)] },
      now), /OBSERVATION_HASH_INVALID/);
    assert.throws(() => normalizeCompass(wire, C + 300000), /COMPASS_ENVELOPE_INVALID/);
    const invalid = await fetch(app.address + route.replace('V1_0', 'V9_0'));
    assert.equal(invalid.status, 400);
    candleClose = C + 300000;
    now = candleClose + 500;
    const admitted = normalizeCompass(await (await fetch(app.address + route)).json(), now);
    assert.deepEqual(admitted.slice(0, 2).map(r => [r.temperatureM5, r.recovery]), [['HOT', 2], ['HOT', 2]]);
    cutoff = candleClose = C + 1800000;
    now = cutoff + 500;
    await writeModel();
    const rollover = normalizeCompass(await (await fetch(app.address + route)).json(), now);
    assert.deepEqual(rollover.slice(0, 2).map(r => [r.admission, r.recovery]), [['PENDING', 1], ['PENDING', 1]]);
    assert.equal(rollover[2].evidenceStatus, 'UNKNOWN');
    assert.equal(rollover[2].temperatureM5, 'UNKNOWN');
    assert.ok(rollover.every(r => !r.entryAllowed && !Object.hasOwn(r, 'exitIntent')));
  } finally {
    await app?.close();
    await rm(scratch, { recursive: true, force: true });
  }
});

test('packaged projector recovery outside EMA21 order remains HOT in Trading', async () => {
  const { projectMicrotrend } = await import(pathToFileURL(join(process.env.WHITE_RABBIT_SENTINEL_FIXTURE_STAGE,
    'trading-core/services/trading-core/compass/microtrend-v1.mjs')));
  const start = 1800000000000, step = 300000, iso = ms => new Date(ms).toISOString();
  const symbol = 'FIXUSDT';
  // Producer test-microtrend.mjs regression inputs at 3d9ffcf.
  const prices = [...Array.from({ length: 61 }, (_, i) => 100 + i), 30, 117, 189, 141];
  const keys = [];
  for (const side of ['LONG', 'SHORT']) {
    for (const count of [1, 2]) {
      const bars = prices.slice(0, count === 1 ? -1 : undefined).map((price, i) => ({
        closeAt: iso(start + i * step), availableAt: iso(start + i * step + 10),
        close: side === 'LONG' ? price : 400 - price, closed: true }));
      const now = Date.parse(bars.at(-1).closeAt) + 100;
      const m30 = Math.floor(now / (6 * step)) * 6 * step;
      const state = { health: 'VALID_DATA',
        lastRound: { terminalState: 'COMPLETED', closeAt: iso(m30), finishedAt: iso(m30 + 1) },
        rows: [{ symbol, state: 'ELIGIBLE', direction: side, lastObservedAt: iso(m30) }] };
      const evidence = { [symbol]: { m5: bars, evidenceDeadlineAt: iso(now + 1000) } };
      const wire = projectMicrotrend(state, evidence, now, { [symbol]: iso(start + 60 * step) });
      const [result] = normalizeCompass(wire, now);
      assert.equal(result.recovery, count);
      assert.equal(result.temperatureM5, count === 1 ? 'RECOVERING' : 'HOT');
      assert.equal(result.admission, 'ADMITTED');
      assert.equal(result.entryAllowed, false);
      if (count === 2) keys.push(result);
    }
  }
  assert.notEqual(keys[0].observationKey, keys[1].observationKey);
  assert.equal(keys[0].proposedReservationKey, keys[1].proposedReservationKey);
});

for (const side of ['LONG', 'SHORT']) {
  test('exported producer HTTP fixture permits first DEV HOT for ' + side, async () => {
    const stage = process.env.WHITE_RABBIT_SENTINEL_FIXTURE_STAGE;
    const { stdout } = await promisify(execFile)(process.execPath, [join(stage, 'test-round.mjs'), stage], {
      env: { ...process.env, MICROTREND_FIXTURE: '1', MICROTREND_SIDE: side }, timeout: 15000,
    });
    const { first, second } = stdout.split('\n').filter(line => line.startsWith('{')).map(JSON.parse).at(-1);
    const [pending] = normalizeCompass(first, Date.parse(first.asOfAt));
    const [hot] = normalizeCompass(second, Date.parse(second.asOfAt));
    assert.equal(pending.side, side);
    assert.equal(hot.side, side);
    assert.deepEqual([pending.admission, pending.recovery, pending.temperatureM5], ['PENDING', 1, 'PENDING_ADMISSION']);
    assert.deepEqual([hot.admission, hot.recovery, hot.temperatureM5, hot.reason],
      ['ADMITTED', 2, 'HOT', 'M5_INITIAL_TWO_CLOSES']);
    assert.equal(Date.parse(hot.m5.closeAt) - Date.parse(pending.m5.closeAt), 300000);
    assert.deepEqual(normalizeCompass(second, Date.parse(second.asOfAt) + 1), [hot]);
    assert.notEqual(hot.observationKey, pending.observationKey);
    assert.equal(hot.entryAllowed, false);
  });
}
