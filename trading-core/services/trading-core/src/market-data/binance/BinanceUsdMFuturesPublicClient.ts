export interface BinancePublicHttpResponse {
  status: number;
  json(): Promise<unknown>;
  text?(): Promise<string>;
  headers?: { get(name: string): string | null };
}

export interface BinancePublicHttpTransport {
  get(path: string, query: Readonly<Record<string, string>>, timeoutMs: number): Promise<BinancePublicHttpResponse>;
}

export interface BinanceUsdMFuturesPublicClientOptions {
  transport?: BinancePublicHttpTransport;
  timeoutMs?: number;
}

export interface BinancePublicExchangeInfoSymbol {
  symbol: string;
  status: string;
  contractType: string;
  quoteAsset: string;
  baseAsset: string;
  filters?: readonly { filterType: string; tickSize?: string; stepSize?: string; minQty?: string; minNotional?: string; notional?: string }[];
}

export interface BinanceTicker24h {
  symbol: string;
  quoteVolume: string;
  count: number;
  lastPrice: string;
  highPrice: string;
  lowPrice: string;
}

export interface BinanceBookTicker {
  symbol: string;
  bidPrice: string;
  bidQty: string;
  askPrice: string;
  askQty: string;
  time?: number;
}

export interface BinanceDepthSnapshot {
  lastUpdateId: number;
  E?: number;
  T?: number;
  bids: readonly [string, string][];
  asks: readonly [string, string][];
}

export interface BinancePublicRateLimitEvidence {
  usedWeight1m?: string;
  retryAfter?: string;
  responseStatus: number;
}

export interface BinanceFundingInfo {
  symbol: string;
  markPrice?: string;
  lastFundingRate?: string;
  nextFundingTime?: number;
  time?: number;
}

export interface BinanceKline {
  openTime: number;
  closeTime: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  closed: boolean;
}

export interface BinanceHistoricalAggTrade {
  aggregateTradeId: number;
  price: string;
  quantity: string;
  firstTradeId: number;
  lastTradeId: number;
  transactionTime: number;
  buyerIsMarketMaker: boolean;
}

export interface BinanceFundingRateRecord {
  symbol: string;
  fundingRate: string;
  fundingTime: number;
  markPrice?: string;
}

export class BinancePublicMarketDataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BinancePublicMarketDataError';
  }
}

export class BinanceUsdMFuturesPublicClient {
  private readonly transport: BinancePublicHttpTransport;
  private readonly timeoutMs: number;

  constructor(options: BinanceUsdMFuturesPublicClientOptions = {}) {
    this.transport = options.transport ?? new NativeBinancePublicHttpTransport();
    this.timeoutMs = options.timeoutMs ?? 5_000;
  }

  async getExchangeInfo(): Promise<{ symbols: readonly BinancePublicExchangeInfoSymbol[] }> {
    const body = await this.get('/fapi/v1/exchangeInfo');
    if (!isRecord(body) || !Array.isArray(body.symbols)) throw new BinancePublicMarketDataError('Binance exchangeInfo response is malformed');
    return { symbols: body.symbols.map(parseExchangeInfoSymbol) };
  }

  async get24hTickers(): Promise<readonly BinanceTicker24h[]> {
    const body = await this.get('/fapi/v1/ticker/24hr');
    if (!Array.isArray(body)) throw new BinancePublicMarketDataError('Binance 24h ticker response is malformed');
    return body.map(parseTicker);
  }

  async getBookTickers(): Promise<readonly BinanceBookTicker[]> {
    const body = await this.get('/fapi/v1/ticker/bookTicker');
    if (!Array.isArray(body)) throw new BinancePublicMarketDataError('Binance book ticker response is malformed');
    return body.map(parseBookTicker);
  }

  async getDepth(symbol: string, limit: number): Promise<BinanceDepthSnapshot> {
    return (await this.getDepthWithRaw(symbol, limit)).snapshot;
  }

