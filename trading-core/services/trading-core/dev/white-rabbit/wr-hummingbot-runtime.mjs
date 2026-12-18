import { createM1Reader } from './hummingbot-m1.mjs';

const origin = 'http://hummingbot-api:8000';
const unsupported = async () => { throw new Error('HUMMINGBOT_OPERATION_NOT_ADMITTED'); };

// This client can only address the internal candle route. The API must also
// enforce the transport-level shared meter before it may create a feed.
export function createCandleClient({ fetchImpl = fetch } = {}) {
  return {
    async get_candles(venue, symbol, interval, maxRecords) {
      if (venue !== 'binance_perpetual' || interval !== '1m' ||
          !/^[A-Z0-9]{1,20}USDT$/.test(symbol) ||
          !Number.isInteger(maxRecords) || maxRecords < 1 || maxRecords > 50) {
        throw new Error('HUMMINGBOT_CANDLE_SCOPE_INVALID');
      }
      const response = await fetchImpl(origin + '/market-data/candles', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ connector_name: venue, trading_pair: symbol.slice(0,-4) + '-USDT',
          interval, max_records: maxRecords }),
      });
      if (!response.ok) throw new Error('HUMMINGBOT_CANDLE_UNAVAILABLE');
      return response.json();
    },
    get_historical_candles: unsupported, get_prices: unsupported, get_tickers: unsupported,
    get_rates: unsupported, get_funding_info: unsupported, get_order_book: unsupported,
  };
}

// No authority is supplied by the DEV worker today. A future binding must
// cover the API's REST validation, feed startup and background WS/REST traffic
// at the shared transport meter, not merely count this HTTP call.
export function createHummingbotM1Lifecycle({
  provider, getPositions, getCandidates, authority, onObservation = () => {}, intervalMs = 15000,
}) {
  let timer, inFlight, stopped = true;
  let state = 'STOPPED';
  const cache = new Map();
  function authorityCurrent() {
    try {
      return typeof authority?.withFeedLease === 'function' &&
        typeof authority?.isCurrent === 'function' && authority.isCurrent() === true;
    } catch { return false; }
  }
  const reader = createM1Reader({
    id: provider.id,
    async getCandleWindow(request) {
      const close = Math.floor(Date.now() / 60000) * 60000;
      const cached = cache.get(request.instrument);
      if (cached?.close === close) return cached.observation;
      const observation = await authority.withFeedLease(request, () => provider.getCandleWindow(request));
      const closed = observation.candles.map(c => Date.parse(c.metadata.sourceTimestamp) + 60000)
        .filter(t => Number.isFinite(t) && t <= Date.now());
      const expected = Math.floor(Date.now() / 60000) * 60000;
      if (Math.max(...closed) !== expected) throw new Error('M1_LATEST_CLOSED_UNAVAILABLE');
      cache.set(request.instrument, { close: expected, observation });
      return observation;
    },
  }, { venue: 'binance_perpetual', positionFailureBlocksCandidates: true });
  async function tick() {
    if (stopped) return;
    if (!authorityCurrent()) {
      cache.clear();
      state = 'BLOCKED_SHARED_METER';
      return;
    }
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const positions = await getPositions();
        // Qualification failure must not interrupt open-position protection.
        let candidates = [], qualificationFailed = false;
        try { candidates = await getCandidates(); } catch { qualificationFailed = true; }
        const active = new Set([...positions, ...candidates]);
        for (const symbol of cache.keys()) if (!active.has(symbol)) cache.delete(symbol);
        reader.positions(positions);
        reader.candidates(candidates);
        const rows = await reader.poll();
        await onObservation(rows);
        state = qualificationFailed ? 'DEGRADED_QUALIFICATION' : !rows.length ? 'AWAITING_SYMBOLS' :
          rows.some(row => row.status !== 'AVAILABLE') ? 'DEGRADED' : 'READY';
      } catch { state = 'DEGRADED'; }
    })();
    try { await inFlight; } finally { inFlight = undefined; }
  }
  return {
    status: () => state,
    start() {
      if (!stopped) return;
      stopped = false;
      state = authority ? 'STARTING' : 'BLOCKED_SHARED_METER';
      timer = setInterval(() => { void tick(); }, intervalMs);
      timer.unref?.();
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      await inFlight;
      cache.clear();
      state = 'STOPPED';
    },
    tick,
  };
}
