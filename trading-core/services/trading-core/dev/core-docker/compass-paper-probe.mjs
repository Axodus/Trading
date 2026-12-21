import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { get } from 'node:http';
import { spawnSync } from 'node:child_process';

const [project, config, override, fixtureFile] = process.argv.slice(2);
const fixture = JSON.parse(readFileSync(fixtureFile, 'utf8'));
const newSeries = () => randomUUID().replaceAll('-', '');
const localUrl = 'http://127.0.0.1:4177/api/compass?profile=M30';

function readCompass() {
  return new Promise(resolve => {
    const request = get(localUrl, { headers: { accept: 'application/json', 'cache-control': 'no-store' } }, response => {
      if (response.statusCode !== 200) { response.destroy(); resolve(null); return; }
      let bytes = 0;
      const chunks = [];
      response.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > 2_000_000) { request.destroy(); resolve(null); }
        else chunks.push(chunk);
      });
      response.on('error', () => resolve(null));
      response.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks))); } catch { resolve(null); }
      });
    });
    const timeout = setTimeout(() => request.destroy(), 4_000);
    request.on('error', () => resolve(null));
    request.on('close', () => clearTimeout(timeout));
  });
}

function paper(bundle) {
  const result = spawnSync('docker', ['compose', '-p', project, '-f', config, '-f', override,
    'exec', '-T', 'core', 'node', 'scripts/core-dev-strategy-paper.mjs'],
  { input: JSON.stringify(bundle), encoding: 'utf8', timeout: 40_000 });
  assert.equal(result.status, 0, result.stdout || result.stderr || String(result.error));
  const output = JSON.parse(result.stdout);
  assert.equal(output.realOrderGate, 'CLOSED');
  assert.equal(output.provider, 'simulation');
  return output;
}

const iso = ms => new Date(ms).toISOString();
const symbol = 'BTCUSDT';

function envelope(seriesId, state = 'HOT', variant = null) {
  const now = Date.now(), m30 = Math.floor(now / 1_800_000) * 1_800_000, m5 = Math.floor(now / 300_000) * 300_000;
  const side = variant === 'wrong-side' ? 'SHORT' : 'LONG';
  const rowSymbol = variant === 'wrong-pair' ? 'ETHUSDT' : symbol;
  const key = 'a'.repeat(64);
  const row = { symbol: rowSymbol, side, state, sourceTime: iso(m30), m5CloseAt: iso(m5),
    evidenceTime: iso(variant === 'future' ? now + 60_000 : m5),
    expiresAt: iso(variant === 'expired' ? now - 1 : m5 + 300_000), observationId: `${key}:${rowSymbol}:${side}` };
  const results = variant === 'removed' ? [] : variant === 'duplicate'
    ? [row, { ...row, side: 'SHORT', state: 'COLD' }] : [row];
  const counts = Object.fromEntries(['HOT', 'OBSERVING', 'COLD', 'UNKNOWN'].map(value =>
    [value, results.filter(x => x.state === value).length]));
  const feed = variant === 'unavailable' ? null : { schemaVersion: 1,
    modelVersion: variant === 'bad-model' ? 'COMPASS_M5_TREND_V0_2' : 'COMPASS_M5_TREND_V0_3_PULLBACK_HOT',
    source: 'BINANCE_USDM_PUBLIC_REST', sentinelMode: 'LIVE_DEV_PUBLIC', status: 'CURRENT',
    acquisitionStatus: 'READY', sentinelCloseAt: iso(m30), sentinelAvailableAt: iso(m30),
    asOfAt: iso(m30), validUntilAt: iso(m30 + 1_800_000), snapshotFingerprint: key,
    results, eligibleCount: results.length, counts };
  return { schemaVersion: 1, purpose: 'FIXTURE_REPLAY', symbol, seriesId, receivedAt: iso(now), feed };
}

const feed = await readCompass();
function compare(compass) {
  const result = paper({ compass: { ...compass, purpose: 'LOCAL_READ_ONLY' } });
  assert.equal(result.simulatedFills, 0);
  return result.comparison;
}

const observed = compare({ schemaVersion: 1, receivedAt: iso(Date.now()), feed });
console.log(JSON.stringify({ check: 'REAL_COMPASS_GET', model: feed?.modelVersion ?? null,
  status: feed?.status ?? null, counts: feed?.counts ?? null, closeAt: feed?.sentinelCloseAt ?? null,
  ...observed, additionalCandidates: observed.candidates - observed.hotOnly, simulatedFills: 0 }));