  async getDepthWithRaw(symbol: string, limit: number): Promise<{ snapshot: BinanceDepthSnapshot; rawPayload: string; rateLimitEvidence: BinancePublicRateLimitEvidence }> {
    if (!symbol || !Number.isInteger(limit) || limit < 1 || limit > 1000) throw new BinancePublicMarketDataError('Depth requires a symbol and limit 1..1000');
    const response = await this.transport.get('/fapi/v1/depth', { symbol, limit: String(limit) }, this.timeoutMs);
    assertSuccessfulResponse(response);
    const rawPayload = response.text ? await response.text() : JSON.stringify(await response.json());
    let body: unknown;
    try { body = JSON.parse(rawPayload); }
    catch { throw new BinancePublicMarketDataError('Binance depth response is not valid JSON'); }
    if (!isRecord(body) || !isNonNegativeInteger(body.lastUpdateId) || !Array.isArray(body.bids) || !Array.isArray(body.asks)) {
      throw new BinancePublicMarketDataError('Binance depth response is malformed');
    }
    return {
      rawPayload,
      rateLimitEvidence: rateLimitEvidence(response),
      snapshot: {
        lastUpdateId: body.lastUpdateId,
        ...(isNonNegativeInteger(body.E) ? { E: body.E } : {}),
        ...(isNonNegativeInteger(body.T) ? { T: body.T } : {}),
        bids: parseLevels(body.bids),
        asks: parseLevels(body.asks),
      },
    };
  }

  async getKlines(symbol: string, interval: string, limit: number, startTime?: number, endTime?: number): Promise<readonly BinanceKline[]> {
    if (!symbol || !interval || !Number.isInteger(limit) || limit < 1 || limit > 1500) throw new BinancePublicMarketDataError('Klines require a symbol, interval and limit 1..1500');
    validateTimeRange(startTime, endTime);
    const body = await this.get('/fapi/v1/klines', { symbol, interval, limit: String(limit), ...timeQuery(startTime, endTime) });
    if (!Array.isArray(body)) throw new BinancePublicMarketDataError('Binance klines response is malformed');
    return body.map((row) => {
      if (!Array.isArray(row) || row.length < 7 || !isNonNegativeInteger(row[0]) || !isNonNegativeInteger(row[6])) {
        throw new BinancePublicMarketDataError('Binance kline row is malformed');
      }
      return { openTime: row[0], open: decimal(row[1]), high: decimal(row[2]), low: decimal(row[3]), close: decimal(row[4]), volume: decimal(row[5]), closeTime: row[6], closed: true };
    });
  }

  async getHistoricalAggTrades(symbol: string, limit: number, startTime?: number, endTime?: number, fromId?: number): Promise<readonly BinanceHistoricalAggTrade[]> {
    if (!symbol || !Number.isInteger(limit) || limit < 1 || limit > 1000) throw new BinancePublicMarketDataError('Aggregate trades require a symbol and limit 1..1000');
    validateTimeRange(startTime, endTime);
    if (fromId !== undefined && !isNonNegativeInteger(fromId)) throw new BinancePublicMarketDataError('fromId must be a non-negative integer');
    const body = await this.get('/fapi/v1/aggTrades', { symbol, limit: String(limit), ...timeQuery(startTime, endTime), ...(fromId === undefined ? {} : { fromId: String(fromId) }) });
    if (!Array.isArray(body)) throw new BinancePublicMarketDataError('Binance aggregate trade response is malformed');
    return body.map((value) => {
      if (!isRecord(value) || !isNonNegativeInteger(value.a) || typeof value.p !== 'string' || typeof value.q !== 'string' || !isNonNegativeInteger(value.f) || !isNonNegativeInteger(value.l) || !isNonNegativeInteger(value.T) || typeof value.m !== 'boolean') {
        throw new BinancePublicMarketDataError('Binance aggregate trade row is malformed');
      }
      return { aggregateTradeId: value.a, price: decimal(value.p), quantity: decimal(value.q), firstTradeId: value.f, lastTradeId: value.l, transactionTime: value.T, buyerIsMarketMaker: value.m };
    });
  }

