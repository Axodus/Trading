export interface BinancePilotResourceLimits {
  maxDurationMs: number;
  maxRestSnapshots: number;
  maxWebSocketConnections: number;
  maxBufferedEventsPerSymbol: number;
  maxPendingMessages: number;
  maxArtifactBytes: number;
  maxRssBytes: number;
  maxNormalizedRecordsPerSecond: number;
}

export interface PilotRuntimeMetrics {
  restSnapshots: number;
  webSocketConnections: number;
  bufferedEvents: number;
  pendingMessages: number;
  artifactBytes: number;
  normalizedRecords: number;
  peakRssBytes: number;
}

export class BinancePilotResourceGuard {
  private readonly startedAt: number;
  private readonly normalizedAt: number[] = [];
  private readonly metricsValue: PilotRuntimeMetrics = {
    restSnapshots: 0,
    webSocketConnections: 0,
    bufferedEvents: 0,
    pendingMessages: 0,
    artifactBytes: 0,
    normalizedRecords: 0,
    peakRssBytes: 0,
  };

  constructor(
    private readonly limits: BinancePilotResourceLimits,
    private readonly monotonicNow: () => number = () => performance.now(),
    private readonly rssNow: () => number = () => process.memoryUsage().rss,
  ) {
    for (const [name, value] of Object.entries(limits)) if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`PILOT_RESOURCE_LIMIT_INVALID:${name}`);
    this.startedAt = monotonicNow();
  }

  get metrics(): PilotRuntimeMetrics { return { ...this.metricsValue }; }

  check(): void {
    if (this.monotonicNow() - this.startedAt >= this.limits.maxDurationMs) throw new Error('PILOT_HARD_DURATION_LIMIT');
    const rss = this.rssNow();
    this.metricsValue.peakRssBytes = Math.max(this.metricsValue.peakRssBytes, rss);
    if (rss > this.limits.maxRssBytes) throw new Error('PILOT_RSS_LIMIT_EXCEEDED');
  }

  admitRestSnapshot(): void {
    this.check();
    if (this.metricsValue.restSnapshots >= this.limits.maxRestSnapshots) throw new Error('PILOT_REST_SNAPSHOT_BUDGET_EXHAUSTED');
    this.metricsValue.restSnapshots += 1;
  }

  admitWebSocketConnections(requested: number): void {
    this.check();
    if (!Number.isSafeInteger(requested) || requested < 0 || requested > this.limits.maxWebSocketConnections) throw new Error('PILOT_WEBSOCKET_CONNECTION_LIMIT_EXCEEDED');
    this.metricsValue.webSocketConnections = requested;
  }

  setBufferedEvents(count: number): void {
    this.check();
    if (!Number.isSafeInteger(count) || count < 0 || count > this.limits.maxBufferedEventsPerSymbol) throw new Error('PILOT_BUFFER_LIMIT_EXCEEDED');
    this.metricsValue.bufferedEvents = count;
  }

  setPendingMessages(count: number): void {
    this.check();
    if (!Number.isSafeInteger(count) || count < 0 || count > this.limits.maxPendingMessages) throw new Error('PILOT_PENDING_QUEUE_LIMIT_EXCEEDED');
    this.metricsValue.pendingMessages = count;
  }

  recordArtifactBytes(bytes: number): void {
    this.check();
    if (!Number.isSafeInteger(bytes) || bytes < 0 || this.metricsValue.artifactBytes + bytes > this.limits.maxArtifactBytes) throw new Error('PILOT_ARTIFACT_LIMIT_EXCEEDED');
    this.metricsValue.artifactBytes += bytes;
  }

  recordNormalizedRecord(monotonicTimestamp = this.monotonicNow()): void {
    this.check();
    while (this.normalizedAt.length && this.normalizedAt[0] <= monotonicTimestamp - 1000) this.normalizedAt.shift();
    this.normalizedAt.push(monotonicTimestamp);
    if (this.normalizedAt.length > this.limits.maxNormalizedRecordsPerSecond) throw new Error('PILOT_NORMALIZATION_RATE_LIMIT_EXCEEDED');
    this.metricsValue.normalizedRecords += 1;
  }
}
