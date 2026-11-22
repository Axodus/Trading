export type BinanceCollectorState = 'IDLE' | 'BOOTSTRAPPED' | 'LIVE' | 'INVALIDATED' | 'CLOSED';

export interface BinanceL2Snapshot {
  lastUpdateId: number;
  bids: readonly [string, string][];
  asks: readonly [string, string][];
  eventTime?: number;
  transactionTime?: number;
}

export interface BinanceDepthUpdate {
  U: number;
  u: number;
  pu: number;
  b: readonly [string, string][];
  a: readonly [string, string][];
  E: number;
  T?: number;
}

export interface BinanceAggTrade {
  a: number;
  p: string;
  q: string;
  T: number;
  m: boolean;
}

export interface BinanceCollectorEvent {
  type: 'DEPTH_APPLIED' | 'DEPTH_STALE_DROPPED' | 'TRADE_ACCEPTED' | 'TRADE_DUPLICATE' | 'GAP_DETECTED' | 'RESYNC_REQUIRED' | 'BUFFER_OVERFLOW' | 'MALFORMED_EVENT';
  reason?: string;
  updateId?: number;
  tradeId?: number;
}

export class BinanceL2Collector {
  private state: BinanceCollectorState = 'IDLE';
  private lastUpdateId?: number;
  private readonly bids = new Map<string, string>();
  private readonly asks = new Map<string, string>();
  private readonly buffered: BinanceDepthUpdate[] = [];
  private readonly tradeIds = new Set<number>();

  constructor(private readonly maxBufferedEvents = 10_000) {
    if (!Number.isInteger(maxBufferedEvents) || maxBufferedEvents < 1) throw new Error('maxBufferedEvents must be a positive integer');
  }

  getState(): BinanceCollectorState { return this.state; }
  getLastUpdateId(): number | undefined { return this.lastUpdateId; }
  getBufferedEventCount(): number { return this.buffered.length; }

  prepareResynchronization(): void {
    if (this.state === 'CLOSED') throw new Error('Closed Binance collector cannot be resynchronized');
    this.state = 'IDLE';
    this.lastUpdateId = undefined;
    this.bids.clear(); this.asks.clear(); this.buffered.splice(0);
  }

  bootstrap(snapshot: BinanceL2Snapshot): readonly BinanceCollectorEvent[] {
    if (!validSnapshot(snapshot)) return this.invalidate('snapshot-malformed');
    this.bids.clear(); this.asks.clear();
    applyLevels(this.bids, snapshot.bids); applyLevels(this.asks, snapshot.asks);
    if (crossed(this.bids, this.asks)) return this.invalidate('snapshot-crossed-book');
    this.lastUpdateId = snapshot.lastUpdateId;
    this.state = 'BOOTSTRAPPED';
    const pending = this.buffered.splice(0);
    const events: BinanceCollectorEvent[] = [];
    let initialBridgeEstablished = false;
    for (const update of pending) {
      if (this.lastUpdateId === undefined) break;
      if (!initialBridgeEstablished) {
        if (update.u <= this.lastUpdateId) {
          events.push({ type: 'DEPTH_STALE_DROPPED', updateId: update.u });
          continue;
        }
        const expected = this.lastUpdateId + 1;
        if (update.U > expected || update.u < expected) {
          events.push(...this.invalidate(`initial-sequence-bridge-failed:expected=${expected}:received=${update.U}-${update.u}`, 'GAP_DETECTED'));
          break;
        }
        applyLevels(this.bids, update.b); applyLevels(this.asks, update.a);
        if (crossed(this.bids, this.asks)) {
          events.push(...this.invalidate('depth-crossed-book'));
          break;
        }
        this.lastUpdateId = update.u;
        this.state = 'LIVE';
        initialBridgeEstablished = true;
        events.push({ type: 'DEPTH_APPLIED', updateId: update.u });
        continue;
      }
      events.push(...this.ingestDepth(update));
    }
    return events;
  }

