import { createHash } from 'node:crypto';
// DEV consumption only. Compass owns temperature on this path.
export const route = '/api/compass?profile=M30&strategy=MICROTREND_SCALPER_V1_0';
const strategy = { strategyId: 'white-rabbit.microtrend-scalper', revision: '1.0.0-dev' };
const contractVersion = '1.0.0';
const sha = value => createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex');
const isSha = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const M5 = 300_000;
const floor = (at, step) => Math.floor(at / step) * step;
const key = (...parts) => JSON.stringify(parts);
function timestamp(value) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : NaN;
}
function check(ok, code) {
  if (!ok) throw new Error(code);
}

export function normalizeCompass(body, now) {
  const m15Profile = body?.contractVersion === '1.1.0';
  const version = m15Profile ? '1.1.0' : contractVersion;
  const profileStep = m15Profile ? 3 * M5 : 6 * M5;
  const sentinelClose = m15Profile ? body?.snapshotCutoffs?.m15CloseAt : body?.snapshotCutoffs?.m30CloseAt;
  if (m15Profile) check(body.sentinelProfile === 'M15' && body.status === 'CURRENT' &&
    isSha(body.sentinelSnapshotId) && timestamp(body.sentinelAvailableAt) <= timestamp(body.asOfAt) &&
    timestamp(body.sentinelAvailableAt) >= timestamp(sentinelClose), 'COMPASS_M15_IDENTITY_INVALID');
  const asOf = timestamp(body?.asOfAt);
  check(body?.strategy === 'White Rabbit Strategies / MicroTrend Scalper' && body.version === '1.0' &&
    body.contractVersion === version && body.profile === 'MICROTREND_SCALPER_V1_0' && body.operationallyActionable === false &&
    asOf <= now && floor(asOf, M5) === floor(now, M5) &&
    Array.isArray(body.rows) && body.rows.length <= 1000, 'COMPASS_ENVELOPE_INVALID');
  const cutoffs = body.snapshotCutoffs;
  check(timestamp(sentinelClose) === floor(asOf, profileStep) &&
    timestamp(cutoffs?.m5CloseAt) === floor(asOf, M5), 'COMPASS_CUTOFF_INVALID');
  const observations = [];
  const seen = new Map();
  const sides = new Map();
  for (const row of body.rows) {
    const { symbol, side, eligibility, directionM15, temperatureM5, recovery, candleCloseAt,
      evidence, reason, admission, observationSha256, ema21M5Reference } = row;
    const close = timestamp(candleCloseAt);
    check(typeof symbol === 'string' && /^[A-Z0-9]{1,24}$/.test(symbol) &&
      ['LONG', 'SHORT', null].includes(side) && ['ELIGIBLE', 'STALE'].includes(eligibility) &&
      ['VALID', 'INVALID', 'UNKNOWN'].includes(directionM15) &&
      ['ADMITTED', 'PENDING'].includes(admission) &&
      (temperatureM5 !== 'HOT' || admission === 'ADMITTED') &&
      (temperatureM5 !== 'PENDING_ADMISSION' || admission === 'PENDING') &&
      (ema21M5Reference === null || Number.isFinite(ema21M5Reference) && ema21M5Reference > 0) &&
      ['UNKNOWN', 'PENDING_ADMISSION', 'HOT', 'COLD', 'DETERIORATED', 'RECOVERING'].includes(temperatureM5) &&
      Number.isInteger(recovery) && recovery >= 0 && recovery <= 2 &&
      close === floor(asOf, M5) && typeof reason === 'string' && /^[A-Z0-9_]{1,100}$/.test(reason),
    'COMPASS_ROW_INVALID');

    let m15 = null;
    let m5 = null;
    let m30CloseAt = null;
    let fresh = false;
    if (evidence !== null) {
      const available5 = timestamp(evidence?.m5AvailableAt);
      const close15 = timestamp(evidence?.m15CloseAt);
      const available15 = timestamp(evidence?.m15AvailableAt);
      const expiry = timestamp(evidence?.validUntil);
      check(isSha(evidence?.m5InputSha256) && (evidence.ref === null || typeof evidence.ref === 'string') &&
        eligibility === 'ELIGIBLE' && side !== null &&
        (m15Profile ? evidence.sentinelCloseAt === sentinelClose &&
          evidence.sentinelSnapshotId === body.sentinelSnapshotId &&
          evidence.sentinelAvailableAt === body.sentinelAvailableAt &&
          timestamp(evidence.sentinelAvailableAt) <= asOf : evidence.m30CloseAt === sentinelClose) &&
        close15 === floor(asOf, 3 * M5) && close15 <= available15 && available15 <= asOf &&
        close <= available5 && available5 <= asOf && asOf < expiry &&
        expiry <= Math.min(close + M5, floor(asOf, profileStep) + profileStep),
      'COMPASS_EVIDENCE_INVALID');
      fresh = now < expiry;
      if (m15Profile && directionM15 === 'VALID') {
        check(Number.isFinite(evidence.closeM15) && Number.isFinite(evidence.ema9M15) &&
          evidence.closeM15 > 0 && evidence.ema9M15 > 0 &&
          (side === 'LONG' ? evidence.closeM15 > evidence.ema9M15 : evidence.closeM15 < evidence.ema9M15),
          'COMPASS_M15_DIRECTION_INVALID');
      }
      m30CloseAt = m15Profile ? null : evidence.m30CloseAt;
      m15 = { closeAt: evidence.m15CloseAt, availableAt: evidence.m15AvailableAt, expiresAt: evidence.validUntil };
      m5 = { closeAt: candleCloseAt, availableAt: evidence.m5AvailableAt, expiresAt: evidence.validUntil };
    } else {
      check(admission === 'PENDING' && directionM15 === 'UNKNOWN' && temperatureM5 === 'UNKNOWN' && recovery === 0, 'COMPASS_EVIDENCE_REQUIRED');
    }
    const identity = sha([body.profile, version, symbol, side, candleCloseAt, eligibility,
      admission, directionM15, temperatureM5, recovery, reason, evidence === null ? null : [
        ...(m15Profile ? [evidence.sentinelCloseAt, evidence.sentinelSnapshotId, evidence.sentinelAvailableAt]
          : [evidence.m30CloseAt]), evidence.m15CloseAt, evidence.m15AvailableAt, evidence.m5AvailableAt,
        evidence.validUntil, evidence.ref, evidence.m5InputSha256]]);
    check(observationSha256 === identity, 'COMPASS_OBSERVATION_HASH_INVALID');
    observations.push(identity);
    const observationKey = key(strategy.strategyId, strategy.revision, symbol, side, candleCloseAt);
    if (m15Profile) check(!seen.has(observationKey), 'COMPASS_OBSERVATION_DUPLICATE');
    const record = { ...strategy, symbol, side, eligibility, m30CloseAt, m15, m5, fresh,
      directionM15, temperatureM5, recovery, reason, observationKey,
      admission, contractVersion: version, observationSha256, snapshotSha256: body.snapshotSha256,
      ...(m15Profile ? { sentinelProfile:'M15', sentinelCloseAt:sentinelClose, sentinelSnapshotId:body.sentinelSnapshotId } : {}),
      ema21M5Reference,
      evidenceStatus: !evidence ? 'UNKNOWN' : !fresh ? 'EXPIRED' : directionM15 === 'UNKNOWN' ? 'UNKNOWN' : 'CURRENT',
      proposedReservationKey: side && m5 ? key(strategy.strategyId, strategy.revision, symbol, candleCloseAt) : null,
      entryAllowed: false };
    check(!sides.has(symbol) || sides.get(symbol) === side, 'COMPASS_SIDE_CONFLICT');
    sides.set(symbol, side);
    check(!seen.has(observationKey) || JSON.stringify(seen.get(observationKey)) === JSON.stringify(record),
      'COMPASS_OBSERVATION_CONFLICT');
    seen.set(observationKey, record);
  }
  check(body.snapshotSha256 === sha([body.profile, version, sentinelClose, cutoffs.m5CloseAt, ...(m15Profile ? [body.sentinelSnapshotId] : []), observations.sort()]), 'COMPASS_SNAPSHOT_HASH_INVALID');
  return [...seen.values()];
}