const firstEntry = fixture.decisions.findIndex(row => row.action === 'ENTER');
assert.ok(firstEntry >= 0);
assert.equal(fixture.decisions.filter(row => row.action === 'ENTER').length, 2);
assert.equal(fixture.decisions.filter(row => row.action === 'EXIT').length, 1);
const prefix = { ...fixture, candles: fixture.candles.slice(0, firstEntry + 1),
  decisions: fixture.decisions.slice(0, firstEntry + 1) };
const seriesId = newSeries();
const remaining = 300_000 - Date.now() % 300_000;
if (remaining <= 5_000) await new Promise(resolve => setTimeout(resolve, remaining + 50));
const open = paper({ ...prefix, compass: envelope(seriesId) });
assert.equal(open.simulatedFills, 1);
assert.equal(open.entryGates[0].reason, 'CURRENT_ELIGIBLE_HOT');
assert.equal(open.paused, 'paused');
const followup = paper({ ...fixture, compass: envelope(seriesId, 'COLD') });
assert.equal(followup.simulatedFills, 0);
assert.equal(followup.simulatedExits, 1);
assert.equal(followup.positionQty, '0');
assert.equal(followup.entryGates[0].reason, 'PAIR_COLD');
assert.equal(followup.paused, 'paused');
console.log(JSON.stringify({ check: 'FIXTURE_HOT_THEN_COLD', entry: open, downgrade: followup }));
for (const [variant, reason] of [
  ['removed', 'PAIR_NOT_ELIGIBLE'], ['wrong-pair', 'PAIR_NOT_ELIGIBLE'],
  ['wrong-side', 'SIDE_MISMATCH'], ['expired', 'HOT_EVIDENCE_INVALID_OR_EXPIRED'],
  ['future', 'HOT_EVIDENCE_INVALID_OR_EXPIRED'], ['duplicate', 'DUPLICATE_SYMBOL'],
  ['bad-model', 'FEED_IDENTITY_INVALID'], ['unavailable', 'FEED_UNAVAILABLE'],
]) {
  const denied = paper({ ...prefix, compass: envelope(newSeries(), 'HOT', variant) });
  assert.equal(denied.simulatedFills, 0);
  assert.equal(denied.entryGates[0].reason, reason);
  assert.equal(denied.paused, 'paused');
  console.log(JSON.stringify({ check: `FIXTURE_${variant}`, gate: denied.entryGates[0], simulatedFills: 0 }));
}
const noSignal = { ...fixture, candles: fixture.candles.slice(0, firstEntry),
  decisions: fixture.decisions.slice(0, firstEntry) };
for (const state of ['HOT', 'OBSERVING']) {
  const compass = envelope(newSeries(), state);
  const control = compare(compass);
  assert.equal(control.candidates, 1);
  assert.equal(control.hotOnly, Number(state === 'HOT'));
  const flat = paper({ ...noSignal, compass });
  assert.equal(flat.simulatedFills, 0);
  assert.deepEqual(flat.entryGates, []);
  assert.equal(flat.paused, 'paused');
  const entry = paper({ ...prefix, compass });
  assert.equal(entry.simulatedFills, 1);
  assert.equal(entry.entryGates[0].reason, 'CURRENT_ELIGIBLE_' + state);
  const closed = paper({ ...fixture, compass: envelope(compass.seriesId, state, 'expired') });
  assert.equal(closed.simulatedExits, 1);
  assert.equal(closed.positionQty, '0');
  assert.equal(closed.entryGates[0].reason, state + '_EVIDENCE_INVALID_OR_EXPIRED');
  assert.equal(closed.simulatedFills, 0);
  assert.equal(closed.paused, 'paused');
  console.log(JSON.stringify({ check: 'FIXTURE_' + state, control, noSignalFills: flat.simulatedFills,
    entryFills: entry.simulatedFills, expiredGate: closed.entryGates[0], exits: closed.simulatedExits }));
}
const unknown = paper({ ...prefix, compass: envelope(newSeries(), 'UNKNOWN') });
assert.equal(unknown.simulatedFills, 0);
assert.equal(unknown.entryGates[0].reason, 'PAIR_UNKNOWN');
console.log(JSON.stringify({ check: 'FIXTURE_UNKNOWN', gate: unknown.entryGates[0], simulatedFills: 0 }));
