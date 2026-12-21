import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCompassV3 } from './compass-v3-readonly.mjs';

const now = Date.parse('2026-12-16T13:11:00.000Z');
const iso = ms => new Date(ms).toISOString();
const row = (symbol, side, state, m30, m5, expiry) => ({ symbol, side, state, reasons: ['FIXTURE'],
  evidenceTime: iso(m5 + 200), sourceTime: iso(m30 + 4000), m30CloseAt: iso(m30), m5CloseAt: iso(m5),
  expiresAt: iso(expiry), snapshotId: 'a'.repeat(64) });
function snapshot() {
  const m30 = Math.floor(now / 1_800_000) * 1_800_000, m5 = Math.floor(now / 300_000) * 300_000;
  const results = [row('AAAUSDT', 'LONG', 'HOT', m30, m5, m5 + 300_000),
    row('BBBUSDT', 'SHORT', 'OBSERVING', m30, m5, m5 + 300_000),
    { ...row('CCCUSDT', null, 'UNKNOWN', m30, m5, m5 + 300_000), evidenceTime: null }];
  return { body: { schemaVersion: 1, modelVersion: 'COMPASS_M5_GENERIC_REQ01_DEV_V1',
    source: 'Sentinel V3 Rev.03 / closed M5', eligibleCount: 3, classifiedCount: 2,
    counts: { HOT: 1, OBSERVING: 1, COLD: 0, UNKNOWN: 1 }, results,
    status: 'CURRENT', sentinelCloseAt: iso(m30), sentinelAvailableAt: iso(m30 + 5000),
    sentinelSnapshotId: 'b'.repeat(64), m5CloseAt: iso(m5), validUntil: iso(m5 + 300_000),
    acquisitionStatus: 'READY' }, receivedAt: iso(now) };
}

test('normalizes current Sentinel V3 GET without opening an entry gate', () => {
  const input = snapshot();
  const out = normalizeCompassV3(input.body, input.receivedAt, now);
  assert.equal(out.reason, 'READ_ONLY_CONTRACT_VALID');
  assert.deepEqual(out.counts, { HOT: 1, OBSERVING: 1, COLD: 0, UNKNOWN: 1 });
  assert.equal(out.eligibleCount, 3);
  assert.equal(out.rows.length, 3);
  assert.ok(out.rows.every(x => x.entryAllowed === false && x.eligible));
});

test('fails closed on version, stale snapshot, duplicates and tampered counts', () => {
  const input = snapshot();
  assert.equal(normalizeCompassV3({ ...input.body, modelVersion: 'old' }, input.receivedAt, now).reason, 'CONTRACT_IDENTITY_INVALID');
  assert.equal(normalizeCompassV3(input.body, iso(now - 11_000), now).reason, 'RECEIPT_STALE_OR_INVALID');
  assert.equal(normalizeCompassV3({ ...input.body, results: [...input.body.results, input.body.results[0]], eligibleCount: 4, classifiedCount: 4 }, input.receivedAt, now).reason, 'DUPLICATE_SYMBOL');
  assert.equal(normalizeCompassV3({ ...input.body, counts: { ...input.body.counts, HOT: 2 } }, input.receivedAt, now).reason, 'COUNTS_MISMATCH');
});
