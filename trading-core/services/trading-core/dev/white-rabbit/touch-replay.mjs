import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { normalizeCompass } from './compass-adapter.mjs';

const minute = 60_000;
function utc(value) {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== value) throw new Error('INVALID_UTC');
  return ms;
}

// The local recorder supplies capturedAt independently of the producer's timestamps.
export function readWindow(capture, symbol, deadline, atrArchive = false) {
  const { snapshot, capturedAt } = capture ?? {};
  const captured = utc(capturedAt);
  const close = utc(snapshot?.closeAt), published = utc(snapshot?.publishedAt);
  const expires = utc(snapshot?.validUntil);
  if ((!atrArchive && (snapshot.schemaVersion !== 1 || snapshot.source !== 'BINANCE_USDM_PUBLIC_REST' ||
      snapshot.interval !== '1m')) || close % minute || !(close <= published && published <= captured &&
        captured < expires && expires <= close + minute && captured <= deadline) ||
      !Array.isArray(snapshot.rows)) throw new Error('M1_CAPTURE_INVALID_OR_LATE');
  const rows = snapshot.rows.filter(row => row.symbol === symbol);
  if (rows.length !== 1 || rows[0].status !== 'AVAILABLE' || rows[0].bars?.length !== 50)
    throw new Error('M1_WINDOW_UNAVAILABLE');
  const bars = rows[0].bars.map((bar, index) => {
    const end = close - (49 - index) * minute;
    const received = utc(bar.receivedAt);
    if (bar.symbol !== symbol || utc(bar.openAt) !== end - minute || utc(bar.closeAt) !== end ||
        !(end <= received && received <= published)) throw new Error('M1_WINDOW_DISCONTINUOUS');
    const values = ['open', 'high', 'low', 'close'].map(field => {
      if (typeof bar[field] !== 'string' || !/^[0-9]{1,24}(\.[0-9]{1,18})?$/.test(bar[field]))
        throw new Error('M1_PRICE_INVALID');
      const value = Number(bar[field]);
      if (!Number.isFinite(value) || value <= 0) throw new Error('M1_PRICE_INVALID');
      return value;
    });
    const [open, high, low, price] = values;
    if (low > Math.min(open, price) || high < Math.max(open, price)) throw new Error('M1_PRICE_INVALID');
    return { symbol, openAt: bar.openAt, closeAt: bar.closeAt, open, high, low, close: price };
  });
  return { bars, capturedAt };
}

function ema(bars, period) {
  const seed = bars.slice(0, period).reduce((sum, bar) => sum + bar.close, 0) / period;
  return bars.slice(period).reduce((previous, bar) =>
    previous + (bar.close - previous) * (2 / (period + 1)), seed);
}

export function adaptPaperM1(pair, symbol, now) {
  const touch = readWindow(pair.touch, symbol, now);
  const last = touch.bars.at(-1);
  const history = readWindow(pair.history, symbol, utc(last.openAt));
  const touchByClose = new Map(touch.bars.map(bar => [bar.closeAt, bar]));
  for (const bar of history.bars) {
    const overlap = touchByClose.get(bar.closeAt);
    if (overlap && JSON.stringify(overlap) !== JSON.stringify(bar)) throw new Error('M1_WINDOW_CONFLICT');
  }
  return {
    candle: { ...last, closed: true, availableAt: touch.capturedAt },
    reference: { symbol, mode: 'PAPER_M1_V1_REPLAY', closeAt: history.bars.at(-1).closeAt,
      availableAt: history.capturedAt, ema5: ema(history.bars, 5), ema9: ema(history.bars, 9) },
  };
}

export function replayTouch(input) {
  if (input?.schemaVersion !== 1 || !Array.isArray(input.frames)) throw new Error('TOUCH_REPLAY_INVALID');
  const emitted = new Set();
  let previous = -Infinity;
  return input.frames.map(({ evaluatedAt, symbol, side, compass, candle, reference, paperM1 }) => {
    const now = utc(evaluatedAt);
    if (now < previous) throw new Error('REPLAY_OUT_OF_ORDER');
    previous = now;
    const result = (reason, candidateKey = null) => ({
      symbol, side, reason, candidateKey, entryAllowed: false,
    });
    if (paperM1 !== undefined) {
      if (candle !== undefined || reference !== undefined) return result('M1_MIXED_CONTRACT');
      try { ({ candle, reference } = adaptPaperM1(paperM1, symbol, now)); }
      catch (error) { return result(error.message); }
    }
    if (candle?.closed !== true) return result('M1_NOT_CLOSED');
    const openAt = utc(candle.openAt), closeAt = utc(candle.closeAt), availableAt = utc(candle.availableAt);
    if (openAt % minute || closeAt !== openAt + minute || closeAt > availableAt || availableAt > now)
      return result('M1_TIME_INVALID');
    if (now >= closeAt + minute) return result('M1_EXPIRED');
    const { open, high, low, close } = candle;
    if (candle.symbol !== symbol || ![open, high, low, close].every(x => Number.isFinite(x) && x > 0) ||
        low > Math.min(open, close) || high < Math.max(open, close)) return result('M1_OHLC_INVALID');

    // Fixture-only zone interpretation. Both levels must have been known before the touch interval.
    if (reference?.symbol !== symbol || !['PRE_INTERVAL_DEV_FIXTURE', 'PAPER_M1_V1_REPLAY'].includes(reference?.mode))
      return result('M1_CAUSAL_REFERENCE_REQUIRED');
    const referenceClose = utc(reference.closeAt), referenceAvailable = utc(reference.availableAt);
    const { ema5, ema9 } = reference;
    if (referenceClose % minute || referenceClose > openAt || openAt - referenceClose > minute || referenceAvailable < referenceClose || referenceAvailable > openAt ||
        ![ema5, ema9].every(x => Number.isFinite(x) && x > 0)) return result('M1_REFERENCE_NOT_CAUSAL');

    const observation = normalizeCompass(compass, now).find(row => row.symbol === symbol && row.side === side);
    if (observation?.eligibility !== 'ELIGIBLE' || observation?.evidenceStatus !== 'CURRENT' ||
        observation.admission !== 'ADMITTED' || observation.temperatureM5 !== 'HOT' ||
        observation.directionM15 !== 'VALID') return result('COMPASS_CONTEXT_UNAVAILABLE');
    if (ema5 === ema9 || (side === 'LONG' ? ema5 < ema9 : ema5 > ema9))
      return result('M1_ZONE_NOT_ALIGNED');
    if (!(low <= ema5 && ema5 <= high)) return result('M1_NO_TOUCH');

    const candidateKey = observation.proposedReservationKey;
    if (emitted.has(candidateKey)) return result('M5_CANDIDATE_ALREADY_RECORDED');
    emitted.add(candidateKey);
    return result('M1_EMA5_TOUCH_CONFIRMED', candidateKey);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify({ mode: 'DEV_REPLAY', execution: 'DISABLED',
      results: replayTouch(JSON.parse(readFileSync(0, 'utf8'))) }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
