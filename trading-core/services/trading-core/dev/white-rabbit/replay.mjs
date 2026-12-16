import { readFileSync } from 'node:fs';

const strategyId = 'white-rabbit.microtrend-scalper';
const revision = '1.0.0-dev';
const minute = 60_000;
const windows = { m15: 15 * minute, m5: 5 * minute, m1: minute };

function requireThat(ok, code) {
  if (!ok) throw new Error(code);
}

function time(value) {
  const ms = Date.parse(value);
  requireThat(Number.isFinite(ms) && new Date(ms).toISOString() === value, 'INVALID_UTC');
  return ms;
}

function evidence(bar, now, step, fields) {
  if (bar == null) return null;
  const close = time(bar.closeAt);
  const available = time(bar.availableAt);
  const expiry = time(bar.expiresAt);
  requireThat(close % step === 0 && close <= available && available < expiry &&
    expiry <= close + step && fields.every(k => Number.isFinite(bar[k]) && bar[k] > 0), 'INVALID_EVIDENCE');
  requireThat(close <= now && available <= now, 'FUTURE_EVIDENCE');
  return { bar, close, current: now < expiry && close === Math.floor(now / step) * step,
    identity: JSON.stringify([bar.closeAt, bar.availableAt, bar.expiresAt, ...fields.map(k => bar[k])]) };
}

function temperature(track, m5, sign) {
  if (!m5) return;
  const { bar, close, current, identity } = m5;
  if (track.lastM5 && close <= track.lastM5.close) {
    requireThat(track.m5Identities.get(close) === identity, 'M5_REPLAY_CONFLICT');
    return;
  }
  track.m5Identities.set(close, identity);
  const previous = track.lastM5;
  const relation = Math.sign((bar.ema5 - bar.ema9) * sign);
  const contiguous = previous?.close + windows.m5 === close;
  if (!contiguous || !current) track.streak = 0;
  if ((!contiguous || !current) && track.temperature === 'HOT') track.temperature = 'UNKNOWN';
  if (current && contiguous && previous.current && previous.relation >= 0 && relation < 0) {
    track.temperature = 'COLD';
    track.streak = 0;
  } else if (current && track.temperature === 'COLD') {
    track.streak = relation > 0 ? track.streak + 1 : 0;
    if (track.streak === 2) track.temperature = 'HOT';
  }
  track.lastM5 = { close, current, relation };
}

export function replay(input) {
  requireThat(input?.schemaVersion === 1 && input.strategyId === strategyId &&
    input.revision === revision && Array.isArray(input.frames), 'REPLAY_CONTRACT_INVALID');
  const { stopBps = -10, takeProfitBps = 25 } = input.references ?? {};
  requireThat(Number.isFinite(stopBps) && stopBps < 0 &&
    Number.isFinite(takeProfitBps) && takeProfitBps > 0, 'REFERENCES_INVALID');
  const tracks = new Map();
  const exits = new Set();
  let prior = -Infinity;
  const results = input.frames.map(frame => {
    const now = time(frame.evaluatedAt);
    const { symbol, side, openPositionId = null } = frame;
    requireThat(now >= prior && typeof symbol === 'string' && /^[A-Z0-9]{1,24}$/.test(symbol) &&
      ['LONG', 'SHORT'].includes(side) &&
      (openPositionId === null || (typeof openPositionId === 'string' &&
        /^[A-Za-z0-9_-]{1,80}$/.test(openPositionId))), 'FRAME_INVALID');
    prior = now;
    const key = JSON.stringify([symbol, side]);
    if (!tracks.has(key)) tracks.set(key, { temperature: 'UNKNOWN', streak: 0, lastM5: null, m5Identities: new Map() });
    const track = tracks.get(key);
    const sign = side === 'LONG' ? 1 : -1;
    const m15 = evidence(frame.m15, now, windows.m15, ['close', 'ema9']);
    const m5 = evidence(frame.m5, now, windows.m5, ['ema5', 'ema9']);
    const m1 = evidence(frame.m1, now, windows.m1, ['close', 'ema5', 'ema9', 'ema21']);
    temperature(track, m5, sign);
    const m15State = !m15?.current ? 'UNKNOWN' : (m15.bar.close - m15.bar.ema9) * sign > 0 ?
      'ALIGNED' : (m15.bar.close === m15.bar.ema9 ? 'NEUTRAL' : 'INVALIDATED');
    const m5State = m5?.current && m5.close === track.lastM5?.close ? track.temperature : 'UNKNOWN';
    const alert = !m1?.current ? 'NO_CURRENT_EVIDENCE' :
      m1.bar.close >= Math.min(m1.bar.ema5, m1.bar.ema9) && m1.bar.close <= Math.max(m1.bar.ema5, m1.bar.ema9)
        ? 'CLOSE_IN_EMA_ZONE' : 'CLOSE_OUTSIDE_EMA_ZONE';
    const reason = m15State === 'INVALIDATED' ? 'M15_INVALIDATED' : m5State === 'COLD' ? 'M5_COLD' : null;
    const exitKey = JSON.stringify([strategyId, revision, symbol, side, openPositionId]);
    let exitIntent = null;
    if (openPositionId && reason === 'M15_INVALIDATED' && ['B1', 'B2', 'B3'].includes(input.scenario) && !exits.has(exitKey)) {
      exits.add(exitKey);
      exitIntent = { kind: 'DEV_MARKET_EXIT_INTENT', reason, idempotencyKey: exitKey, requiresCoreRisk: true };
    }
    return { symbol, side, evaluatedAt: frame.evaluatedAt,
      evidence: Object.fromEntries(Object.entries({ m15, m5, m1 }).map(([tf, item]) =>
        [tf, item && { closeAt: item.bar.closeAt, availableAt: item.bar.availableAt,
          expiresAt: item.bar.expiresAt, current: item.current }])),
      context: m15State, temperature: m5State, recoveryCloses: track.streak,
      alert: { state: alert, authoritative: false }, reason,
      entry: { intent: null, reason: 'OBSERVATION_ONLY',
        dedupeKey: m5?.current ? JSON.stringify([strategyId, revision, symbol, 'M5', m5.bar.closeAt]) : null },
      exitIntent };
  });
  return { schemaVersion: 1, strategyId, revision, mode: 'DEV_REPLAY', execution: 'DISABLED',
    references: { stopBps, takeProfitBps, pnlBasis: 'PENDING', applied: false }, results };
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href) {
  try {
    console.log(JSON.stringify(replay(JSON.parse(readFileSync(0, 'utf8')))));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
