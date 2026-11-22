import type {
  MarketInstrumentConstraints,
  UniverseInstrumentEvaluationV1,
  UniverseSnapshotV1,
} from '../../../../../packages/trading-contracts/src/index.js';
import type { BinanceBookTicker, BinanceFundingInfo, BinanceKline, BinancePublicExchangeInfoSymbol, BinanceTicker24h } from './BinanceUsdMFuturesPublicClient.js';

export interface BinanceUniverseObservationSource {
  getExchangeInfo(): Promise<{ symbols: readonly BinancePublicExchangeInfoSymbol[] }>;
  get24hTickers(): Promise<readonly BinanceTicker24h[]>;
  getBookTickers(): Promise<readonly BinanceBookTicker[]>;
  getDepth(symbol: string, limit: number): Promise<{ bids: readonly [string, string][]; asks: readonly [string, string][] }>;
  getKlines(symbol: string, interval: string, limit: number): Promise<readonly BinanceKline[]>;
  getFundingInfo(symbol: string): Promise<BinanceFundingInfo>;
}

export interface BinanceUniverseScannerConfig {
  configurationRevision: string;
  strategyId: string;
  candidateSymbols: readonly string[];
  watchlistSymbols: readonly string[];
  now: () => Date;
  candleLimit?: number;
  depthLimit?: number;
  spreadSampleCount?: number;
  spreadSampleIntervalMs?: number;
  minimumQuoteVolume?: number;
  minimumTradeCount?: number;
  indicativeNotionals?: readonly number[];
}

export class BinanceUniverseScanner {
  constructor(
    private readonly source: BinanceUniverseObservationSource,
    private readonly wait: (milliseconds: number) => Promise<void> = defaultWait,
  ) {}

  async scan(config: BinanceUniverseScannerConfig): Promise<UniverseSnapshotV1> {
    const evaluatedAt = config.now().toISOString();
    const [exchangeInfo, tickers] = await Promise.all([
      this.source.getExchangeInfo(), this.source.get24hTickers(),
    ]);
    const bookTickerSamples: Array<readonly BinanceBookTicker[]> = [];
    const spreadSampleCount = Math.max(1, config.spreadSampleCount ?? 3);
    for (let index = 0; index < spreadSampleCount; index += 1) {
      bookTickerSamples.push(await this.source.getBookTickers());
      if (index + 1 < spreadSampleCount && (config.spreadSampleIntervalMs ?? 0) > 0) {
        await this.wait(config.spreadSampleIntervalMs!);
      }
    }
    const tickerBySymbol = new Map(tickers.map((ticker) => [ticker.symbol, ticker]));
    const bookBySymbol = new Map<string, BinanceBookTicker[]>();
    for (const sample of bookTickerSamples) for (const ticker of sample) {
      const values = bookBySymbol.get(ticker.symbol) ?? [];
      values.push(ticker);
      bookBySymbol.set(ticker.symbol, values);
    }
    const requested = new Set([...config.candidateSymbols, ...config.watchlistSymbols]);
    const symbols = exchangeInfo.symbols.filter((symbol) => isDiscoverable(symbol) || requested.has(symbol.symbol));
    const instruments = await Promise.all(symbols.map((symbol) => this.evaluate(
      symbol,
      tickerBySymbol.get(symbol.symbol),
      bookBySymbol.get(symbol.symbol) ?? [],
      config,
      evaluatedAt,
      requested.has(symbol.symbol),
    )));
    const missing = [...requested].filter((symbol) => !symbols.some((item) => item.symbol === symbol)).map((symbol) => missingInstrument(symbol, config, evaluatedAt));
    return {
      schemaVersion: '1',
      snapshotId: `binance-usdm:${evaluatedAt}:${config.configurationRevision}`,
      evaluatedAt,
      venue: { venue: 'BINANCE', market: 'USD_M_FUTURES' },
      configurationRevision: config.configurationRevision,
      provider: 'VENUE_NATIVE',
      instruments: [...instruments, ...missing].sort((left, right) => left.instrument.symbol.localeCompare(right.instrument.symbol)),
    };
  }

