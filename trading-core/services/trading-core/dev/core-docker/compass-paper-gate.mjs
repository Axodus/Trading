const MODEL = 'COMPASS_M5_TREND_V0_3_PULLBACK_HOT';
const STATES = ['HOT', 'OBSERVING', 'COLD', 'UNKNOWN'];
const M30 = 1_800_000, M5 = 300_000;
export const SYMBOL = /^[A-Z0-9]{2,20}USDT$/;
const timestamp = value => typeof value === 'string'
  && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value ? Date.parse(value) : NaN;

const reject = reason => ({ allowed: false, reason });

function validateSnapshot(envelope, now) {
  const feed = envelope?.feed;
  if (envelope?.schemaVersion !== 1 || !feed) return reject('FEED_UNAVAILABLE');
  const received = timestamp(envelope.receivedAt);
  if (!(received <= now && now - received <= 10_000)) return reject('FEED_RECEIPT_STALE_OR_INVALID');
  if (feed.schemaVersion !== 1 || feed.modelVersion !== MODEL
      || feed.source !== 'BINANCE_USDM_PUBLIC_REST' || feed.sentinelMode !== 'LIVE_DEV_PUBLIC') {
    return reject('FEED_IDENTITY_INVALID');
  }
  if (feed.status !== 'CURRENT' || feed.acquisitionStatus !== 'READY') return reject('FEED_NOT_CURRENT');
  const m30 = timestamp(feed.sentinelCloseAt), available = timestamp(feed.sentinelAvailableAt);
  const expiry = timestamp(feed.validUntilAt);
  if (!(m30 === Math.floor(now / M30) * M30 && m30 <= available && available <= received
      && timestamp(feed.asOfAt) === available && now < expiry && expiry <= m30 + M30)) {
    return reject('SENTINEL_WINDOW_INVALID_OR_EXPIRED');
  }
  const rows = feed.results;
  if (!Array.isArray(rows) || rows.length > 1000 || rows.length !== feed.eligibleCount
      || typeof feed.snapshotFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(feed.snapshotFingerprint)) {
    return reject('ELIGIBLE_SET_INVALID');
  }
  const seen = new Map();
  const counts = Object.fromEntries(STATES.map(state => [state, 0]));
  for (const row of rows) {
    if (typeof row?.symbol !== 'string' || !SYMBOL.test(row.symbol) || !STATES.includes(row.state)
        || !(row.side === 'LONG' || row.side === 'SHORT' || row.state === 'UNKNOWN' && row.side === null)) {
      return reject('ELIGIBLE_ROW_INVALID');
    }
    if (seen.has(row.symbol)) return reject('DUPLICATE_SYMBOL');
    seen.set(row.symbol, row);
    counts[row.state] += 1;
  }
  if (!feed.counts || STATES.some(state => feed.counts[state] !== counts[state])) return reject('COUNTS_MISMATCH');
  return { seen, m30, received, expiry, feed };
}

function assess(snapshot, symbol, side, now) {
  const { seen, m30, received, expiry, feed } = snapshot;
  const row = seen.get(symbol);
  if (!row) return reject('PAIR_NOT_ELIGIBLE');
  if (row.state === 'COLD' || row.state === 'UNKNOWN') return reject('PAIR_' + row.state);
  if (row.side !== side) return reject('SIDE_MISMATCH');
  const m5 = timestamp(row.m5CloseAt), evidence = timestamp(row.evidenceTime), rowExpiry = timestamp(row.expiresAt);
  if (!(m5 === Math.floor(now / M5) * M5 && m5 >= m30 && m5 <= evidence && evidence <= received
      && timestamp(row.sourceTime) === m30 && now < rowExpiry && rowExpiry <= Math.min(expiry, m5 + M5)
      && row.observationId === `${feed.snapshotFingerprint}:${symbol}:${side}`)) {
    return reject(row.state + '_EVIDENCE_INVALID_OR_EXPIRED');
  }
  return { allowed: true, reason: 'CURRENT_ELIGIBLE_' + row.state, expiresAt: row.expiresAt, m5CloseAt: row.m5CloseAt };
}

export function compassEntryGate(envelope, symbol, side, now = Date.now()) {
  const snapshot = validateSnapshot(envelope, now);
  return snapshot.seen ? assess(snapshot, symbol, side, now) : snapshot;
}

export function compareCandidates(envelope, now = Date.now()) {
  const snapshot = validateSnapshot(envelope, now);
  if (!snapshot.seen) return { rejection: snapshot.reason, rows: [], candidates: 0, hotOnly: 0 };
  const rows = Array.from(snapshot.seen.values(), ({ symbol, side, state }) => {
    const gate = assess(snapshot, symbol, side, now);
    return { symbol, side, state, ...gate, hotOnly: gate.allowed && state === 'HOT' };
  });
  return { rejection: null, rows, candidates: rows.filter(row => row.allowed).length,
    hotOnly: rows.filter(row => row.hotOnly).length };
}
