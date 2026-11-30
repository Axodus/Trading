import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BinanceL2Collector,
  BinanceMarketEventNormalizer,
  BinanceNativeHistoricalAcquisitionProvider,
  BinancePublicCollectorSession,
  BinanceUniverseScanner,
  BinanceUsdMFuturesPublicClient,
  BinanceUsdMFuturesPublicWebSocketTransport,
  CanonicalMarketDatasetService,
  HistoricalAcquisitionCoordinator,
  HistoricalDataRequestResolver,
} from '../../../../dist-test/trading-core/services/trading-core/src/index.js';

const now = () => new Date('2026-11-22T14:00:00.000Z');

describe('Binance native market-data DEV capability', () => {
  it('uses only admitted public REST endpoints and never supplies credentials', async () => {
    const calls = [];
    const client = new BinanceUsdMFuturesPublicClient({
      transport: {
        async get(path, query, timeoutMs) {
          calls.push({ path, query, timeoutMs });
          if (path === '/fapi/v1/exchangeInfo') return response({ symbols: [symbol()] });
          if (path === '/fapi/v1/ticker/24hr') return response([ticker()]);
          if (path === '/fapi/v1/ticker/bookTicker') return response([bookTicker()]);
          if (path === '/fapi/v1/depth') return response({ lastUpdateId: 100, bids: [['100', '2']], asks: [['101', '3']] });
          if (path === '/fapi/v1/klines') return response([[1, '100', '102', '99', '101', '10', 60_000]]);
          if (path === '/fapi/v1/aggTrades') return response([{ a: 7, p: '100', q: '2', f: 8, l: 9, T: 10, m: false }]);
          if (path === '/fapi/v1/fundingRate') return response([{ symbol: 'BTCUSDT', fundingRate: '0.0001', fundingTime: 11, markPrice: '100' }]);
          if (path === '/fapi/v1/premiumIndex') return response({ symbol: 'BTCUSDT', markPrice: '100', lastFundingRate: '0.0001', nextFundingTime: 1 });
          throw new Error(`unexpected ${path}`);
        },
      },
    });
    assert.equal((await client.getExchangeInfo()).symbols[0].symbol, 'BTCUSDT');
    assert.equal((await client.getDepth('BTCUSDT', 20)).lastUpdateId, 100);
    assert.equal((await client.getFundingInfo('BTCUSDT')).lastFundingRate, '0.0001');
    assert.equal((await client.getHistoricalAggTrades('BTCUSDT', 100, 1, 2))[0].aggregateTradeId, 7);
    assert.equal((await client.getFundingRateHistory('BTCUSDT', 100, 1, 2))[0].fundingTime, 11);
    assert.deepEqual(calls.map((call) => call.path), ['/fapi/v1/exchangeInfo', '/fapi/v1/depth', '/fapi/v1/premiumIndex', '/fapi/v1/aggTrades', '/fapi/v1/fundingRate']);
    assert.equal(JSON.stringify(calls).includes('Authorization'), false);
  });

  it('discovers eligible perpetual USDT instruments dynamically and rejects unsupported contracts', async () => {
    let deepObservationCalls = 0;
    const source = {
      async getExchangeInfo() { return { symbols: [symbol(), { ...symbol(), symbol: 'ALPHAUSDT', baseAsset: 'ALPHA' }, { ...symbol(), symbol: 'BTCBUSD', quoteAsset: 'BUSD' }, { ...symbol(), symbol: 'BTCUSDT_240628', contractType: 'CURRENT_QUARTER' }] }; },
      async get24hTickers() { return [ticker(), { ...ticker(), symbol: 'ALPHAUSDT' }]; },
      async getBookTickers() { return [bookTicker(), { ...bookTicker(), symbol: 'ALPHAUSDT' }]; },
      async getKlines() { return [kline('100'), kline('101'), kline('102')]; },
      async getDepth() { deepObservationCalls += 1; return { bids: [['100', '5']], asks: [['101', '5']] }; },
      async getFundingInfo() { deepObservationCalls += 1; return { symbol: 'BTCUSDT', lastFundingRate: '0.0001' }; },
    };
    const snapshot = await new BinanceUniverseScanner(source).scan({
      configurationRevision: 'binance-universe-v1', strategyId: 'trend.microtrend.scalper@microtrend-v3', candidateSymbols: ['BTCUSDT', 'BTCBUSD'], watchlistSymbols: ['BTCUSDT_240628', 'MISSINGUSDT'], now,
    });
    assert.equal(snapshot.instruments.find((item) => item.instrument.symbol === 'BTCUSDT').eligibility, 'DATA_ELIGIBLE');
    assert.equal(snapshot.instruments.find((item) => item.instrument.symbol === 'ALPHAUSDT').eligibility, 'CANDIDATE');
    assert.deepEqual(snapshot.instruments.find((item) => item.instrument.symbol === 'ALPHAUSDT').applicableStrategies, []);
    assert.match(snapshot.instruments.find((item) => item.instrument.symbol === 'BTCBUSD').exclusionReasons.join(','), /quoteAsset:BUSD/);
    assert.match(snapshot.instruments.find((item) => item.instrument.symbol === 'BTCUSDT_240628').exclusionReasons.join(','), /contractType:CURRENT_QUARTER/);
    assert.match(snapshot.instruments.find((item) => item.instrument.symbol === 'MISSINGUSDT').exclusionReasons.join(','), /not-listed/);
    assert.equal(snapshot.instruments.some((item) => item.eligibility === 'STRATEGY_ELIGIBLE'), false);
    assert.equal(deepObservationCalls, 2);
  });

  it('enforces snapshot-to-diff continuity, bounded buffering, resynchronization and trade identity', () => {
    const collector = new BinanceL2Collector(1);
    collector.ingestDepth(depth(100, 101, 55));
    assert.equal(collector.getState(), 'IDLE');
    assert.deepEqual(collector.bootstrap({ lastUpdateId: 100, bids: [['100', '1']], asks: [['101', '1']] }).map((event) => event.type), ['DEPTH_APPLIED']);
    assert.equal(collector.getState(), 'LIVE');
    assert.equal(collector.getLastUpdateId(), 101);
    assert.equal(collector.ingestTrade({ a: 1, p: '100', q: '1', T: 1, m: false })[0].type, 'TRADE_ACCEPTED');
    assert.equal(collector.ingestTrade({ a: 1, p: '100', q: '1', T: 1, m: false })[0].type, 'TRADE_DUPLICATE');
    assert.deepEqual(collector.ingestDepth(depth(103, 103, 99)).map((event) => event.type), ['GAP_DETECTED', 'RESYNC_REQUIRED']);
    assert.equal(collector.getState(), 'INVALIDATED');
    assert.equal(collector.book().bids.length, 0);
    assert.deepEqual(collector.bootstrap({ lastUpdateId: 200, bids: [['100', '1']], asks: [['101', '1']] }), []);
    assert.equal(collector.getState(), 'BOOTSTRAPPED');
    assert.deepEqual(collector.ingestDepth({ ...depth(201, 201, 200), b: [['102', '1']] }).map((event) => event.type), ['GAP_DETECTED', 'RESYNC_REQUIRED']);
    assert.equal(collector.getState(), 'INVALIDATED');
  });

  it('normalizes Binance-native identifiers and preserves observed aggressor semantics', () => {
    const normalizer = new BinanceMarketEventNormalizer();
    const depthObservation = normalizer.depth('BTCUSDT', depth(101, 101, 100), '2026-11-22T14:00:00.200Z');
    const tradeObservation = normalizer.trade('BTCUSDT', { a: 9, p: '100', q: '1', T: 1, m: true }, '2026-11-22T14:00:00.201Z');
    assert.equal(depthObservation.sequence, 101);
    assert.equal(depthObservation.value.previousFinalUpdateId, 100);
    assert.equal(tradeObservation.value.aggressorSide, 'SELL');
    assert.equal(tradeObservation.value.buyerIsMarketMaker, true);
  });

  it('routes public websocket messages without treating stream order as execution authority', () => {
    const publicSocket = new FakeSocket();
    const marketSocket = new FakeSocket();
    const sockets = [publicSocket, marketSocket];
    const events = [];
    const transport = new BinanceUsdMFuturesPublicWebSocketTransport({ connect: () => sockets.shift() }, now);
    const publicConnection = transport.connectStreams(['BTCUSDT'], 'PUBLIC', (event) => events.push(event));
    const marketConnection = transport.connectStreams(['BTCUSDT'], 'MARKET', (event) => events.push(event));
    assert.match(publicConnection.url, /\/public\/stream\?streams=btcusdt@depth@100ms\/btcusdt@bookTicker/);
    assert.match(marketConnection.url, /\/market\/stream\?streams=btcusdt@aggTrade/);
    publicSocket.emit('open', {});
    publicSocket.emit('message', { data: JSON.stringify({ stream: 'btcusdt@depth@100ms', data: { e: 'depthUpdate', s: 'BTCUSDT', U: 101, u: 101, pu: 100, E: 1, b: [['100', '1']], a: [['101', '1']] } }) });
    marketSocket.emit('message', { data: JSON.stringify({ stream: 'btcusdt@aggTrade', data: { e: 'aggTrade', s: 'BTCUSDT', a: 1, p: '100', q: '1', T: 1, m: false } }) });
    publicSocket.emit('close', { reason: 'fixture-close' });
    assert.deepEqual(events.map((event) => event.type), ['OPEN', 'DEPTH', 'TRADE', 'CLOSE']);
    assert.equal(events[1].receivedAt, '2026-11-22T14:00:00.000Z');
    publicConnection.close(); marketConnection.close();
    assert.equal(publicSocket.closed && marketSocket.closed, true);
  });

  it('excludes bookTicker from the L2/trades public subscription when configured', () => {
    const transport = new BinanceUsdMFuturesPublicWebSocketTransport({ connect: () => new FakeSocket() }, now, false);
    const connection = transport.connectStreams(['BTCUSDT'], 'PUBLIC', () => {});
    assert.match(connection.url, /btcusdt@depth@100ms$/);
    assert.doesNotMatch(connection.url, /bookTicker/);
  });

  it('invalidates the book before an explicit public-stream reconnect and resubscription', () => {
    const socket = new FakeSocket();
    const collector = new BinanceL2Collector();
    const collectorEvents = [];
    const session = new BinancePublicCollectorSession('BTCUSDT', new BinanceUsdMFuturesPublicWebSocketTransport({ connect: () => socket }), collector, (event) => collectorEvents.push(event));
    session.start();
    session.reconnect();
    assert.equal(socket.closed, true);
    assert.equal(collector.getState(), 'INVALIDATED');
    assert.deepEqual(collectorEvents.map((event) => event.type), ['GAP_DETECTED', 'RESYNC_REQUIRED']);
    session.close();
  });

  it('plans 15/30-day refreshes with same-venue fallback only and blocks cross-venue substitution', () => {
    const resolver = new HistoricalDataRequestResolver();
    const policy = { nativeBinanceData: ['CANDLES', 'TRADES', 'FUNDING'], cryptoHftDataApproved: true, cryptoHftDataAvailable: true, cryptoHftDataVenue: 'BINANCE', cryptoHftDataMarket: 'USD_M_FUTURES', cryptoHftDataKinds: ['CANDLES', 'TRADES', 'L2_CONTINUOUS', 'FUNDING'], maximumLookbackDays: 30, maximumSymbols: 1, maximumDataKinds: 4 };
    const request = historicalRequest(30, ['CANDLES', 'TRADES', 'L2_CONTINUOUS']);
    const plan = resolver.plan(request, [], policy);
    assert.equal(plan.status, 'READY_FOR_AUTHORIZATION');
    assert.deepEqual(plan.selectedProviders, ['VENUE_NATIVE', 'CRYPTOHFTDATA']);
    assert.deepEqual(plan.providerAssignments, { CANDLES: 'VENUE_NATIVE', TRADES: 'VENUE_NATIVE', L2_CONTINUOUS: 'CRYPTOHFTDATA' });
    assert.equal(plan.fallbackEligible, true);
    const unavailableFallback = resolver.plan(request, [], { ...policy, cryptoHftDataAvailable: false });
    assert.equal(unavailableFallback.status, 'BLOCKED');
    assert.equal(unavailableFallback.fallbackEligible, false);
    const rejected = resolver.plan({ ...historicalRequest(15, ['CANDLES']), venue: { venue: 'BYBIT', market: 'LINEAR' } }, [], policy);
    assert.equal(rejected.status, 'BLOCKED');
    assert.match(rejected.blockers.join(','), /cross-venue-or-market-substitution-forbidden/);
    const partiallyCovered = resolver.plan(historicalRequest(15, ['CANDLES']), [{
      venue: { venue: 'BINANCE', market: 'USD_M_FUTURES' }, symbol: 'BTCUSDT', intervals: [{ start: '2026-11-10T14:00:00.000Z', end: '2026-11-22T14:00:00.000Z', provider: 'VENUE_NATIVE', dataKinds: ['CANDLES'], qualificationState: 'STRATEGY_INPUT_QUALIFIED', sourceRef: 'fixture:partial' }],
    }], policy);
    assert.deepEqual(partiallyCovered.missingData, ['CANDLES']);
  });

  it('requires a matching bounded authorization before historical acquisition and preserves provider identity', async () => {
    const resolver = new HistoricalDataRequestResolver();
    const request = historicalRequest(15, ['CANDLES', 'L2_CONTINUOUS']);
    const policy = { nativeBinanceData: ['CANDLES', 'TRADES', 'FUNDING'], cryptoHftDataApproved: true, cryptoHftDataAvailable: true, cryptoHftDataVenue: 'BINANCE', cryptoHftDataMarket: 'USD_M_FUTURES', cryptoHftDataKinds: ['L2_CONTINUOUS'], maximumLookbackDays: 30, maximumSymbols: 1, maximumDataKinds: 4 };
    const plan = resolver.plan(request, [], policy);
    const calls = [];
    const coordinator = new HistoricalAcquisitionCoordinator([
      fixtureAcquirer('VENUE_NATIVE', calls), fixtureAcquirer('CRYPTOHFTDATA', calls),
    ], now);
    const authorization = { schemaVersion: '1', authorizationId: 'auth-1', status: 'APPROVED', request, requestedWindow: plan.requestedWindow, approvedProviders: ['VENUE_NATIVE', 'CRYPTOHFTDATA'], approvedDataKinds: ['CANDLES', 'L2_CONTINUOUS'], maximumArtifacts: 2, maximumRequests: 100, maximumRecords: 100000, expiresAt: '2026-11-22T15:00:00.000Z' };
    const blocked = await coordinator.execute(plan, { ...authorization, approvedProviders: ['VENUE_NATIVE'] });
    assert.equal(blocked.status, 'BLOCKED');
    assert.match(blocked.blockers.join(','), /provider-not-authorized:CRYPTOHFTDATA/);
    assert.equal(calls.length, 0);
    const completed = await coordinator.execute(plan, authorization);
    assert.equal(completed.status, 'CAPTURED_AWAITING_QUALIFICATION');
    assert.deepEqual(completed.providersUsed, ['VENUE_NATIVE', 'CRYPTOHFTDATA']);
    assert.deepEqual(calls, [['VENUE_NATIVE', ['CANDLES']], ['CRYPTOHFTDATA', ['L2_CONTINUOUS']]]);
  });

  it('acquires only native historical candles, trades and funding within explicit request and record budgets', async () => {
    const calls = [];
    const reader = {
      async getKlines(symbol, interval, limit, startTime, endTime) { calls.push(['CANDLES', symbol, interval, limit]); return [{ openTime: startTime, closeTime: endTime - 1, open: '100', high: '101', low: '99', close: '100', volume: '1', closed: true }]; },
      async getHistoricalAggTrades(symbol, limit, startTime) { calls.push(['TRADES', symbol, limit]); return [{ aggregateTradeId: 1, price: '100', quantity: '1', firstTradeId: 1, lastTradeId: 1, transactionTime: startTime, buyerIsMarketMaker: false }]; },
      async getFundingRateHistory(symbol, limit, startTime) { calls.push(['FUNDING', symbol, limit]); return [{ symbol, fundingRate: '0.0001', fundingTime: startTime }]; },
    };
    const sink = { async persist(input) { return { id: `${input.provider}:${input.dataKind}`, digest: 'c'.repeat(64), dataKind: input.dataKind, provider: input.provider, sourceRef: input.sourceRefs.join(',') }; } };
    const provider = new BinanceNativeHistoricalAcquisitionProvider(reader, sink);
    const request = historicalRequest(15, ['CANDLES', 'TRADES', 'FUNDING']);
    const result = await provider.acquire({ request, requestedWindow: { start: '2026-11-22T13:59:00.000Z', end: '2026-11-22T14:00:00.000Z' }, dataKinds: ['CANDLES', 'TRADES', 'FUNDING'], maximumArtifacts: 3, maximumRequests: 10, maximumRecords: 10 });
    assert.deepEqual(result.artifacts.map((artifact) => artifact.dataKind), ['CANDLES', 'TRADES', 'FUNDING']);
    assert.equal(result.requestsUsed, 3);
    assert.equal(result.recordsWritten, 3);
    assert.deepEqual(calls.map((call) => call[0]), ['CANDLES', 'TRADES', 'FUNDING']);
    await assert.rejects(() => provider.acquire({ request, requestedWindow: { start: '2026-11-22T13:59:00.000Z', end: '2026-11-22T14:00:00.000Z' }, dataKinds: ['L2_CONTINUOUS'], maximumArtifacts: 1, maximumRequests: 1, maximumRecords: 1 }), /does not establish continuous L2/);
  });

  it('creates deterministic manifests, requires state progression and keeps real execution as a data-only handoff', async () => {
    const service = new CanonicalMarketDatasetService();
    const input = manifestInput();
    const first = await service.createManifest(input);
    const second = await service.createManifest(input);
    assert.equal(first.manifestDigest, second.manifestDigest);
    const normalized = await service.advance(first, 'NORMALIZED');
    assert.equal(normalized.acquisitionState, 'NORMALIZED');
    await assert.rejects(() => service.advance(first, 'CAUSALLY_QUALIFIED'), /advance by one step/);
    const handoff = service.deliver('DEV_REAL_EXECUTION_HANDOFF', 'trend.microtrend.scalper', 'microtrend-v3', normalized);
    assert.equal(handoff.allowed, false);
    assert.match(handoff.reason, /does-not-authorize-execution/);
    assert.equal(handoff.requiredFeatureIds.length, 9);
    assert.equal(handoff.blockedFeatureIds.length, 9);
    const structurallyValidated = await service.advance(normalized, 'STRUCTURALLY_VALIDATED');
    const causallyQualified = await service.advance(structurallyValidated, 'CAUSALLY_QUALIFIED');
    const strategyQualified = await service.advance(causallyQualified, 'STRATEGY_INPUT_QUALIFIED');
    const testnetReference = service.deliver('TESTNET', 'trend.microtrend.scalper', 'microtrend-v3', strategyQualified);
    assert.equal(testnetReference.allowed, true);
    assert.equal(testnetReference.executionRepresentation, 'TESTNET_EXECUTION_REFERENCE');
    assert.match(testnetReference.reason, /testnet-fills-remain-testnet-only/);
    const multiSource = await service.createManifest({ ...input, sourceProvider: 'MULTI_SOURCE_SAME_VENUE', sourceEnvironment: 'HISTORICAL_ARCHIVE', artifacts: [
      input.artifacts[0],
      { id: 'l2', digest: 'b'.repeat(64), dataKind: 'L2_CONTINUOUS', provider: 'CRYPTOHFTDATA', sourceRef: 'fixture:l2' },
    ] });
    assert.equal(multiSource.sourceProvider, 'MULTI_SOURCE_SAME_VENUE');
    await assert.rejects(() => service.createManifest({ ...multiSource, sourceEnvironment: 'BINANCE_TESTNET_PUBLIC' }), /cannot be represented as Binance Testnet/);
  });
});

