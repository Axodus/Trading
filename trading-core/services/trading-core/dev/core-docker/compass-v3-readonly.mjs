const MODEL = 'COMPASS_M5_GENERIC_REQ01_DEV_V1';
const STATES = ['HOT', 'OBSERVING', 'COLD', 'UNKNOWN'];
const MINUTE = 60_000;
const M5 = 5 * MINUTE;
const M30 = 6 * M5;
const SYMBOL = /^[A-Z0-9]{1,20}USDT$/;
const timestamp = value => typeof value === 'string'
  && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value ? Date.parse(value) : NaN;
const blocked = reason => ({ allowed: false, entryAllowed: false, reason });

export function normalizeCompassV3(body, receivedAt, now = Date.now()) {
  const received = timestamp(receivedAt);
  if (!(received <= now && now - received <= 10_000)) return blocked('RECEIPT_STALE_OR_INVALID');
  if (body?.schemaVersion !== 1 || body.modelVersion !== MODEL
      || body.source !== 'Sentinel V3 Rev.03 / closed M5') return blocked('CONTRACT_IDENTITY_INVALID');
  if (!['CURRENT', 'VALID'].includes(body.status) || body.acquisitionStatus !== 'READY') return blocked('SNAPSHOT_NOT_CURRENT');
  const m30 = timestamp(body.sentinelCloseAt), available = timestamp(body.sentinelAvailableAt);
  const m5 = timestamp(body.m5CloseAt), expiry = timestamp(body.validUntil);
  if (!(m30 === Math.floor(now / M30) * M30 && m30 <= available && available <= received
      && m5 >= m30 && m5 <= Math.floor(now / M5) * M5
      && now < expiry && expiry <= Math.min(m30 + M30, m5 + M5))) return blocked('SNAPSHOT_STALE_OR_MISALIGNED');
  const rows = body.results;
  if (!Array.isArray(rows) || rows.length > 1010 || !Number.isInteger(body.eligibleCount)
      || body.eligibleCount !== rows.length || !Number.isInteger(body.classifiedCount)
      || body.classifiedCount > rows.length || !/^([a-f0-9]{64})$/.test(body.sentinelSnapshotId ?? '')) {
    return blocked('RESULT_SET_INVALID');
  }
  const counts = Object.fromEntries(STATES.map(state => [state, 0]));
  const seen = new Map();
  for (const row of rows) {
    if (!row || typeof row.symbol !== 'string' || !SYMBOL.test(row.symbol)
        || !STATES.includes(row.state) || !['LONG', 'SHORT', null].includes(row.side)
        || (row.state !== 'UNKNOWN' && row.side === null)
        || timestamp(row.m30CloseAt) !== m30 || timestamp(row.m5CloseAt) !== m5
        || timestamp(row.sourceTime) > received
        || (row.evidenceTime !== null && timestamp(row.evidenceTime) > received)
        || !(row.state === 'UNKNOWN' && row.evidenceTime === null || m5 <= timestamp(row.evidenceTime))
        || !(now < timestamp(row.expiresAt)
          && timestamp(row.expiresAt) <= Math.min(expiry, m5 + M5))
        || typeof row.snapshotId !== 'string' || !/^[a-f0-9]{64}$/.test(row.snapshotId)) {
      return blocked('RESULT_ROW_INVALID');
    }
    if (seen.has(row.symbol)) return blocked('DUPLICATE_SYMBOL');
    seen.set(row.symbol, row);
    counts[row.state] += 1;
  }
  if (STATES.some(state => body.counts?.[state] !== counts[state])) return blocked('COUNTS_MISMATCH');
  return { allowed: false, entryAllowed: false, reason: 'READ_ONLY_CONTRACT_VALID',
    modelVersion: body.modelVersion, source: body.source, receivedAt, sentinelCloseAt: body.sentinelCloseAt,
    sentinelAvailableAt: body.sentinelAvailableAt, m5CloseAt: body.m5CloseAt, validUntil: body.validUntil,
    eligibleCount: body.eligibleCount, classifiedCount: body.classifiedCount, counts,
    snapshotId: body.sentinelSnapshotId, rows: rows.map(row => ({ symbol: row.symbol, side: row.side,
      state: row.state, reasons: row.reasons, evidenceTime: row.evidenceTime, expiresAt: row.expiresAt,
      eligible: true, entryAllowed: false })) };
}
