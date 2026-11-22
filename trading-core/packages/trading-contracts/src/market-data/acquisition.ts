export type MarketDataProviderId = 'VENUE_NATIVE' | 'CRYPTOHFTDATA' | 'TENDERLY';
export type MarketDatasetSourceId = MarketDataProviderId | 'MULTI_SOURCE_SAME_VENUE';
export type MarketDataEnvironment = 'BINANCE_MAINNET_PUBLIC' | 'BINANCE_TESTNET_PUBLIC' | 'HISTORICAL_ARCHIVE';
export type MarketDataAcquisitionState =
  | 'RAW_CAPTURED'
  | 'NORMALIZED'
  | 'STRUCTURALLY_VALIDATED'
  | 'CAUSALLY_QUALIFIED'
  | 'STRATEGY_INPUT_QUALIFIED'
  | 'ECONOMICALLY_EVALUATED';
export type UniverseEligibility = 'DISCOVERED' | 'CANDIDATE' | 'DATA_ELIGIBLE' | 'STRATEGY_ELIGIBLE';
export type DatasetDeliveryTarget = 'HISTORICAL_BACKTEST' | 'PAPER' | 'TESTNET' | 'DEV_REAL_EXECUTION_HANDOFF';
export type HistoricalDataKind = 'CANDLES' | 'TRADES' | 'L2_CONTINUOUS' | 'FUNDING';

export interface MarketVenueRef {
  venue: string;
  market: string;
}

export interface MarketInstrumentConstraints {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  contractType: string;
  status: string;
  tickSize?: string;
  stepSize?: string;
  minQuantity?: string;
  minNotional?: string;
}

export interface UniverseMetricEvidence {
  value?: string;
  source: string;
  observedAt: string;
  status: 'AVAILABLE' | 'UNAVAILABLE' | 'INSUFFICIENT';
}

export interface UniverseInstrumentEvaluationV1 {
  instrument: MarketInstrumentConstraints;
  eligibility: UniverseEligibility;
  applicableStrategies: readonly string[];
  rankingScore?: string;
  rankingComponents: Readonly<Record<string, string>>;
  metrics: Readonly<Record<string, UniverseMetricEvidence>>;
  entryReasons: readonly string[];
  exclusionReasons: readonly string[];
  qualityStatus: 'VALID' | 'DEGRADED' | 'INSUFFICIENT' | 'REJECTED';
}

export interface UniverseSnapshotV1 {
  schemaVersion: '1';
  snapshotId: string;
  evaluatedAt: string;
  venue: MarketVenueRef;
  configurationRevision: string;
  provider: MarketDataProviderId;
  instruments: readonly UniverseInstrumentEvaluationV1[];
}

export interface HistoricalDataRequestV1 {
  schemaVersion: '1';
  venue: MarketVenueRef;
  symbol: string;
  requestedAt: string;
  lookbackDays: number;
  refreshMode: 'ON_DEMAND';
  requiredData: readonly HistoricalDataKind[];
  sourcePriority: readonly MarketDataProviderId[];
  fallbackProvider?: MarketDataProviderId;
  qualificationRequired: true;
  strategyId: string;
  strategyRevision: string;
  historicalOosPolicy: 'PRESERVE';
}

export interface HistoricalCoverageInterval {
  start: string;
  end: string;
  provider: MarketDataProviderId;
  dataKinds: readonly HistoricalDataKind[];
  qualificationState: MarketDataAcquisitionState;
  sourceRef: string;
}

export interface HistoricalCoverageCatalogEntry {
  venue: MarketVenueRef;
  symbol: string;
  intervals: readonly HistoricalCoverageInterval[];
}

export interface HistoricalAcquisitionPlanV1 {
  schemaVersion: '1';
  request: HistoricalDataRequestV1;
  requestedWindow: { start: string; end: string };
  status: 'READY_FOR_AUTHORIZATION' | 'BLOCKED';
  missingData: readonly HistoricalDataKind[];
  selectedProvider?: MarketDataProviderId;
  selectedProviders: readonly MarketDataProviderId[];
  providerAssignments: Readonly<Partial<Record<HistoricalDataKind, MarketDataProviderId>>>;
  fallbackEligible: boolean;
  steps: readonly string[];
  blockers: readonly string[];
  estimatedResourceLimits: {
    maxDays: number;
    maxSymbols: number;
    maxDataKinds: number;
  };
}