  async getFundingRateHistory(symbol: string, limit: number, startTime?: number, endTime?: number): Promise<readonly BinanceFundingRateRecord[]> {
    if (!symbol || !Number.isInteger(limit) || limit < 1 || limit > 1000) throw new BinancePublicMarketDataError('Funding history requires a symbol and limit 1..1000');
    validateTimeRange(startTime, endTime);
    const body = await this.get('/fapi/v1/fundingRate', { symbol, limit: String(limit), ...timeQuery(startTime, endTime) });
    if (!Array.isArray(body)) throw new BinancePublicMarketDataError('Binance funding history response is malformed');
    return body.map((value) => {
      if (!isRecord(value) || typeof value.symbol !== 'string' || typeof value.fundingRate !== 'string' || !isNonNegativeInteger(value.fundingTime)) {
        throw new BinancePublicMarketDataError('Binance funding history row is malformed');
      }
      return { symbol: value.symbol, fundingRate: decimal(value.fundingRate), fundingTime: value.fundingTime, ...(typeof value.markPrice === 'string' ? { markPrice: decimal(value.markPrice) } : {}) };
    });
  }

  async getFundingInfo(symbol: string): Promise<BinanceFundingInfo> {
    if (!symbol) throw new BinancePublicMarketDataError('Funding information requires a symbol');
    const body = await this.get('/fapi/v1/premiumIndex', { symbol });
    if (!isRecord(body) || typeof body.symbol !== 'string') throw new BinancePublicMarketDataError('Binance premium index response is malformed');
    return {
      symbol: body.symbol,
      ...(typeof body.markPrice === 'string' ? { markPrice: body.markPrice } : {}),
      ...(typeof body.lastFundingRate === 'string' ? { lastFundingRate: body.lastFundingRate } : {}),
      ...(isNonNegativeInteger(body.nextFundingTime) ? { nextFundingTime: body.nextFundingTime } : {}),
      ...(isNonNegativeInteger(body.time) ? { time: body.time } : {}),
    };
  }

  private async get(path: string, query: Readonly<Record<string, string>> = {}): Promise<unknown> {
    if (!PUBLIC_ENDPOINTS.has(path)) throw new BinancePublicMarketDataError(`Binance public endpoint is not admitted: ${path}`);
    const response = await this.transport.get(path, query, this.timeoutMs);
    assertSuccessfulResponse(response);
    return response.json();
  }
}

const PUBLIC_ENDPOINTS = new Set(['/fapi/v1/exchangeInfo', '/fapi/v1/ticker/24hr', '/fapi/v1/ticker/bookTicker', '/fapi/v1/depth', '/fapi/v1/klines', '/fapi/v1/aggTrades', '/fapi/v1/fundingRate', '/fapi/v1/premiumIndex']);

class NativeBinancePublicHttpTransport implements BinancePublicHttpTransport {
  async get(path: string, query: Readonly<Record<string, string>>, timeoutMs: number): Promise<BinancePublicHttpResponse> {
    const url = new URL(path, 'https://fapi.binance.com');
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { method: 'GET', signal: controller.signal, redirect: 'error' });
      return { status: response.status, headers: response.headers, json: () => response.json(), text: () => response.text() };
    } finally {
      clearTimeout(timeout);
    }
  }
}

function assertSuccessfulResponse(response: BinancePublicHttpResponse): void {
  if (response.status >= 200 && response.status < 300) return;
  const retryAfter = response.headers?.get('retry-after');
  if (response.status === 418 || response.status === 429) {
    throw new BinancePublicMarketDataError(`Binance public market-data rate limited with HTTP ${response.status}${retryAfter ? ` retry-after=${retryAfter}` : ''}`);
  }
  throw new BinancePublicMarketDataError(`Binance public market-data request failed with HTTP ${response.status}`);
}

function rateLimitEvidence(response: BinancePublicHttpResponse): BinancePublicRateLimitEvidence {
  const usedWeight1m = response.headers?.get('x-mbx-used-weight-1m') ?? undefined;
  const retryAfter = response.headers?.get('retry-after') ?? undefined;
  return { responseStatus: response.status, ...(usedWeight1m ? { usedWeight1m } : {}), ...(retryAfter ? { retryAfter } : {}) };
}

