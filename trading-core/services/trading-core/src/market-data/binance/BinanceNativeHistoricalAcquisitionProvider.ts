import type { HistoricalDataKind, MarketDatasetArtifactRef } from '../../../../../packages/trading-contracts/src/index.js';
import type { HistoricalAcquisitionProvider } from '../HistoricalAcquisitionCoordinator.js';
import type {
  BinanceFundingRateRecord,
  BinanceHistoricalAggTrade,
  BinanceKline,
} from './BinanceUsdMFuturesPublicClient.js';

export interface BinanceHistoricalPublicReader {
  getKlines(symbol: string, interval: string, limit: number, startTime?: number, endTime?: number): Promise<readonly BinanceKline[]>;
  getHistoricalAggTrades(symbol: string, limit: number, startTime?: number, endTime?: number, fromId?: number): Promise<readonly BinanceHistoricalAggTrade[]>;
  getFundingRateHistory(symbol: string, limit: number, startTime?: number, endTime?: number): Promise<readonly BinanceFundingRateRecord[]>;
}

export interface HistoricalArtifactSink {
  persist(input: {
    provider: 'VENUE_NATIVE' | 'CRYPTOHFTDATA';
    venue: 'BINANCE';
    market: 'USD_M_FUTURES';
    symbol: string;
    dataKind: HistoricalDataKind;
    window: { start: string; end: string };
    records: readonly unknown[];
    sourceRefs: readonly string[];
  }): Promise<MarketDatasetArtifactRef>;
}

export class BinanceNativeHistoricalAcquisitionProvider implements HistoricalAcquisitionProvider {
  readonly providerId = 'VENUE_NATIVE' as const;

  constructor(
    private readonly reader: BinanceHistoricalPublicReader,
    private readonly sink: HistoricalArtifactSink,
  ) {}

  async acquire(input: Parameters<HistoricalAcquisitionProvider['acquire']>[0]): Promise<{ artifacts: readonly MarketDatasetArtifactRef[]; requestsUsed: number; recordsWritten: number }> {
    if (input.request.venue.venue !== 'BINANCE' || input.request.venue.market !== 'USD_M_FUTURES') throw new Error('Binance native historical provider only supports Binance USD-M Futures');
    if (input.dataKinds.includes('L2_CONTINUOUS')) throw new Error('Binance native historical REST does not establish continuous L2 deltas');
    const budget = new AcquisitionBudget(input.maximumRequests, input.maximumRecords);
    const artifacts: MarketDatasetArtifactRef[] = [];
    for (const kind of input.dataKinds) {
      const records = kind === 'CANDLES' ? await this.candles(input.request.symbol, input.requestedWindow, budget)
        : kind === 'TRADES' ? await this.trades(input.request.symbol, input.requestedWindow, budget)
          : kind === 'FUNDING' ? await this.funding(input.request.symbol, input.requestedWindow, budget)
            : unsupported(kind);
      artifacts.push(await this.sink.persist({
        provider: this.providerId,
        venue: 'BINANCE',
        market: 'USD_M_FUTURES',
        symbol: input.request.symbol,
        dataKind: kind,
        window: input.requestedWindow,
        records,
        sourceRefs: [`binance-public:${kind.toLowerCase()}:${input.request.symbol}:${input.requestedWindow.start}:${input.requestedWindow.end}`],
      }));
    }
    if (artifacts.length > input.maximumArtifacts) throw new Error('Historical artifact limit exceeded');
    return { artifacts, requestsUsed: budget.requestsUsed(), recordsWritten: budget.recordsUsed() };
  }

