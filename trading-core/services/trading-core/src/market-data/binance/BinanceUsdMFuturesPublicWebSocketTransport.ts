import type { BinanceAggTrade, BinanceDepthUpdate } from './BinanceL2Collector.js';

export interface BinancePublicSocket {
  addEventListener(type: 'open' | 'message' | 'error' | 'close', listener: (event: { data?: unknown; reason?: string }) => void): void;
  close(): void;
}

export interface BinancePublicSocketFactory {
  connect(url: string): BinancePublicSocket;
}

export type BinancePublicStreamGroup = 'PUBLIC' | 'MARKET';

interface CapturedEvent {
  symbol: string;
  receivedAt: string;
  rawPayload: string;
}

export type BinancePublicStreamEvent =
  | { type: 'OPEN'; group: BinancePublicStreamGroup }
  | ({ type: 'DEPTH'; data: BinanceDepthUpdate } & CapturedEvent)
  | ({ type: 'TRADE'; data: BinanceAggTrade } & CapturedEvent)
  | ({ type: 'BOOK_TICKER'; data: { symbol: string; bidPrice: string; bidQty: string; askPrice: string; askQty: string; eventTime: number; transactionTime?: number } } & CapturedEvent)
  | { type: 'ERROR'; group: BinancePublicStreamGroup; reason: string }
  | { type: 'CLOSE'; group: BinancePublicStreamGroup; reason?: string };

type BinanceCapturedStreamEvent = Exclude<BinancePublicStreamEvent, { type: 'OPEN' | 'ERROR' | 'CLOSE' }>;
type BinanceParsedStreamEvent = BinanceCapturedStreamEvent extends infer Event
  ? Event extends CapturedEvent ? Omit<Event, keyof CapturedEvent> & { symbol: string } : never
  : never;

export class BinanceUsdMFuturesPublicWebSocketTransport {
  constructor(
    private readonly factory: BinancePublicSocketFactory = new NativeBinancePublicSocketFactory(),
    private readonly now: () => Date = () => new Date(),
    private readonly includeBookTicker = true,
  ) {}

  connect(symbol: string, onEvent: (event: BinancePublicStreamEvent) => void): { url: string; close(): void } {
    return this.connectStreams([symbol], 'PUBLIC', onEvent);
  }

  connectStreams(symbols: readonly string[], group: BinancePublicStreamGroup, onEvent: (event: BinancePublicStreamEvent) => void): { url: string; close(): void } {
    const normalizedSymbols = [...new Set(symbols.map((symbol) => symbol.toUpperCase()))].sort();
    if (normalizedSymbols.length === 0 || normalizedSymbols.some((symbol) => !/^[A-Z0-9]+$/.test(symbol))) {
      throw new Error('Binance public stream symbols are invalid');
    }
    const url = streamUrl(normalizedSymbols, group, this.includeBookTicker);
    const socket = this.factory.connect(url);
    socket.addEventListener('open', () => onEvent({ type: 'OPEN', group }));
    socket.addEventListener('message', (event) => {
      try {
        const rawPayload = decodePayload(event.data);
        onEvent({ ...parseMessage(rawPayload, group), receivedAt: this.now().toISOString(), rawPayload });
      } catch (error) {
        onEvent({ type: 'ERROR', group, reason: error instanceof Error ? error.message : 'binance-public-stream-message-invalid' });
      }
    });
    socket.addEventListener('error', () => onEvent({ type: 'ERROR', group, reason: 'binance-public-stream-transport-error' }));
    socket.addEventListener('close', (event) => onEvent({ type: 'CLOSE', group, ...(event.reason ? { reason: event.reason } : {}) }));
    return { url, close: () => socket.close() };
  }
}

class NativeBinancePublicSocketFactory implements BinancePublicSocketFactory {
  connect(url: string): BinancePublicSocket {
    const Constructor = (globalThis as { WebSocket?: new (url: string) => BinancePublicSocket }).WebSocket;
    if (!Constructor) throw new Error('Native WebSocket is unavailable; inject a public socket factory');
    return new Constructor(url);
  }
}

function streamUrl(symbols: readonly string[], group: BinancePublicStreamGroup, includeBookTicker: boolean): string {
  const streams = symbols.flatMap((symbol) => group === 'PUBLIC'
    ? [`${symbol.toLowerCase()}@depth@100ms`, ...(includeBookTicker ? [`${symbol.toLowerCase()}@bookTicker`] : [])]
    : [`${symbol.toLowerCase()}@aggTrade`]);
  const route = group === 'PUBLIC' ? 'public' : 'market';
  return `wss://fstream.binance.com/${route}/stream?streams=${streams.join('/')}`;
}

function decodePayload(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof ArrayBuffer) return new TextDecoder().decode(value);
  if (ArrayBuffer.isView(value)) return new TextDecoder().decode(value);
  throw new Error('Binance WebSocket payload type is unsupported');
}

function parseMessage(text: string, group: BinancePublicStreamGroup): BinanceParsedStreamEvent {
  const outer = JSON.parse(text) as { stream?: unknown; data?: unknown };
  const data = outer.data;
  if (!isRecord(data) || typeof data.e !== 'string' || typeof outer.stream !== 'string') throw new Error('Binance combined-stream payload is malformed');
  const streamSymbol = /^([a-z0-9]+)@/.exec(outer.stream)?.[1]?.toUpperCase();
  const symbol = typeof data.s === 'string' ? data.s.toUpperCase() : streamSymbol;
  if (!symbol || (streamSymbol && symbol !== streamSymbol)) throw new Error('Binance stream symbol identity is inconsistent');

  if (data.e === 'depthUpdate' && group === 'PUBLIC') {
    if (!integer(data.U) || !integer(data.u) || !integer(data.pu) || !integer(data.E) || !Array.isArray(data.b) || !Array.isArray(data.a)) throw new Error('Binance depth event is malformed');
    return { type: 'DEPTH', symbol, data: { U: data.U, u: data.u, pu: data.pu, b: levels(data.b), a: levels(data.a), E: data.E, ...(integer(data.T) ? { T: data.T } : {}) } };
  }
  if (data.e === 'aggTrade' && group === 'MARKET') {
    if (!integer(data.a) || typeof data.p !== 'string' || typeof data.q !== 'string' || !integer(data.T) || typeof data.m !== 'boolean') throw new Error('Binance aggregate trade event is malformed');
    return { type: 'TRADE', symbol, data: { a: data.a, p: data.p, q: data.q, T: data.T, m: data.m } };
  }
  if (data.e === 'bookTicker' && group === 'PUBLIC') {
    if (typeof data.b !== 'string' || typeof data.B !== 'string' || typeof data.a !== 'string' || typeof data.A !== 'string' || !integer(data.E)) throw new Error('Binance book ticker event is malformed');
    return { type: 'BOOK_TICKER', symbol, data: { symbol, bidPrice: data.b, bidQty: data.B, askPrice: data.a, askQty: data.A, eventTime: data.E, ...(integer(data.T) ? { transactionTime: data.T } : {}) } };
  }
  throw new Error(`Binance event is not admitted for ${group}: ${data.e}`);
}

function levels(value: unknown[]): readonly [string, string][] {
  return value.map((level) => {
    if (!Array.isArray(level) || typeof level[0] !== 'string' || typeof level[1] !== 'string') throw new Error('Binance depth level is malformed');
    return [level[0], level[1]] as [string, string];
  });
}
function integer(value: unknown): value is number { return typeof value === 'number' && Number.isInteger(value) && value >= 0; }
function isRecord(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
