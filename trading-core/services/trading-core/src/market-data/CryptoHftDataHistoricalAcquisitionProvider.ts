import type { HistoricalDataKind, MarketDatasetArtifactRef } from '../../../../packages/trading-contracts/src/index.js';
import type { HistoricalAcquisitionProvider } from './HistoricalAcquisitionCoordinator.js';
import type { HistoricalArtifactSink } from './binance/BinanceNativeHistoricalAcquisitionProvider.js';

export interface ApprovedCryptoHftDataArchive {
  read(input: {
    venue: 'BINANCE';
    market: 'USD_M_FUTURES';
    symbol: string;
    dataKind: HistoricalDataKind;
    window: { start: string; end: string };
    maximumRecords: number;
  }): Promise<{ records: readonly unknown[]; sourceRefs: readonly string[] }>;
}

export class CryptoHftDataHistoricalAcquisitionProvider implements HistoricalAcquisitionProvider {
  readonly providerId = 'CRYPTOHFTDATA' as const;
  constructor(
    private readonly archive: ApprovedCryptoHftDataArchive,
    private readonly sink: HistoricalArtifactSink,
  ) {}

  async acquire(input: Parameters<HistoricalAcquisitionProvider['acquire']>[0]): Promise<{ artifacts: readonly MarketDatasetArtifactRef[]; requestsUsed: number; recordsWritten: number }> {
    if (input.request.venue.venue !== 'BINANCE' || input.request.venue.market !== 'USD_M_FUTURES') throw new Error('CryptoHFTData fallback must match Binance USD-M Futures');
    if (input.dataKinds.length > input.maximumRequests) throw new Error('Historical request limit exceeded');
    const artifacts: MarketDatasetArtifactRef[] = [];
    let remainingRecords = input.maximumRecords;
    let recordsWritten = 0;
    for (const dataKind of input.dataKinds) {
      const result = await this.archive.read({ venue: 'BINANCE', market: 'USD_M_FUTURES', symbol: input.request.symbol, dataKind, window: input.requestedWindow, maximumRecords: remainingRecords });
      if (result.records.length > remainingRecords) throw new Error('Historical record limit exceeded');
      remainingRecords -= result.records.length;
      recordsWritten += result.records.length;
      artifacts.push(await this.sink.persist({ provider: this.providerId, venue: 'BINANCE', market: 'USD_M_FUTURES', symbol: input.request.symbol, dataKind, window: input.requestedWindow, records: result.records, sourceRefs: result.sourceRefs }));
    }
    if (artifacts.length > input.maximumArtifacts) throw new Error('Historical artifact limit exceeded');
    return { artifacts, requestsUsed: input.dataKinds.length, recordsWritten };
  }
}
