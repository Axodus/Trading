import { BinanceL2Collector, type BinanceCollectorEvent } from './BinanceL2Collector.js';
import { BinanceUsdMFuturesPublicWebSocketTransport, type BinancePublicStreamEvent } from './BinanceUsdMFuturesPublicWebSocketTransport.js';

export class BinancePublicCollectorSession {
  private connection?: { close(): void };

  constructor(
    private readonly symbol: string,
    private readonly transport: BinanceUsdMFuturesPublicWebSocketTransport,
    private readonly collector: BinanceL2Collector,
    private readonly onCollectorEvent: (event: BinanceCollectorEvent) => void,
  ) {}

  start(): void {
    if (this.connection) throw new Error('Binance public collector session is already connected');
    this.connection = this.transport.connect(this.symbol, (event) => this.route(event));
  }

  reconnect(): void {
    this.connection?.close();
    this.connection = undefined;
    for (const event of this.collector.onConnectionInterrupted('transport-reconnect')) this.onCollectorEvent(event);
    this.start();
  }

  close(): void {
    this.connection?.close();
    this.connection = undefined;
    this.collector.close();
  }

  private route(event: BinancePublicStreamEvent): void {
    if (event.type === 'DEPTH') for (const collectorEvent of this.collector.ingestDepth(event.data)) this.onCollectorEvent(collectorEvent);
    if (event.type === 'TRADE') for (const collectorEvent of this.collector.ingestTrade(event.data)) this.onCollectorEvent(collectorEvent);
    if (event.type === 'CLOSE' || event.type === 'ERROR') for (const collectorEvent of this.collector.onConnectionInterrupted(event.reason ?? event.type.toLowerCase())) this.onCollectorEvent(collectorEvent);
  }
}