  ingestDepth(update: BinanceDepthUpdate): readonly BinanceCollectorEvent[] {
    if (!validDepth(update)) return this.invalidate('depth-malformed');
    if (this.state === 'IDLE') {
      if (this.buffered.length >= this.maxBufferedEvents) return this.invalidate('depth-buffer-overflow', 'BUFFER_OVERFLOW');
      this.buffered.push(update);
      return [];
    }
    if (this.state === 'INVALIDATED' || this.state === 'CLOSED') return [];
    if (this.lastUpdateId === undefined) return this.invalidate('missing-bootstrap');
    if (update.u <= this.lastUpdateId) return [];
    const expected = this.lastUpdateId + 1;
    if (update.U > expected || update.u < expected || update.pu !== this.lastUpdateId) return this.invalidate(`sequence-gap:expected=${expected}:received=${update.U}-${update.u}:pu=${update.pu}:previous=${this.lastUpdateId}`, 'GAP_DETECTED');
    applyLevels(this.bids, update.b); applyLevels(this.asks, update.a);
    if (crossed(this.bids, this.asks)) return this.invalidate('depth-crossed-book');
    this.lastUpdateId = update.u;
    this.state = 'LIVE';
    return [{ type: 'DEPTH_APPLIED', updateId: update.u }];
  }

  ingestTrade(trade: BinanceAggTrade): readonly BinanceCollectorEvent[] {
    if (!validTrade(trade)) return [{ type: 'MALFORMED_EVENT', reason: 'trade-malformed' }];
    if (this.tradeIds.has(trade.a)) return [{ type: 'TRADE_DUPLICATE', tradeId: trade.a }];
    this.tradeIds.add(trade.a);
    return [{ type: 'TRADE_ACCEPTED', tradeId: trade.a }];
  }

  onConnectionInterrupted(reason = 'connection-interrupted'): readonly BinanceCollectorEvent[] { return this.invalidate(reason); }
  close(): void { this.state = 'CLOSED'; this.buffered.splice(0); }

  book(): { bids: readonly [string, string][]; asks: readonly [string, string][]; lastUpdateId?: number } {
    return { bids: levels(this.bids, true), asks: levels(this.asks, false), ...(this.lastUpdateId === undefined ? {} : { lastUpdateId: this.lastUpdateId }) };
  }

  private invalidate(reason: string, first: BinanceCollectorEvent['type'] = 'GAP_DETECTED'): readonly BinanceCollectorEvent[] {
    this.state = 'INVALIDATED';
    this.lastUpdateId = undefined;
    this.bids.clear(); this.asks.clear(); this.buffered.splice(0);
    return [{ type: first, reason }, { type: 'RESYNC_REQUIRED', reason }];
  }
}

function validSnapshot(value: BinanceL2Snapshot): boolean { return Number.isInteger(value.lastUpdateId) && value.lastUpdateId >= 0 && Array.isArray(value.bids) && Array.isArray(value.asks) && validLevels(value.bids) && validLevels(value.asks); }
function validDepth(value: BinanceDepthUpdate): boolean { return Number.isInteger(value.U) && Number.isInteger(value.u) && Number.isInteger(value.pu) && value.U >= 0 && value.u >= value.U && value.pu >= 0 && Number.isInteger(value.E) && validLevels(value.b) && validLevels(value.a); }
function validTrade(value: BinanceAggTrade): boolean { return Number.isInteger(value.a) && value.a >= 0 && positive(value.p) && positive(value.q) && Number.isInteger(value.T) && typeof value.m === 'boolean'; }
function validLevels(levels: readonly [string, string][]): boolean { return levels.every(([price, quantity]) => positive(price) && nonNegative(quantity)); }
function positive(value: string): boolean { const number = Number(value); return Number.isFinite(number) && number > 0; }
function nonNegative(value: string): boolean { const number = Number(value); return Number.isFinite(number) && number >= 0; }
function applyLevels(target: Map<string, string>, updates: readonly [string, string][]): void { for (const [price, quantity] of updates) { if (Number(quantity) === 0) target.delete(price); else target.set(price, quantity); } }
function levels(source: Map<string, string>, descending: boolean): readonly [string, string][] { return [...source.entries()].sort((left, right) => descending ? Number(right[0]) - Number(left[0]) : Number(left[0]) - Number(right[0])).map(([price, quantity]) => [price, quantity]); }
function crossed(bids: Map<string, string>, asks: Map<string, string>): boolean {
  if (bids.size === 0 || asks.size === 0) return false;
  const bestBid = Math.max(...[...bids.keys()].map(Number));
  const bestAsk = Math.min(...[...asks.keys()].map(Number));
  return !Number.isFinite(bestBid) || !Number.isFinite(bestAsk) || bestBid >= bestAsk;
}
