import { readFile } from 'node:fs/promises';
import { normalizeCompassV3 } from './compass-v3-readonly.mjs';

const time = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value ? Date.parse(value) : NaN;

export function validateCompassM1Join(m1, compassBody, compassReceivedAt, now = Date.now()) {
  const keys = ['schemaVersion','source','interval','sentinelCloseAt','closeAt','publishedAt','validUntil','budget','rows'];
  const budgetKeys = ['used','limit','local','observed','remaining','circuitUntil'];
  const rowKeys = ['symbol','kind','status','bars'];
  const barKeys = ['symbol','openAt','closeAt','receivedAt','open','high','low','close','volume'];
  const exactKeys = (value, expected) => value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key));
  const decimal = value => typeof value === 'string' && /^[0-9]{1,24}(\.[0-9]{1,18})?$/.test(value);
  const valid = m1?.schemaVersion === 1 && m1.source === 'BINANCE_USDM_PUBLIC_REST' && m1.interval === '1m'
    && exactKeys(m1, keys) && exactKeys(m1.budget, budgetKeys)
    && Number.isInteger(m1.budget.used) && m1.budget.used >= 0 && m1.budget.used <= 10
    && m1.budget.limit === 10 && Number.isInteger(m1.budget.remaining) && m1.budget.remaining >= 0
    && Number.isInteger(m1.budget.local) && Number.isInteger(m1.budget.observed)
    && Number.isFinite(m1.budget.circuitUntil) && Array.isArray(m1.rows) && m1.rows.length <= 1010
    && m1.rows.every(row => exactKeys(row, rowKeys) && /^[A-Z0-9]{1,20}USDT$/.test(row.symbol)
      && ['CANDIDATE','CONTINUITY_ONLY'].includes(row.kind)
      && ['AVAILABLE','UNSUPPORTED_SYMBOL','CAPACITY','PENDING','BUDGET','BACKOFF','PAPER_ALREADY_RESERVED',
        'PAPER_HTTP_ERROR','M1_INVALID','PAPER_INPUT_CHANGED','SHARED_METER_BUDGET_EXHAUSTED','PAPER_UNAVAILABLE'].includes(row.status)
      && Array.isArray(row.bars) && row.bars.length <= 50
    && row.bars.every(bar => exactKeys(bar, barKeys) && bar.symbol === row.symbol
        && ['openAt','closeAt','receivedAt'].every(k => Number.isFinite(time(bar[k])))
        && ['open','high','low','close','volume'].every(k => decimal(bar[k])))
      && (row.bars.length === 0 || row.bars.every((bar, i) => {
        const close = time(bar.closeAt), open = time(bar.openAt), received = time(bar.receivedAt);
        const n = [bar.open, bar.high, bar.low, bar.close].map(Number);
        return open + 60_000 === close && close <= received && n.every(Number.isFinite)
          && n[2] > 0 && n[2] <= Math.min(n[0], n[3]) && Math.max(n[0], n[3]) <= n[1]
          && (!i || close - time(row.bars[i - 1].closeAt) === 60_000);
      }))
      && (row.status === 'AVAILABLE' ? row.bars.length === 50 : row.bars.length === 0));
  if (!valid) return { ok: false, reason: 'M1_SCHEMA_INVALID' };
  const close = time(m1.closeAt), published = time(m1.publishedAt), deadline = time(m1.validUntil);
  if (!(close === Math.floor(now / 60_000) * 60_000 && close <= published && published <= now && now < deadline && deadline <= close + 60_000))
    return { ok: false, reason: 'M1_EXPIRED_OR_FUTURE' };
  const compass = normalizeCompassV3(compassBody, compassReceivedAt, now);
  if (compass.reason !== 'READ_ONLY_CONTRACT_VALID') return { ok: false, reason: `COMPASS_${compass.reason}` };
  if (!m1.sentinelCloseAt || time(m1.sentinelCloseAt) !== time(compass.sentinelCloseAt))
    return { ok: false, reason: 'M30_SNAPSHOT_MISMATCH' };
  const rows = new Map(m1.rows.map(row => [row.symbol, row]));
  const joined = compass.rows.map(row => {
    const source = rows.get(row.symbol);
    const current = source?.kind === 'CANDIDATE' && source.status === 'AVAILABLE'
      && source.bars.length === 50 && source.bars.at(-1).closeAt === m1.closeAt;
    return { symbol: row.symbol, side: row.side, compassState: row.state,
      m1Status: source?.status ?? 'MISSING', m1Kind: source?.kind ?? null,
      m1Bars: source?.bars.length ?? 0, joined: current, entryAllowed: false };
  });
  return { ok: true, reason: 'READ_ONLY_JOIN_VALID', entryAllowed: false,
    m1: { closeAt: m1.closeAt, publishedAt: m1.publishedAt, validUntil: m1.validUntil,
      sentinelCloseAt: m1.sentinelCloseAt, budget: m1.budget },
    compass: { modelVersion: compass.modelVersion, sentinelCloseAt: compass.sentinelCloseAt,
      m5CloseAt: compass.m5CloseAt, validUntil: compass.validUntil, counts: compass.counts },
    joinedCount: joined.filter(row => row.joined).length, candidateCount: joined.length, rows: joined };
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href) {
  try {
    const m1 = JSON.parse(await readFile(process.argv[2], 'utf8'));
    const compassBody = JSON.parse(await readFile(process.argv[3], 'utf8'));
    const receivedAt = process.argv[4];
    const result = validateCompassM1Join(m1, compassBody, receivedAt, Date.now());
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 2;
  } catch (error) {
    console.error(error.code === 'ENOENT' ? 'INPUT_UNAVAILABLE' : 'INPUT_INVALID');
    process.exitCode = 2;
  }
}