  private async candles(symbol: string, window: { start: string; end: string }, budget: AcquisitionBudget): Promise<readonly BinanceKline[]> {
    const end = Date.parse(window.end);
    let cursor = Date.parse(window.start);
    const records: BinanceKline[] = [];
    while (cursor < end) {
      budget.request();
      const batch = await this.reader.getKlines(symbol, '1m', Math.min(1500, budget.remainingRecords()), cursor, end);
      const admitted = batch.filter((record) => record.openTime >= cursor && record.openTime < end).sort((left, right) => left.openTime - right.openTime);
      if (admitted.length === 0) throw new Error('Binance native candle coverage is incomplete');
      budget.records(admitted.length); records.push(...admitted);
      const next = Math.max(...admitted.map((record) => record.closeTime)) + 1;
      if (next <= cursor) throw new Error('Binance native candle pagination did not advance');
      cursor = next;
      if (batch.length < 1500 && cursor < end) throw new Error('Binance native candle coverage is incomplete');
    }
    return deduplicate(records, (record) => String(record.openTime));
  }

  private async trades(symbol: string, window: { start: string; end: string }, budget: AcquisitionBudget): Promise<readonly BinanceHistoricalAggTrade[]> {
    const start = Date.parse(window.start); const end = Date.parse(window.end);
    let fromId: number | undefined;
    const records: BinanceHistoricalAggTrade[] = [];
    while (true) {
      budget.request();
      const requestedLimit = Math.min(1000, budget.remainingRecords());
      const batch = await this.reader.getHistoricalAggTrades(symbol, requestedLimit, fromId === undefined ? start : undefined, fromId === undefined ? end : undefined, fromId);
      const admitted = batch.filter((record) => record.transactionTime >= start && record.transactionTime < end);
      budget.records(admitted.length); records.push(...admitted);
      if (batch.length < requestedLimit || batch.some((record) => record.transactionTime >= end)) break;
      const last = batch.at(-1);
      if (!last || fromId === last.aggregateTradeId + 1) throw new Error('Binance native trade pagination did not advance');
      fromId = last.aggregateTradeId + 1;
    }
    return deduplicate(records, (record) => String(record.aggregateTradeId));
  }

  private async funding(symbol: string, window: { start: string; end: string }, budget: AcquisitionBudget): Promise<readonly BinanceFundingRateRecord[]> {
    const end = Date.parse(window.end);
    let cursor = Date.parse(window.start);
    const records: BinanceFundingRateRecord[] = [];
    while (cursor < end) {
      budget.request();
      const requestedLimit = Math.min(1000, budget.remainingRecords());
      const batch = await this.reader.getFundingRateHistory(symbol, requestedLimit, cursor, end);
      const admitted = batch.filter((record) => record.fundingTime >= cursor && record.fundingTime < end).sort((left, right) => left.fundingTime - right.fundingTime);
      budget.records(admitted.length); records.push(...admitted);
      if (batch.length < requestedLimit) break;
      const last = batch.at(-1);
      if (!last || last.fundingTime + 1 <= cursor) throw new Error('Binance native funding pagination did not advance');
      cursor = last.fundingTime + 1;
    }
    return deduplicate(records, (record) => `${record.symbol}:${record.fundingTime}`);
  }
}

class AcquisitionBudget {
  private requestCount = 0;
  private recordCount = 0;
  constructor(private readonly maximumRequests: number, private readonly maximumRecords: number) {}
  request(): void { if (this.requestCount >= this.maximumRequests) throw new Error('Historical request limit exceeded'); this.requestCount += 1; }
  records(count: number): void { if (this.recordCount + count > this.maximumRecords) throw new Error('Historical record limit exceeded'); this.recordCount += count; }
  remainingRecords(): number { const remaining = this.maximumRecords - this.recordCount; if (remaining < 1) throw new Error('Historical record limit exhausted'); return remaining; }
  requestsUsed(): number { return this.requestCount; }
  recordsUsed(): number { return this.recordCount; }
}

function deduplicate<T>(records: readonly T[], identity: (record: T) => string): readonly T[] {
  const values = new Map<string, T>();
  for (const record of records) values.set(identity(record), record);
  return [...values.values()];
}
function unsupported(kind: HistoricalDataKind): never { throw new Error(`Unsupported Binance native historical data kind: ${kind}`); }