  private async evaluate(
    symbol: BinancePublicExchangeInfoSymbol,
    ticker: BinanceTicker24h | undefined,
    bookSamples: readonly BinanceBookTicker[],
    config: BinanceUniverseScannerConfig,
    evaluatedAt: string,
    prioritized: boolean,
  ): Promise<UniverseInstrumentEvaluationV1> {
    const instrument = toConstraints(symbol);
    const reasons: string[] = [];
    const exclusions: string[] = [];
    if (symbol.status !== 'TRADING') exclusions.push(`status:${symbol.status}`);
    if (symbol.contractType !== 'PERPETUAL') exclusions.push(`contractType:${symbol.contractType}`);
    if (symbol.quoteAsset !== 'USDT') exclusions.push(`quoteAsset:${symbol.quoteAsset}`);
    if (!ticker) exclusions.push('ticker:unavailable');
    if (bookSamples.length === 0) exclusions.push('bookTicker:unavailable');
    const metrics: Record<string, { value?: string; source: string; observedAt: string; status: 'AVAILABLE' | 'UNAVAILABLE' | 'INSUFFICIENT' }> = {};
    if (ticker) {
      metrics.quoteVolume24h = available(ticker.quoteVolume, 'binance:/fapi/v1/ticker/24hr', evaluatedAt);
      metrics.tradeCount24h = available(String(ticker.count), 'binance:/fapi/v1/ticker/24hr', evaluatedAt);
      const last = asPositive(ticker.lastPrice);
      const high = asPositive(ticker.highPrice);
      const low = asPositive(ticker.lowPrice);
      metrics.range24hFraction = last && high && low ? available(String((high - low) / last), 'binance:/fapi/v1/ticker/24hr', evaluatedAt) : unavailable('binance:/fapi/v1/ticker/24hr', evaluatedAt);
      if (Number(ticker.quoteVolume) >= (config.minimumQuoteVolume ?? 1) && ticker.count >= (config.minimumTradeCount ?? 1)) reasons.push('liquidity:minimums-met');
      else exclusions.push('liquidity:below-minimum');
    } else {
      metrics.quoteVolume24h = unavailable('binance:/fapi/v1/ticker/24hr', evaluatedAt);
      metrics.tradeCount24h = unavailable('binance:/fapi/v1/ticker/24hr', evaluatedAt);
      metrics.range24hFraction = unavailable('binance:/fapi/v1/ticker/24hr', evaluatedAt);
    }
    const spreads = bookSamples.map(spreadBps).filter((value): value is number => value !== undefined).sort((left, right) => left - right);
    metrics.spreadBpsP50 = spreads.length ? available(String(percentile(spreads, 0.5)), 'binance:/fapi/v1/ticker/bookTicker', evaluatedAt) : unavailable('binance:/fapi/v1/ticker/bookTicker', evaluatedAt);
    metrics.spreadBpsP95 = spreads.length ? available(String(percentile(spreads, 0.95)), 'binance:/fapi/v1/ticker/bookTicker', evaluatedAt) : unavailable('binance:/fapi/v1/ticker/bookTicker', evaluatedAt);
    metrics.spreadSampleCount = available(String(spreads.length), 'binance:/fapi/v1/ticker/bookTicker', evaluatedAt);

    if (exclusions.length === 0 && prioritized) {
      const [candles, depth, funding] = await Promise.all([
        this.source.getKlines(symbol.symbol, '1m', config.candleLimit ?? 60),
        this.source.getDepth(symbol.symbol, config.depthLimit ?? 20),
        this.source.getFundingInfo(symbol.symbol),
      ]);
      const closedCandles = candles.filter((candle) => candle.closeTime < Date.parse(evaluatedAt));
      metrics.realizedVolatility = closedCandles.length >= 2 ? available(String(realizedVolatility(closedCandles)), 'binance:/fapi/v1/klines', evaluatedAt) : insufficient('binance:/fapi/v1/klines', evaluatedAt);
      metrics.depthNotional = available(String(depthNotional(depth, config.indicativeNotionals ?? [100, 1_000])), 'binance:/fapi/v1/depth', evaluatedAt);
      metrics.indicativeImpactBps = bookSamples.length ? available(String(indicativeImpactBps(depth, config.indicativeNotionals ?? [100, 1_000], bookSamples.at(-1)!)), 'binance:/fapi/v1/depth', evaluatedAt) : insufficient('binance:/fapi/v1/depth', evaluatedAt);
      metrics.fundingRate = funding.lastFundingRate ? available(funding.lastFundingRate, 'binance:/fapi/v1/premiumIndex', evaluatedAt) : insufficient('binance:/fapi/v1/premiumIndex', evaluatedAt);
      if (metrics.realizedVolatility.status !== 'AVAILABLE' || metrics.depthNotional.status !== 'AVAILABLE') exclusions.push('quality:insufficient-market-observation');
      else reasons.push('data:minimum-observations-met');
    } else {
      metrics.realizedVolatility = unavailable('binance:/fapi/v1/klines', evaluatedAt);
      metrics.depthNotional = unavailable('binance:/fapi/v1/depth', evaluatedAt);
      metrics.indicativeImpactBps = unavailable('binance:/fapi/v1/depth', evaluatedAt);
      metrics.fundingRate = unavailable('binance:/fapi/v1/premiumIndex', evaluatedAt);
    }

    const qualityStatus = exclusions.some((reason) => reason.startsWith('status:') || reason.startsWith('contractType:') || reason.startsWith('quoteAsset:')) ? 'REJECTED' : exclusions.length > 0 ? 'INSUFFICIENT' : 'VALID';
    if (!prioritized && qualityStatus === 'VALID') reasons.push('universe:dynamically-discovered');
    const eligibility = qualityStatus !== 'VALID' ? 'DISCOVERED' : prioritized ? 'DATA_ELIGIBLE' : 'CANDIDATE';
    const rankingComponents = ranking(metrics);
    return {
      instrument,
      eligibility,
      applicableStrategies: prioritized ? [config.strategyId] : [],
      rankingScore: qualityStatus === 'VALID' ? String(score(rankingComponents)) : undefined,
      rankingComponents,
      metrics,
      entryReasons: reasons,
      exclusionReasons: exclusions,
      qualityStatus: !prioritized && qualityStatus === 'VALID' ? 'DEGRADED' : qualityStatus,
    };
  }
}

