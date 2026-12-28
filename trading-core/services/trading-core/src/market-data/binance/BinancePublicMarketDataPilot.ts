import type { PilotSessionReceipt } from './BinancePilotArtifactSink.js';
import { BinancePilotResourceGuard, type BinancePilotResourceLimits } from './BinancePilotResourceGuard.js';
import { BinanceL2Collector, type BinanceCollectorEvent } from './BinanceL2Collector.js';
import { BinanceMarketEventNormalizer } from './BinanceMarketEventNormalizer.js';
import { BinanceUsdMFuturesPublicClient } from './BinanceUsdMFuturesPublicClient.js';
import { BinanceUsdMFuturesPublicWebSocketTransport, type BinancePublicStreamEvent } from './BinanceUsdMFuturesPublicWebSocketTransport.js';
import { BINANCE_USDM_PUBLIC_CONTRACT } from './BinanceUsdMOfficialContract.js';

export const BINANCE_PILOT_SYMBOLS = ['BTCUSDT', 'ETHUSDT'] as const;
export const BINANCE_PILOT_LIMITS: BinancePilotResourceLimits = {
  maxDurationMs: 30 * 60 * 1000,
  maxRestSnapshots: 4,
  maxWebSocketConnections: 2,
  maxBufferedEventsPerSymbol: 2000,
  maxPendingMessages: 4000,
  maxArtifactBytes: 2 * 1024 * 1024 * 1024,
  maxRssBytes: 1024 * 1024 * 1024,
  maxNormalizedRecordsPerSecond: 10_000,
};

export interface BinancePilotClient {
  getDepthWithRaw(symbol: string, limit: number): Promise<{ snapshot: { lastUpdateId: number; bids: readonly [string, string][]; asks: readonly [string, string][]; E?: number; T?: number }; rawPayload: string; rateLimitEvidence?: { usedWeight1m?: string; retryAfter?: string; responseStatus: number } }>;
}

export interface BinancePilotTransport {
  connectStreams(symbols: readonly string[], group: 'PUBLIC' | 'MARKET', callback: (event: BinancePublicStreamEvent) => void): { url: string; close(): void };
}

export interface BinancePilotSink {
  append(kind: 'raw' | 'normalized', symbol: string, stream: string, value: unknown): Promise<void>;
  finalize(receipt: PilotSessionReceipt): Promise<{ receiptPath: string; receiptSha256: string; artifacts: readonly { relativePath: string; bytes: number; sha256: string; records: number }[] }>;
}

export interface BinancePublicMarketDataPilotOptions {
  runId: string;
  includeBookTicker?: boolean;
  sink: BinancePilotSink;
  client?: BinancePilotClient;
  transport?: BinancePilotTransport;
  now?: () => Date;
  monotonicNow?: () => number;
  rssNow?: () => number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  stopAfterMs?: number;
  limits?: BinancePilotResourceLimits;
}

export class BinancePublicMarketDataPilot {
  private readonly client: BinancePilotClient;
  private readonly transport: BinancePilotTransport;
  private readonly now: () => Date;
  private readonly monotonicNow: () => number;
  private readonly setTimer: typeof setTimeout;
  private readonly clearTimer: typeof clearTimeout;
  private readonly limits: BinancePilotResourceLimits;
  private readonly guard: BinancePilotResourceGuard;
  private readonly collectors = new Map<string, BinanceL2Collector>();
  private readonly normalizer = new BinanceMarketEventNormalizer();
  private readonly counts = new Map<string, number>();
  private readonly connections = new Map<'PUBLIC' | 'MARKET', { url: string; close(): void }>();
  private processing: Promise<void> = Promise.resolve();
  private pending = 0;
  private failed = false;
  private incomplete = false;
  private queueChangedAt = 0;
  private readonly telemetry: Record<string, number> = {
    arrivals: 0, admitted: 0, rejected: 0, processed: 0, failed: 0, discarded: 0,
    queuePeak: 0, queueEventMilliseconds: 0, queueWaitMs: 0, queueWaitMaxMs: 0,
    normalizationMs: 0, persistenceMs: 0, receiveToL2ApplyMs: 0, l2Applications: 0,
  };
  private startedAt?: Date;
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private stopPromise?: Promise<{ receiptPath: string; receiptSha256: string }>;
  private completionResolve!: (value: { receiptPath: string; receiptSha256: string }) => void;
  private completionReject!: (reason: unknown) => void;
  private readonly completion: Promise<{ receiptPath: string; receiptSha256: string }>;
  private terminationReason = 'NOT_STOPPED';
  private readonly resyncCount = new Map<string, number>();
  private readonly connectionRecoveryCount = new Map<'PUBLIC' | 'MARKET', number>();
  private readonly ignoredCloseEvents = new Map<'PUBLIC' | 'MARKET', number>();
  private readonly recoveringGroups = new Set<'PUBLIC' | 'MARKET'>();
  private readonly guardStartedAt: number;

