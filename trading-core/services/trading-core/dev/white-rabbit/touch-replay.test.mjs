import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const cli = fileURLToPath(new URL('./touch-replay.mjs', import.meta.url));
const C = 1800000000000;
const iso = ms => new Date(C + ms).toISOString();
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function fixture(side = 'LONG', options = {}) {
  const symbol = 'TESTUSDT', profile = 'MICROTREND_SCALPER_V1_0', contractVersion = '1.0.0';
  const { temperature = 'HOT', direction = 'VALID' } = options;
  const e = [iso(0), iso(0), iso(50), iso(50), iso(300000), 'fixture', '1'.repeat(64)];
  const reason = temperature === 'HOT' ? 'M5_INITIAL_TWO_CLOSES' : 'M5_EMA5_9_ADVERSE_CROSS';
  const observationSha256 = sha([profile, contractVersion, symbol, side, iso(0), 'ELIGIBLE',
    'ADMITTED', direction, temperature, 2, reason, e]);
  const row = { symbol, side, candleCloseAt: iso(0), eligibility: 'ELIGIBLE', admission: 'ADMITTED',
    directionM15: direction, temperatureM5: temperature, recovery: 2, reason, observationSha256,
    ema21M5Reference: 105,
    evidence: Object.fromEntries(['m30CloseAt', 'm15CloseAt', 'm15AvailableAt', 'm5AvailableAt',
      'validUntil', 'ref', 'm5InputSha256'].map((k, i) => [k, e[i]])) };
  const long = side === 'LONG';
  return { symbol, side, evaluatedAt: iso(120200), compass: { profile, contractVersion,
    asOfAt: iso(120100), strategy: 'White Rabbit Strategies / MicroTrend Scalper', version: '1.0',
    operationallyActionable: false, snapshotCutoffs: { m30CloseAt: iso(0), m5CloseAt: iso(0) },
    snapshotSha256: sha([profile, contractVersion, iso(0), iso(0), [observationSha256]]), rows: [row] },
  candle: { symbol, closed: true, openAt: iso(60000), closeAt: iso(120000), availableAt: iso(120100),
    open: 104, high: long ? 105 : 108, low: 101, close: long ? 104 : 102 },
  reference: { symbol, mode: 'PRE_INTERVAL_DEV_FIXTURE', closeAt: iso(0), availableAt: iso(4),
    ema5: long ? 101 : 108, ema9: long ? 99 : 110 } };
}

function run(frames) {
  const response = spawnSync(process.execPath, [cli], { input: JSON.stringify({ schemaVersion: 1, frames }),
    encoding: 'utf8' });
  assert.equal(response.status, 0, response.stderr);
  const output = JSON.parse(response.stdout);
  assert.equal(output.execution, 'DISABLED');
  assert.ok(output.results.every(row => row.entryAllowed === false && !Object.hasOwn(row, 'price')));
  return output.results;
}

test('LONG and SHORT wick touch can confirm only after final M1 arrival', () => {
  for (const side of ['LONG', 'SHORT']) {
    const frame = fixture(side);
    const [open, future, confirmed] = run([
      { ...frame, evaluatedAt: iso(119999), candle: { ...frame.candle, closed: false } },
      { ...frame, evaluatedAt: iso(120050) }, frame,
    ]);
    assert.equal(open.reason, 'M1_NOT_CLOSED');
    assert.equal(future.reason, 'M1_TIME_INVALID');
    assert.equal(confirmed.reason, 'M1_EMA5_TOUCH_CONFIRMED');
    assert.ok(confirmed.candidateKey);
  }
});

test('no touch, stale candle, and post-open EMA evidence cannot confirm', () => {
  const frame = fixture();
  const rows = run([{ ...frame, candle: { ...frame.candle, low: 102 } },
    { ...frame, reference: { ...frame.reference, availableAt: iso(60001) } },
    { ...frame, evaluatedAt: iso(180000) }]);
  assert.deepEqual(rows.map(r => r.reason), ['M1_NO_TOUCH', 'M1_REFERENCE_NOT_CAUSAL', 'M1_EXPIRED']);
});

test('Compass direction and temperature remain prerequisites', () => {
  for (const frames of [[fixture('LONG', { temperature: 'COLD' })], [fixture('SHORT', { direction: 'INVALID' })]]) {
    assert.equal(run(frames)[0].reason, 'COMPASS_CONTEXT_UNAVAILABLE');
  }
});

test('repeat and opposing side share one candidate key per pair/M5', () => {
  const long = fixture(), short = fixture('SHORT');
  const [first, repeat, opposite] = run([long, long, short]);
  assert.equal(repeat.reason, 'M5_CANDIDATE_ALREADY_RECORDED');
  assert.equal(opposite.reason, repeat.reason);
  assert.equal(first.candidateKey, run([short])[0].candidateKey);
});

function captured(close, delay, { hole = false } = {}) {
  const bars = Array.from({ length: 50 }, (_, i) => {
    const end = close - (49 - i) * 60000;
    const price = String(149 + end / 60000);
    return { symbol: 'TESTUSDT', closeAt: iso(end), openAt: iso(end - 60000),
      receivedAt: iso(Math.max(end + 3000, close + delay - 2)),
      open: price, close: price, high: '160', low: '90', volume: '1' };
  });
  if (hole) bars[20].closeAt = bars[21].closeAt;
  return { capturedAt: iso(close + delay), snapshot: { source: 'BINANCE_USDM_PUBLIC_REST',
    schemaVersion: 1, interval: '1m', closeAt: iso(close), publishedAt: iso(close + delay - 1),
    validUntil: iso(close + 60000), rows: [{ symbol: 'TESTUSDT', status: 'AVAILABLE', kind: 'CANDIDATE', bars }] } };
}

test('PAPER_M1 CLI uses previous captured snapshot when the adjacent close arrived after open', () => {
  const { candle, reference, ...frame } = fixture();
  frame.evaluatedAt = iso(123100);
  const paperM1 = { touch: captured(120000, 3026), history: captured(0, 7030) };
  const [row] = run([{ ...frame, paperM1 }]);
  assert.equal(row.reason, 'M1_EMA5_TOUCH_CONFIRMED');
  assert.ok(row.candidateKey);
  assert.equal(run([{ ...frame, paperM1: { ...paperM1, history: captured(60000, 7030) } }])[0].reason,
    'M1_CAPTURE_INVALID_OR_LATE');
  assert.equal(run([{ ...frame, paperM1: { ...paperM1, history: captured(-60000, 7030) } }])[0].reason,
    'M1_REFERENCE_NOT_CAUSAL');
  assert.equal(run([{ ...frame, paperM1: { ...paperM1, history: captured(0, 7030, { hole: true }) } }])[0].reason,
    'M1_WINDOW_DISCONTINUOUS');
});