function parseExchangeInfoSymbol(value: unknown): BinancePublicExchangeInfoSymbol {
  if (!isRecord(value) || typeof value.symbol !== 'string' || typeof value.status !== 'string' || typeof value.contractType !== 'string' || typeof value.quoteAsset !== 'string' || typeof value.baseAsset !== 'string') {
    throw new BinancePublicMarketDataError('Binance exchangeInfo symbol is malformed');
  }
  return { symbol: value.symbol, status: value.status, contractType: value.contractType, quoteAsset: value.quoteAsset, baseAsset: value.baseAsset, filters: Array.isArray(value.filters) ? value.filters.filter(isRecord).map((filter) => ({ filterType: typeof filter.filterType === 'string' ? filter.filterType : '', ...(typeof filter.tickSize === 'string' ? { tickSize: filter.tickSize } : {}), ...(typeof filter.stepSize === 'string' ? { stepSize: filter.stepSize } : {}), ...(typeof filter.minQty === 'string' ? { minQty: filter.minQty } : {}), ...(typeof filter.minNotional === 'string' ? { minNotional: filter.minNotional } : {}), ...(typeof filter.notional === 'string' ? { notional: filter.notional } : {}) })) : undefined };
}

function parseTicker(value: unknown): BinanceTicker24h {
  if (!isRecord(value) || typeof value.symbol !== 'string' || typeof value.quoteVolume !== 'string' || !isNonNegativeInteger(value.count) || typeof value.lastPrice !== 'string' || typeof value.highPrice !== 'string' || typeof value.lowPrice !== 'string') throw new BinancePublicMarketDataError('Binance ticker is malformed');
  return { symbol: value.symbol, quoteVolume: decimal(value.quoteVolume), count: value.count, lastPrice: decimal(value.lastPrice), highPrice: decimal(value.highPrice), lowPrice: decimal(value.lowPrice) };
}

function parseBookTicker(value: unknown): BinanceBookTicker {
  if (!isRecord(value) || typeof value.symbol !== 'string' || typeof value.bidPrice !== 'string' || typeof value.bidQty !== 'string' || typeof value.askPrice !== 'string' || typeof value.askQty !== 'string') throw new BinancePublicMarketDataError('Binance book ticker is malformed');
  return { symbol: value.symbol, bidPrice: decimal(value.bidPrice), bidQty: decimal(value.bidQty), askPrice: decimal(value.askPrice), askQty: decimal(value.askQty), ...(isNonNegativeInteger(value.time) ? { time: value.time } : {}) };
}

function parseLevels(value: unknown[]): readonly [string, string][] {
  return value.map((level) => {
    if (!Array.isArray(level) || level.length < 2) throw new BinancePublicMarketDataError('Binance depth level is malformed');
    return [decimal(level[0]), decimal(level[1])] as [string, string];
  });
}

function decimal(value: unknown): string {
  const text = typeof value === 'number' ? String(value) : value;
  if (typeof text !== 'string' || !/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(text)) throw new BinancePublicMarketDataError('Binance decimal is malformed');
  return text;
}

function isRecord(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function isNonNegativeInteger(value: unknown): value is number { return typeof value === 'number' && Number.isInteger(value) && value >= 0; }
function validateTimeRange(startTime?: number, endTime?: number): void {
  if (startTime !== undefined && !isNonNegativeInteger(startTime)) throw new BinancePublicMarketDataError('startTime must be a non-negative integer');
  if (endTime !== undefined && !isNonNegativeInteger(endTime)) throw new BinancePublicMarketDataError('endTime must be a non-negative integer');
  if (startTime !== undefined && endTime !== undefined && startTime >= endTime) throw new BinancePublicMarketDataError('Historical time range must satisfy startTime < endTime');
}
function timeQuery(startTime?: number, endTime?: number): Readonly<Record<string, string>> {
  return { ...(startTime === undefined ? {} : { startTime: String(startTime) }), ...(endTime === undefined ? {} : { endTime: String(endTime) }) };
}
