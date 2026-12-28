import {normalizeCompass} from './compass-adapter.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {isAbsolute} from 'node:path';
const execute = promisify(execFile);

export async function readWhiteRabbitOnce(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) fail('WHITE_RABBIT_READER_NOT_CONFIGURED');
  let stdout;
  try {
    ({stdout} = await execute(process.execPath, [path], {timeout:5000, maxBuffer:4_000_000,
      env:{PATH:process.env.PATH ?? '/usr/bin:/bin'}}));
  } catch (error) {
    if (error.code === 2 && error.stdout) fail('WHITE_RABBIT_COMPASS_UNAVAILABLE');
    fail('WHITE_RABBIT_READER_UNAVAILABLE');
  }
  try {
    const result = JSON.parse(stdout);
    if (!['AVAILABLE','NO_ELIGIBLE_PAIRS'].includes(result.upstream))
      fail('WHITE_RABBIT_COMPASS_UNAVAILABLE');
    return result;
  } catch (error) {
    if (error.message === 'WHITE_RABBIT_COMPASS_UNAVAILABLE') throw error;
    fail('WHITE_RABBIT_READER_INVALID');
  }
}

const M30 = 1800000;
const fail = code => { throw Error(code); };
function utc(s) {
  const n = Date.parse(s);
  if (!Number.isFinite(n) || new Date(n).toISOString() !== s) fail('SENTINEL_TIME_INVALID');
  return n;
}

export function qualifiedCandidates(sentinel, compass, now) {
  const s = sentinel, r = s?.lastRound, c = s?.coverage;
  if (!s || s.snapshotVersion !== 3 || s.readModelVersion !== 1 || s.profileId !== 'M30' ||
      s.mode !== 'LIVE_DEV_PUBLIC' || s.source !== 'BINANCE_USDM_PUBLIC_REST' ||
      s.health !== 'VALID_DATA' || r?.trigger !== 'SCHEDULE' || r.terminalState !== 'COMPLETED' ||
      !['SUCCESS_WITH_CANDIDATES','SUCCESS_NO_ELIGIBLE_CANDIDATES'].includes(r.status) ||
      !Number.isSafeInteger(r.universeCount) || r.universeCount <= 0 ||
      r.evaluatedCount !== r.universeCount || c?.supported !== r.universeCount ||
      c.evaluated !== r.universeCount || c.missing !== 0 || !Array.isArray(s.rows) ||
      s.rows.length !== r.universeCount) fail('SENTINEL_INCOMPLETE');
  const close = utc(r.closeAt), finished = utc(r.finishedAt), available = utc(s.availableAt),
    asOf = utc(s.asOfAt), expires = utc(s.validUntil), collected = utc(r.collectedAt);
  if (close !== Math.floor(now / M30) * M30 || close > collected || collected > finished ||
      finished > asOf || asOf > available || available > now || asOf < close ||
      expires <= now || expires > close + M30) fail('SENTINEL_STALE');
  const eligible = new Map();
  const seen = new Set();
  for (const row of s.rows) {
    if (!/^[A-Z0-9]{1,20}USDT$/.test(row?.symbol ?? '') || seen.has(row.symbol)) fail('SENTINEL_ROWS_INVALID');
    seen.add(row.symbol);
    if (row.state !== 'ELIGIBLE' || row.skipped !== false || row.admissibility != null) continue;
    if (!['LONG','SHORT'].includes(row.direction) || utc(row.lastObservedAt) !== close) fail('SENTINEL_ROW_INVALID');
    eligible.set(row.symbol, row.direction);
  }
  if (!compass) fail('WHITE_RABBIT_COMPASS_UNAVAILABLE');
  const observations = normalizeCompass(compass, now);
  const bySymbol = new Map(observations.map(row => [row.symbol, row]));
  const result = [];
  for (const [symbol, side] of eligible) {
    const row = bySymbol.get(symbol);
    if (!row) fail('WHITE_RABBIT_ROW_MISSING');
    if (row.side !== side || row.m30CloseAt !== r.closeAt) fail('WHITE_RABBIT_CONTEXT_MISMATCH');
    if (row.eligibility === 'ELIGIBLE' && row.evidenceStatus === 'CURRENT' &&
        row.directionM15 === 'VALID' && row.admission === 'ADMITTED' && row.temperatureM5 === 'HOT')
      result.push(symbol);
  }
  return result.sort();
}

// Explicit DEV opt-in only. Fixed read routes; no generic Compass fallback.
export function createQualifiedCandidateReader({enabled = false, readerPath, fetchImpl = fetch,
  readCompass = () => readWhiteRabbitOnce(readerPath), clock = Date.now} = {}) {
  let status = 'NOT_CONFIGURED';
  async function read(url) {
    const response = await fetchImpl(url, {method:'GET', redirect:'error', cache:'no-store',
      signal:AbortSignal.timeout(3000)});
    if (!response.ok) fail('QUALIFICATION_SOURCE_UNAVAILABLE');
    return response.json();
  }
  return {
    status: () => status,
    async getCandidates() {
      if (!enabled) fail('QUALIFICATION_NOT_CONFIGURED');
      try {
        const sentinel = await read('http://127.0.0.1:4177/api/state?profile=M30');
        const compass = await readCompass();
        const current = await read('http://127.0.0.1:4177/api/state?profile=M30');
        if (sentinel.snapshotId !== current.snapshotId ||
            sentinel.evidenceSha256 !== current.evidenceSha256) fail('SENTINEL_CHANGED');
        const rows = qualifiedCandidates(current, compass, clock());
        status = rows.length ? 'QUALIFIED' : 'EMPTY';
        return rows;
      } catch (error) {
        const unavailable = /UNAVAILABLE|NOT_CONFIGURED|FETCH_FAILED|SENTINEL_CHANGED/.test(error?.message ?? '') ||
          error instanceof TypeError;
        status = unavailable ? 'UNAVAILABLE' : 'INVALID';
        throw error;
      }
    }
  };
}
