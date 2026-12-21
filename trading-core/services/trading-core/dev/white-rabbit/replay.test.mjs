import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const cli = fileURLToPath(new URL('./replay.mjs', import.meta.url));
const start = Date.parse('2026-12-14T00:00:00Z');
const iso = minutes => new Date(start + minutes * 60000).toISOString();
function sample(n, relation, side = 'LONG', extra = {}) {
  const sign = side === 'LONG' ? 1 : -1;
  const bar = (close, span, values) => ({ closeAt: iso(close), availableAt: iso(close + 0.01),
    expiresAt: iso(close + span), ...values });
  return { symbol: 'BTCUSDT', side, evaluatedAt: iso(n + 0.02),
    m15: bar(Math.floor(n / 15) * 15, 15, { close: 100 + sign, ema9: 100 }),
    m5: bar(n, 5, { ema5: 100 + sign * relation, ema9: 100 }),
    m1: bar(n, 1, { close: 101, ema5: 102, ema9: 100, ema21: 99 }), ...extra };
}
function invoke(frames, scenario) {
  return spawnSync(process.execPath, [cli], { encoding: 'utf8', input: JSON.stringify({
    schemaVersion: 1, scenario, strategyId: 'white-rabbit.microtrend-scalper', revision: '1.0.0-dev', frames,
  }) });
}
function replay(frames) {
  const response = invoke(frames);
  assert.equal(response.status, 0, response.stderr);
  return JSON.parse(response.stdout).results;
}

for (const side of ['LONG', 'SHORT']) {
  test(side + ' closed cross, two distinct recovery closes, extension and idempotence', () => {
    const f = (n, relation) => sample(n, relation, side, { openPositionId: 'paper1' });
    const frames = [f(0, 1), f(5, -1), f(5, -1), f(10, 1), f(10, 1), f(15, 2), f(20, 5)];
    const rows = replay(frames);
    assert.deepEqual(rows.map(r => r.temperature), ['UNKNOWN', 'COLD', 'COLD', 'COLD', 'COLD', 'HOT', 'HOT']);
    assert.equal(rows[1].reason, 'M5_COLD');
    assert.equal(rows.filter(r => r.exitIntent).length, 0);
    assert.ok(rows.every(r => r.entry.intent === null && !r.alert.authoritative));
    assert.equal(rows[1].entry.dedupeKey, rows[2].entry.dedupeKey);
    assert.equal(invoke(frames).stdout, invoke(frames).stdout);
  });
}

test('M15 invalidation exits independently; M1 alert and missing evidence never exit', () => {
  const a = sample(0, 1, 'LONG', { openPositionId: 'old' });
  const b = sample(5, 1, 'LONG', { openPositionId: 'old', m15: { ...a.m15, close: 99 } });
  const rows = replay([a, b]);
  assert.equal(rows[0].alert.state, 'CLOSE_IN_EMA_ZONE');
  assert.equal(rows[0].exitIntent, null);
  assert.equal(rows[1].exitIntent, null);
  assert.equal(JSON.parse(invoke([a,b], 'B1').stdout).results[1].exitIntent.reason, 'M15_INVALIDATED');
  const [missing] = replay([sample(15, 1, 'LONG', { m15: a.m15, m5: null, m1: null, openPositionId: 'old' })]);
  assert.equal(missing.context, 'UNKNOWN');
  assert.equal(missing.exitIntent, null);
});

test('future evidence and conflicting M5 replay fail closed', () => {
  const future = sample(0, 1);
  future.m1.availableAt = iso(0.5);
  assert.match(invoke([future]).stderr, /FUTURE_EVIDENCE/);
  assert.match(invoke([sample(0, 1), sample(0, -1)]).stderr, /M5_REPLAY_CONFLICT/);
});

test('gap does not count as a second confirmation and symbols remain isolated', () => {
  const rows = replay([sample(0, 1), sample(5, -1), sample(10, 1),
    sample(20, 1), sample(20, 1, 'LONG', { symbol: 'ETHUSDT' }), sample(25, 1)]);
  assert.deepEqual(rows.map(r => r.temperature), ['UNKNOWN', 'COLD', 'COLD', 'COLD', 'UNKNOWN', 'HOT']);
});