function response(body) { return { status: 200, async json() { return body; } }; }
function symbol() { return { symbol: 'BTCUSDT', status: 'TRADING', contractType: 'PERPETUAL', quoteAsset: 'USDT', baseAsset: 'BTC', filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.1' }, { filterType: 'LOT_SIZE', minQty: '0.001', stepSize: '0.001' }, { filterType: 'MIN_NOTIONAL', minNotional: '5' }] }; }
function ticker() { return { symbol: 'BTCUSDT', quoteVolume: '1000000', count: 1000, lastPrice: '100', highPrice: '105', lowPrice: '95' }; }
function bookTicker() { return { symbol: 'BTCUSDT', bidPrice: '99.9', bidQty: '2', askPrice: '100.1', askQty: '2', time: 1 }; }
function kline(close) { return { openTime: 1, closeTime: 2, open: close, high: close, low: close, close, volume: '1', closed: true }; }
function depth(U, u, pu) { return { U, u, pu, b: [['100', '1']], a: [['101', '1']], E: 1 }; }
function historicalRequest(lookbackDays, requiredData) { return { schemaVersion: '1', venue: { venue: 'BINANCE', market: 'USD_M_FUTURES' }, symbol: 'BTCUSDT', requestedAt: '2026-11-22T14:00:00.000Z', lookbackDays, refreshMode: 'ON_DEMAND', requiredData, sourcePriority: ['VENUE_NATIVE', 'CRYPTOHFTDATA'], fallbackProvider: 'CRYPTOHFTDATA', qualificationRequired: true, strategyId: 'trend.microtrend.scalper', strategyRevision: 'microtrend-v3', historicalOosPolicy: 'PRESERVE' }; }
function manifestInput() { return { schemaVersion: '1', datasetId: 'fixture-btc', datasetRevision: '1', venue: { venue: 'BINANCE', market: 'USD_M_FUTURES' }, symbol: 'BTCUSDT', coverage: { start: '2026-11-01T00:00:00.000Z', end: '2026-11-02T00:00:00.000Z' }, sourceProvider: 'VENUE_NATIVE', sourceEnvironment: 'BINANCE_MAINNET_PUBLIC', acquisitionState: 'RAW_CAPTURED', artifacts: [{ id: 'candles', digest: 'a'.repeat(64), dataKind: 'CANDLES', provider: 'VENUE_NATIVE', sourceRef: 'fixture:candles' }], coverageIntervals: [{ start: '2026-11-01T00:00:00.000Z', end: '2026-11-02T00:00:00.000Z', provider: 'VENUE_NATIVE', dataKinds: ['CANDLES'], qualificationState: 'RAW_CAPTURED', sourceRef: 'fixture:candles' }], quarantineReasons: [], researchLineage: 'DEVELOPMENT' }; }

class FakeSocket {
  listeners = new Map();
  closed = false;
  addEventListener(type, listener) { this.listeners.set(type, listener); }
  close() { this.closed = true; }
  emit(type, event) { this.listeners.get(type)?.(event); }
}

function fixtureAcquirer(providerId, calls) {
  return { providerId, async acquire(input) { calls.push([providerId, input.dataKinds]); return { artifacts: input.dataKinds.map((dataKind) => ({ id: `${providerId}:${dataKind}`, digest: (providerId === 'VENUE_NATIVE' ? 'a' : 'b').repeat(64), dataKind, provider: providerId, sourceRef: `fixture:${providerId}:${dataKind}` })), requestsUsed: 1, recordsWritten: input.dataKinds.length }; } };
}
