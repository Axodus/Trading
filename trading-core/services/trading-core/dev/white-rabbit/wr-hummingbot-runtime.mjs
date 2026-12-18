import { createM1Reader } from './hummingbot-m1.mjs';

const origin = 'http://hummingbot-api:8000';
const unsupported = async () => { throw new Error('HUMMINGBOT_OPERATION_NOT_ADMITTED'); };

// This client can only address the internal candle route. The API must also
// enforce the transport-level shared meter before it may create a feed.
export function createCandleClient({ fetchImpl = fetch, authority,
  marketDataToken = process.env.AXODUS_FED_MARKET_DATA_TOKEN } = {}) {
  return {
    async get_candles(venue, symbol, interval, maxRecords, transportPriority) {
      if (venue !== 'binance_perpetual' || interval !== '1m' ||
          !/^[A-Z0-9]{1,20}USDT$/.test(symbol) ||
          !Number.isInteger(maxRecords) || maxRecords < 1 || maxRecords > 50 ||
          !['P0', 'P1', 'P2'].includes(transportPriority)) {
        throw new Error('HUMMINGBOT_CANDLE_SCOPE_INVALID');
      }
      const permit = authority?.authorizeFeed({symbol, priority: transportPriority});
      if (!permit) throw new Error('FED_POLICY_AUTHORITY_REQUIRED');
      if (typeof marketDataToken !== 'string' || !marketDataToken)
        throw new Error('FED_MARKET_DATA_TOKEN_REQUIRED');
      const response = await fetchImpl(origin + '/market-data/candles', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${marketDataToken}`,
          'x-axodus-fed-policy-id': permit.policyId,
          'x-axodus-fed-policy-sha256': permit.policySha256, 'x-axodus-fed-instance-id': permit.instanceId },
        body: JSON.stringify({ connector_name: venue, trading_pair: symbol.slice(0,-4) + '-USDT',
          interval, max_records: maxRecords, transport_priority: transportPriority }),
      });
      if (!response.ok) throw new Error('HUMMINGBOT_CANDLE_UNAVAILABLE');
      return response.json();
    },
    get_historical_candles: unsupported, get_prices: unsupported, get_tickers: unsupported,
    get_rates: unsupported, get_funding_info: unsupported, get_order_book: unsupported,
  };
}

export function createHummingbotM1Lifecycle({
  provider, getPositions, getCandidates, authority, onObservation = () => {}, intervalMs = 15000,
}) {
  let timer, inFlight, stopped = true;
  let state = 'STOPPED';
  const cache = new Map();
  function authorityCurrent() {
    try {
      return typeof authority?.authorizeFeed === 'function' &&
        typeof authority?.isCurrent === 'function' && authority.isCurrent() === true;
    } catch { return false; }
  }
  const reader = createM1Reader({
    id: provider.id,
    async getCandleWindow(request) {
      const close = Math.floor(Date.now() / 60000) * 60000;
      const cached = cache.get(request.instrument);
      if (cached?.close === close) return cached.observation;
      authority.authorizeFeed({symbol: request.instrument, priority: request.transportPriority});
      const observation = await provider.getCandleWindow(request);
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
      state = 'BLOCKED_FEDERATED_POLICY';
      return;
    }
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const positions = await getPositions();
        // Qualification failure must not interrupt open-position protection.
        let candidates = [], capacityBlocks = [], qualificationFailed = false;
        try {
          const plan = limitCandidateDemand(positions, await getCandidates());
          candidates = plan.selected;
          capacityBlocks = plan.blocked;
        }
        catch { qualificationFailed = true; }
        const active = new Set([...positions, ...candidates.map(item => typeof item === 'string' ? item : item.symbol)]);
        for (const symbol of cache.keys()) if (!active.has(symbol)) cache.delete(symbol);
        reader.positions(positions);
        reader.candidates(candidates);
        const rows = [...await reader.poll(), ...capacityBlocks];
        await onObservation(rows);
        state = qualificationFailed ? 'DEGRADED_QUALIFICATION' :
          positions.length > 3 ? 'DEGRADED_P0_OVER_TARGET' : capacityBlocks.length ? 'DEGRADED_CAPACITY' : !rows.length ? 'AWAITING_SYMBOLS' :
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
      state = authority ? 'STARTING' : 'BLOCKED_FEDERATED_POLICY';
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

function limitCandidateDemand(positions, candidates) {
  const valid = symbol => typeof symbol === 'string' && /^[A-Z0-9]{1,20}USDT$/.test(symbol);
  if (!Array.isArray(positions) || !positions.every(valid) || !Array.isArray(candidates))
    throw new Error('M1_DEMAND_INVALID');
  const open = new Set(positions);
  const p1 = [], p2 = [];
  for (const value of candidates) {
    const symbol = typeof value === 'string' ? value : value?.symbol;
    const priority = typeof value === 'string' ? 'P1' : value?.priority;
    if (!valid(symbol) || !['P1', 'P2'].includes(priority)) throw new Error('M1_DEMAND_INVALID');
    if (open.has(symbol)) continue;
    if (priority === 'P2' && p1.includes(symbol)) continue;
    if (priority === 'P1') p2.splice(p2.indexOf(symbol), p2.includes(symbol) ? 1 : 0);
    const target = priority === 'P1' ? p1 : p2;
    if (!target.includes(symbol)) target.push(symbol);
  }
  // Open positions always retain P0 even when the configured sizing target is exceeded.
  // Candidate admission stops above the 3-position target; API-side transport limits remain
  // the final hard cap at 10 unique feeds.
  if (open.size > 3) return {selected: [], blocked: [...p1, ...p2].map(symbol => ({symbol,
    status:'BLOCKED_P0_CAPACITY',priority:'CANDIDATE'}))};
  const p1Selected = p1.slice(0, 5).slice(0, Math.max(0, 10 - open.size));
  const remaining = Math.max(0, 10 - open.size - p1Selected.length);
  const p2Selected = p2.slice(0, 2).slice(0, remaining);
  const selected = [...p1Selected.map(symbol => ({symbol, priority: 'P1'})),
    ...p2Selected.map(symbol => ({symbol, priority: 'P2'}))];
  const blocked = [...p1.slice(p1Selected.length).map(symbol => ({symbol,status:'BLOCKED_P1_CAPACITY',priority:'CANDIDATE'})),
    ...p2.slice(p2Selected.length).map(symbol => ({symbol,status:'BLOCKED_P2_RESIDUAL_CAPACITY',priority:'CANDIDATE'}))];
  return {selected, blocked};
}
