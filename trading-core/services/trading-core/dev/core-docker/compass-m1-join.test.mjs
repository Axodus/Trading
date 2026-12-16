import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCompassM1Join } from './compass-m1-join.mjs';

const now = Date.parse('2026-12-16T13:11:10.000Z');
const iso = ms => new Date(ms).toISOString();
function inputs() {
  const minute = Math.floor(now / 60_000) * 60_000, m30 = Math.floor(now / 1_800_000) * 1_800_000;
  const bars = Array.from({ length: 50 }, (_, i) => {
    const close = minute - (49 - i) * 60_000;
    return { symbol: 'AAAUSDT', openAt: iso(close - 60_000), closeAt: iso(close), receivedAt: iso(close + 100), open: '10', high: '11', low: '9', close: '10', volume: '1' };
  });
  const m1 = { schemaVersion: 1, source: 'BINANCE_USDM_PUBLIC_REST', interval: '1m', sentinelCloseAt: iso(m30),
    closeAt: iso(minute), publishedAt: iso(minute + 1000), validUntil: iso(minute + 60_000),
    budget: { used: 1, limit: 10, local: 1, observed: 1, remaining: 9, circuitUntil: 0 },
    rows: [{ symbol: 'AAAUSDT', kind: 'CANDIDATE', status: 'AVAILABLE', bars }] };
  const m5 = Math.floor(now / 300_000) * 300_000;
  const result = { symbol: 'AAAUSDT', side: 'LONG', state: 'HOT', reasons: ['FIXTURE'], evidenceTime: iso(m5 + 100),
    sourceTime: iso(m30 + 1000), m30CloseAt: iso(m30), m5CloseAt: iso(m5), expiresAt: iso(m5 + 300_000), snapshotId: 'a'.repeat(64) };
  const compass = { schemaVersion: 1, modelVersion: 'COMPASS_M5_GENERIC_REQ01_DEV_V1', source: 'Sentinel V3 Rev.03 / closed M5',
    eligibleCount: 1, classifiedCount: 1, counts: { HOT: 1, OBSERVING: 0, COLD: 0, UNKNOWN: 0 }, results: [result],
    status: 'CURRENT', sentinelCloseAt: iso(m30), sentinelAvailableAt: iso(m30 + 1000), sentinelSnapshotId: 'b'.repeat(64),
    m5CloseAt: iso(m5), validUntil: iso(m5 + 300_000), acquisitionStatus: 'READY' };
  return { m1, compass, receivedAt: iso(now) };
}

test('joins fresh matching M1 and Sentinel V3 snapshots without entry permission', () => {
  const input = inputs();
  const result = validateCompassM1Join(input.m1, input.compass, input.receivedAt, now);
  assert.equal(result.reason, 'READ_ONLY_JOIN_VALID');
  assert.equal(result.joinedCount, 1);
  assert.equal(result.rows[0].compassState, 'HOT');
  assert.equal(result.rows[0].m1Bars, 50);
  assert.equal(result.entryAllowed, false);
});

test('rejects expired, mismatched and malformed M1 before joining', () => {
  const input = inputs();
  assert.equal(validateCompassM1Join({ ...input.m1, validUntil: iso(now - 1) }, input.compass, input.receivedAt, now).reason, 'M1_EXPIRED_OR_FUTURE');
  assert.equal(validateCompassM1Join({ ...input.m1, sentinelCloseAt: iso(now - 3_600_000) }, input.compass, input.receivedAt, now).reason, 'M30_SNAPSHOT_MISMATCH');
  assert.equal(validateCompassM1Join({ ...input.m1, unexpected: true }, input.compass, input.receivedAt, now).reason, 'M1_SCHEMA_INVALID');
});