  constructor(private readonly options: BinancePublicMarketDataPilotOptions) {
    this.client = options.client ?? new BinanceUsdMFuturesPublicClient();
    this.transport = options.transport ?? new BinanceUsdMFuturesPublicWebSocketTransport(undefined, undefined, options.includeBookTicker ?? true);
    this.now = options.now ?? (() => new Date());
    this.monotonicNow = options.monotonicNow ?? (() => performance.now());
    this.setTimer = options.setTimer ?? setTimeout;
    this.clearTimer = options.clearTimer ?? clearTimeout;
    this.limits = options.limits ?? BINANCE_PILOT_LIMITS;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(options.runId)) throw new Error('PILOT_RUN_ID_INVALID');
    this.guard = new BinancePilotResourceGuard(this.limits, this.monotonicNow, options.rssNow);
    if (this.limits.maxPendingMessages > 4000) throw new Error('PILOT_PENDING_QUEUE_MAXIMUM_4000');
    this.guardStartedAt = this.monotonicNow();
    this.queueChangedAt = this.guardStartedAt;
    this.completion = new Promise((resolve, reject) => { this.completionResolve = resolve; this.completionReject = reject; });
    for (const symbol of BINANCE_PILOT_SYMBOLS) this.collectors.set(symbol, new BinanceL2Collector(this.limits.maxBufferedEventsPerSymbol));
  }

  async start(): Promise<void> {
    if (this.startedAt) throw new Error('PILOT_ALREADY_STARTED');
    this.startedAt = this.now();
    this.guard.admitWebSocketConnections(2);
    try {
      this.connections.set('PUBLIC', this.transport.connectStreams(BINANCE_PILOT_SYMBOLS, 'PUBLIC', (event) => this.enqueue(event)));
      this.connections.set('MARKET', this.transport.connectStreams(BINANCE_PILOT_SYMBOLS, 'MARKET', (event) => this.enqueue(event)));
      for (const symbol of BINANCE_PILOT_SYMBOLS) await this.bootstrap(symbol, 'INITIAL_BOOTSTRAP');
      const duration = Math.min(this.limits.maxDurationMs, this.options.stopAfterMs ?? this.limits.maxDurationMs);
      this.timer = this.setTimer(() => { void this.stop('DURATION_LIMIT'); }, Math.max(0, duration - (this.monotonicNow() - this.guardStartedAt)));
    } catch (error) {
      await this.stop(error instanceof Error ? `START_FAILED:${error.message}` : 'START_FAILED');
      throw error;
    }
  }

  waitForStop(): Promise<{ receiptPath: string; receiptSha256: string }> { return this.completion; }

  async stop(reason = 'OPERATOR_STOP'): Promise<{ receiptPath: string; receiptSha256: string }> {
    if (this.stopPromise) return this.stopPromise;
    this.stopped = true;
    this.terminationReason = reason;
    if (this.timer) this.clearTimer(this.timer);
    for (const connection of this.connections.values()) { try { connection.close(); } catch { this.increment('close_errors'); } }
    this.connections.clear();
    this.stopPromise = (async () => {
      try {
        await this.processing;
        const symbolValidity = Object.fromEntries([...this.collectors].map(([symbol, collector]) => [symbol, collector.getState()]));
        for (const collector of this.collectors.values()) collector.close();
        const stoppedAt = this.now();
        const receipt = await this.options.sink.finalize({
          schemaVersion: '1', runId: this.options.runId,
          source: { venue: 'BINANCE', market: 'USD_M_FUTURES', environment: 'MAINNET_PUBLIC_DATA' },
          startedAt: (this.startedAt ?? stoppedAt).toISOString(), stoppedAt: stoppedAt.toISOString(),
          terminationReason: this.terminationReason,
          implementation: {
            collectorRevision: 'binance-public-pilot-v1',
            normalizationRevision: 'binance-usdm-market-observation-v1',
            endpointContractRevision: BINANCE_USDM_PUBLIC_CONTRACT.revision,
          },
          endpointConfiguration: [
            'https://fapi.binance.com/fapi/v1/depth?symbol={symbol}&limit=1000',
            `wss://fstream.binance.com/public/stream?streams={symbol}@depth@100ms${this.options.includeBookTicker === false ? '' : '/{symbol}@bookTicker'}`,
            'wss://fstream.binance.com/market/stream?streams={symbol}@aggTrade',
          ],
          symbolValidity,
          counts: Object.fromEntries([...this.counts.entries()].sort(([a], [b]) => a.localeCompare(b))),
          resourceObservations: { ...this.guard.metrics, ...this.telemetry, pendingAtStop: this.pending },
          artifacts: [], integrity: !this.incomplete && (reason === 'DURATION_LIMIT' || reason === 'OPERATOR_STOP') ? 'COMPLETE' : 'PARTIAL',
        });
        const result = { receiptPath: receipt.receiptPath, receiptSha256: receipt.receiptSha256 };
        this.completionResolve(result);
        return result;
      } catch (error) {
        this.completionReject(error);
        throw error;
      }
    })();
    return this.stopPromise;
  }

  private updateQueue(delta: number): void {
    const timestamp = this.monotonicNow();
    this.telemetry.queueEventMilliseconds += this.pending * Math.max(0, timestamp - this.queueChangedAt);
    this.queueChangedAt = timestamp;
    this.pending += delta;
    this.telemetry.queuePeak = Math.max(this.telemetry.queuePeak, this.pending);
  }

  private enqueue(event: BinancePublicStreamEvent): void {
    if (this.stopped) return;
    this.telemetry.arrivals += 1;
    try { this.guard.setPendingMessages(this.pending + 1); }
    catch (error) {
      this.telemetry.rejected += 1;
      this.incomplete = true;
      void this.stop(error instanceof Error ? error.message : 'PENDING_QUEUE_LIMIT');
      return;
    }
    this.updateQueue(1);
    this.telemetry.admitted += 1;
    const admittedAt = this.monotonicNow();
    this.processing = this.processing.then(async () => {
      this.updateQueue(-1);
      const wait = Math.max(0, this.monotonicNow() - admittedAt);
      this.telemetry.queueWaitMs += wait;
      this.telemetry.queueWaitMaxMs = Math.max(this.telemetry.queueWaitMaxMs, wait);
      if (this.failed) { this.telemetry.discarded += 1; return; }
      try {
        this.guard.setPendingMessages(this.pending);
        await this.handleEvent(event);
        this.telemetry.processed += 1;
      } catch (error) {
        this.telemetry.failed += 1;
        this.failed = true;
        this.incomplete = true;
        void this.stop(error instanceof Error ? `CAPTURE_FAILED:${error.message}` : 'CAPTURE_FAILED');
      }
    });
  }

  private async append(kind: 'raw' | 'normalized', symbol: string, stream: string, value: unknown): Promise<void> {
    const started = this.monotonicNow();
    try { await this.options.sink.append(kind, symbol, stream, value); }
    finally { this.telemetry.persistenceMs += Math.max(0, this.monotonicNow() - started); }
  }

  private async handleEvent(event: BinancePublicStreamEvent): Promise<void> {
    this.guard.check();
    if (event.type === 'OPEN') { this.increment(`connection_open:${event.group.toLowerCase()}`); return; }
    if (event.type === 'ERROR' || event.type === 'CLOSE') {
      if (event.type === 'CLOSE' && (this.ignoredCloseEvents.get(event.group) ?? 0) > 0) {
        this.ignoredCloseEvents.set(event.group, (this.ignoredCloseEvents.get(event.group) ?? 1) - 1);
        this.increment(`close_suppressed:${event.group.toLowerCase()}`);
        return;
      }
      if (this.recoveringGroups.has(event.group)) {
        this.increment(`recovery_event_suppressed:${event.group.toLowerCase()}`);
        return;
      }
      this.increment(`${event.type.toLowerCase()}:${event.group.toLowerCase()}`);
      if (event.group === 'PUBLIC') {
        for (const symbol of BINANCE_PILOT_SYMBOLS) {
          const events = this.collectors.get(symbol)?.onConnectionInterrupted(`${event.group}:${event.type}`) ?? [];
          this.recordCollectorEvents(symbol, events);
        }
      } else {
        this.incomplete = true;
        this.increment('trade_stream_availability_gap');
      }
      await this.recoverConnection(event.group, event.type === 'ERROR');
      return;
    }
    if (event.type === 'BOOK_TICKER' && this.options.includeBookTicker === false) { this.increment('excluded:bookticker'); return; }
    const symbol = event.symbol;
    if (!BINANCE_PILOT_SYMBOLS.includes(symbol as typeof BINANCE_PILOT_SYMBOLS[number])) { this.increment('unexpected_symbol'); return; }
    const stream = event.type === 'DEPTH' ? 'depth' : event.type === 'TRADE' ? 'aggtrade' : 'bookticker';
    await this.append('raw', symbol, stream, { receivedAt: event.receivedAt, payload: event.rawPayload });
    this.guard.recordArtifactBytes(Buffer.byteLength(event.rawPayload) + 1);
    this.increment(`raw:${stream}`);
    const normalizationStarted = this.monotonicNow();
    const normalized = this.normalize(event);
    this.telemetry.normalizationMs += Math.max(0, this.monotonicNow() - normalizationStarted);
    this.guard.recordNormalizedRecord();
    await this.append('normalized', symbol, stream, normalized);
    this.guard.recordArtifactBytes(Buffer.byteLength(JSON.stringify(normalized)) + 1);
    this.increment(`normalized:${stream}`);
    if (event.type === 'DEPTH') {
      const collectorEvents = this.collectors.get(symbol)!.ingestDepth(event.data);
      if (collectorEvents.some((item) => item.type === 'DEPTH_APPLIED')) {
        this.telemetry.l2Applications += 1;
        this.telemetry.receiveToL2ApplyMs += Math.max(0, this.now().getTime() - Date.parse(event.receivedAt));
      }
      this.recordCollectorEvents(symbol, collectorEvents);
      if (collectorEvents.some((item) => item.type === 'RESYNC_REQUIRED')) await this.resynchronize(symbol);
      this.guard.setBufferedEvents(Math.max(...BINANCE_PILOT_SYMBOLS.map((key) => this.collectors.get(key)!.getBufferedEventCount())));
    } else if (event.type === 'TRADE') {
      const collectorEvents = this.collectors.get(symbol)!.ingestTrade(event.data);
      this.recordCollectorEvents(symbol, collectorEvents);
    }
  }

  private async bootstrap(symbol: string, phase: 'INITIAL_BOOTSTRAP' | 'RESYNCHRONIZATION'): Promise<void> {
    this.guard.admitRestSnapshot();
    const response = await this.client.getDepthWithRaw(symbol, 1000);
    await this.append('raw', symbol, 'snapshot', { phase, receivedAt: this.now().toISOString(), payload: response.rawPayload });
    this.guard.recordArtifactBytes(Buffer.byteLength(response.rawPayload) + 1);
    this.increment(`snapshot:${phase.toLowerCase()}`);
    const events = this.collectors.get(symbol)!.bootstrap(response.snapshot);
    this.recordCollectorEvents(symbol, events);
    if (events.some((event) => event.type === 'RESYNC_REQUIRED')) throw new Error(`PILOT_SNAPSHOT_BRIDGE_FAILED:${symbol}`);
    await this.append('normalized', symbol, 'snapshot', {
      schemaVersion: '1', normalizationRevision: 'binance-usdm-snapshot-v1', symbol, phase, lastUpdateId: response.snapshot.lastUpdateId,
      eventTime: response.snapshot.E ?? null, transactionTime: response.snapshot.T ?? null,
      rateLimitEvidence: response.rateLimitEvidence ?? { responseStatus: 200, classification: 'HEADER_NOT_AVAILABLE_IN_FIXTURE' },
      bookState: this.collectors.get(symbol)!.book(), collectorState: this.collectors.get(symbol)!.getState(),
      qualified: false, classification: 'STRUCTURAL_CAPTURE_ONLY',
    });
    this.guard.recordArtifactBytes(Buffer.byteLength(JSON.stringify(this.collectors.get(symbol)!.book())) + 1);
  }

  private async resynchronize(symbol: string): Promise<void> {
    const attempts = this.resyncCount.get(symbol) ?? 0;
    if (attempts >= 1) { void this.stop(`RESYNCHRONIZATION_BUDGET_EXHAUSTED:${symbol}`); return; }
    this.resyncCount.set(symbol, attempts + 1);
    this.increment('resynchronization_attempts');
    this.collectors.get(symbol)!.prepareResynchronization();
    await this.bootstrap(symbol, 'RESYNCHRONIZATION');
  }

  private normalize(event: Exclude<BinancePublicStreamEvent, { type: 'OPEN' | 'ERROR' | 'CLOSE' }>): unknown {
    if (event.type === 'DEPTH') return { schemaVersion: '1', normalizationRevision: 'binance-usdm-market-observation-v1', source: 'BINANCE_USDM_PUBLIC', symbol: event.symbol, receivedAt: event.receivedAt, event: this.normalizer.depth(event.symbol, event.data, event.receivedAt), collectorStateBeforeApply: this.collectors.get(event.symbol)!.getState(), eligibility: 'NOT_STRATEGY_QUALIFIED' };
    if (event.type === 'TRADE') return { schemaVersion: '1', normalizationRevision: 'binance-usdm-market-observation-v1', source: 'BINANCE_USDM_MARKET', symbol: event.symbol, receivedAt: event.receivedAt, event: this.normalizer.trade(event.symbol, event.data, event.receivedAt), eligibility: 'CROSS_STREAM_CAUSALITY_UNPROVEN' };
    return { schemaVersion: '1', normalizationRevision: 'binance-usdm-book-ticker-v1', source: 'BINANCE_USDM_PUBLIC', symbol: event.symbol, receivedAt: event.receivedAt, eventTime: event.data.eventTime, transactionTime: event.data.transactionTime ?? null, bidPrice: event.data.bidPrice, bidQuantity: event.data.bidQty, askPrice: event.data.askPrice, askQuantity: event.data.askQty, eligibility: 'STRUCTURAL_OBSERVATION_ONLY' };
  }

  private recordCollectorEvents(symbol: string, events: readonly BinanceCollectorEvent[]): void {
    for (const event of events) {
      this.increment(`collector:${symbol}:${event.type.toLowerCase()}`);
      if (event.type === 'RESYNC_REQUIRED' || event.type === 'MALFORMED_EVENT') this.incomplete = true;
    }
  }

  private async recoverConnection(group: 'PUBLIC' | 'MARKET', closeExisting: boolean): Promise<void> {
    if (this.stopped) return;
    const connectionAttempts = this.connectionRecoveryCount.get(group) ?? 0;
    if (connectionAttempts >= 1) {
      void this.stop(`CONNECTION_RECOVERY_BUDGET_EXHAUSTED:${group}`);
      return;
    }
    this.connectionRecoveryCount.set(group, connectionAttempts + 1);
    this.recoveringGroups.add(group);
    try {
      const existing = this.connections.get(group);
      this.connections.delete(group);
      if (closeExisting && existing) {
        this.ignoredCloseEvents.set(group, (this.ignoredCloseEvents.get(group) ?? 0) + 1);
        existing.close();
      }
      this.connections.set(group, this.transport.connectStreams(BINANCE_PILOT_SYMBOLS, group, (event) => this.enqueue(event)));
      this.guard.admitWebSocketConnections(this.connections.size);
      this.increment(`connection_recovery:${group.toLowerCase()}`);
      if (group === 'PUBLIC') {
        for (const symbol of BINANCE_PILOT_SYMBOLS) {
          const attempts = this.resyncCount.get(symbol) ?? 0;
          if (attempts >= 1) throw new Error(`RESYNCHRONIZATION_BUDGET_EXHAUSTED:${symbol}`);
          this.resyncCount.set(symbol, attempts + 1);
          this.collectors.get(symbol)!.prepareResynchronization();
        }
        for (const symbol of BINANCE_PILOT_SYMBOLS) await this.bootstrap(symbol, 'RESYNCHRONIZATION');
      }
    } finally {
      this.recoveringGroups.delete(group);
    }
  }
  private increment(key: string): void { this.counts.set(key, (this.counts.get(key) ?? 0) + 1); }
}