function isDiscoverable(symbol: BinancePublicExchangeInfoSymbol): boolean {
  return symbol.status === 'TRADING' && symbol.contractType === 'PERPETUAL' && symbol.quoteAsset === 'USDT';
}

function toConstraints(symbol: BinancePublicExchangeInfoSymbol): MarketInstrumentConstraints {
  const price = symbol.filters?.find((filter) => filter.filterType === 'PRICE_FILTER');
  const lot = symbol.filters?.find((filter) => filter.filterType === 'LOT_SIZE' || filter.filterType === 'MARKET_LOT_SIZE');
  const notional = symbol.filters?.find((filter) => filter.filterType === 'MIN_NOTIONAL' || filter.filterType === 'NOTIONAL');
  return { symbol: symbol.symbol, baseAsset: symbol.baseAsset, quoteAsset: symbol.quoteAsset, contractType: symbol.contractType, status: symbol.status, ...(price?.tickSize ? { tickSize: price.tickSize } : {}), ...(lot?.stepSize ? { stepSize: lot.stepSize } : {}), ...(lot?.minQty ? { minQuantity: lot.minQty } : {}), ...(notional?.minNotional ?? notional?.notional ? { minNotional: notional?.minNotional ?? notional?.notional } : {}) };
}

function missingInstrument(symbol: string, config: BinanceUniverseScannerConfig, evaluatedAt: string): UniverseInstrumentEvaluationV1 {
  return { instrument: { symbol, baseAsset: '', quoteAsset: '', contractType: '', status: 'NOT_LISTED' }, eligibility: 'DISCOVERED', applicableStrategies: [config.strategyId], rankingComponents: {}, metrics: {}, entryReasons: [], exclusionReasons: ['exchangeInfo:not-listed'], qualityStatus: 'REJECTED' };
}

function available(value: string, source: string, observedAt: string) { return { value, source, observedAt, status: 'AVAILABLE' as const }; }
function unavailable(source: string, observedAt: string) { return { source, observedAt, status: 'UNAVAILABLE' as const }; }
function insufficient(source: string, observedAt: string) { return { source, observedAt, status: 'INSUFFICIENT' as const }; }
function asPositive(value: string): number | undefined { const parsed = Number(value); return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined; }
function realizedVolatility(candles: readonly BinanceKline[]): number { const returns = candles.slice(1).map((candle, index) => Math.log(Number(candle.close) / Number(candles[index].close))).filter(Number.isFinite); return Math.sqrt(returns.reduce((sum, value) => sum + value * value, 0) / Math.max(returns.length, 1)); }
function depthNotional(depth: { bids: readonly [string, string][]; asks: readonly [string, string][] }, notionals: readonly number[]): number { const total = [...depth.bids, ...depth.asks].reduce((sum, [price, quantity]) => sum + Number(price) * Number(quantity), 0); return Math.min(total, Math.max(...notionals)); }
function indicativeImpactBps(depth: { asks: readonly [string, string][] }, notionals: readonly number[], book: BinanceBookTicker): number {
  const mid = (Number(book.bidPrice) + Number(book.askPrice)) / 2;
  if (!Number.isFinite(mid) || mid <= 0) return Number.NaN;
  return Math.max(...notionals.map((notional) => {
    let remaining = notional;
    let quote = 0;
    let base = 0;
    for (const [priceText, quantityText] of depth.asks) {
      const price = Number(priceText); const quantity = Number(quantityText); const available = price * quantity;
      const take = Math.min(remaining, available);
      quote += take; base += take / price; remaining -= take;
      if (remaining <= 0) break;
    }
    if (remaining > 0 || base <= 0) return Number.POSITIVE_INFINITY;
    return (((quote / base) - mid) / mid) * 10_000;
  }));
}
function spreadBps(book: BinanceBookTicker): number | undefined { const bid = asPositive(book.bidPrice); const ask = asPositive(book.askPrice); return bid && ask && ask > bid ? ((ask - bid) / ((ask + bid) / 2)) * 10_000 : undefined; }
function percentile(values: readonly number[], fraction: number): number { return values[Math.min(values.length - 1, Math.max(0, Math.ceil(values.length * fraction) - 1))]!; }
function ranking(metrics: Readonly<Record<string, { value?: string }>>): Record<string, string> { return Object.fromEntries(Object.entries(metrics).filter(([, value]) => value.value !== undefined).map(([key, value]) => [key, value.value! ])); }
function score(components: Readonly<Record<string, string>>): number { return Object.values(components).reduce((sum, value) => sum + (Number.isFinite(Number(value)) ? Math.log1p(Math.abs(Number(value))) : 0), 0); }
function defaultWait(milliseconds: number): Promise<void> { return new Promise((resolve) => setTimeout(resolve, milliseconds)); }