export interface HistoricalAcquisitionAuthorizationV1 {
  schemaVersion: '1';
  authorizationId: string;
  status: 'APPROVED';
  request: HistoricalDataRequestV1;
  requestedWindow: { start: string; end: string };
  approvedProviders: readonly MarketDataProviderId[];
  approvedDataKinds: readonly HistoricalDataKind[];
  maximumArtifacts: number;
  maximumRequests: number;
  maximumRecords: number;
  expiresAt: string;
}

export interface HistoricalAcquisitionExecutionReceiptV1 {
  schemaVersion: '1';
  authorizationId: string;
  status: 'CAPTURED_AWAITING_QUALIFICATION' | 'BLOCKED';
  request: HistoricalDataRequestV1;
  requestedWindow: { start: string; end: string };
  providersUsed: readonly MarketDataProviderId[];
  artifacts: readonly MarketDatasetArtifactRef[];
  blockers: readonly string[];
}

export interface MarketDatasetArtifactRef {
  id: string;
  digest: string;
  dataKind: HistoricalDataKind;
  provider: MarketDataProviderId;
  sourceRef: string;
}

export interface RawMarketRecordV1 {
  schemaVersion: '1';
  recordId: string;
  provider: MarketDataProviderId;
  venue: MarketVenueRef;
  symbol: string;
  dataKind: HistoricalDataKind;
  nativeEventId?: string;
  nativeSequence?: string;
  exchangeEventTime?: string;
  exchangeTransactionTime?: string;
  collectorReceivedAt: string;
  snapshotRef?: string;
  payloadDigest: string;
}

export interface NormalizedMarketRecordV1 {
  schemaVersion: '1';
  rawRecordId: string;
  normalizationRevision: string;
  venue: MarketVenueRef;
  symbol: string;
  dataKind: HistoricalDataKind;
  eventTime?: string;
  receivedAt: string;
  sourceOrder: 'SOURCE_ORDER_VALIDATED' | 'SOURCE_ORDER_AMBIGUOUS' | 'NOT_APPLICABLE';
  crossStreamOrder: 'CROSS_STREAM_ORDER_PROVEN' | 'CROSS_STREAM_ORDER_AMBIGUOUS' | 'NOT_APPLICABLE';
}

export interface CanonicalMarketDatasetManifestV1 {
  schemaVersion: '1';
  datasetId: string;
  datasetRevision: string;
  venue: MarketVenueRef;
  symbol: string;
  coverage: { start: string; end: string };
  sourceProvider: MarketDatasetSourceId;
  sourceEnvironment: MarketDataEnvironment;
  acquisitionState: MarketDataAcquisitionState;
  artifacts: readonly MarketDatasetArtifactRef[];
  coverageIntervals: readonly HistoricalCoverageInterval[];
  quarantineReasons: readonly string[];
  researchLineage: 'UNCLASSIFIED' | 'DEVELOPMENT' | 'PROTECTED_OOS' | 'CONSUMED_OOS';
  manifestDigest: string;
}

export interface StrategyDatasetDeliveryV1 {
  schemaVersion: '1';
  target: DatasetDeliveryTarget;
  strategyId: string;
  strategyRevision: string;
  dataset: CanonicalMarketDatasetManifestV1;
  marketDataEnvironment: MarketDataEnvironment;
  executionRepresentation: 'SIMULATION_ONLY' | 'PAPER_SIMULATION' | 'TESTNET_EXECUTION_REFERENCE' | 'DATA_ONLY_REAL_EXECUTION_HANDOFF';
  requiredFeatureIds: readonly string[];
  blockedFeatureIds: readonly string[];
  allowed: boolean;
  reason: string;
}
