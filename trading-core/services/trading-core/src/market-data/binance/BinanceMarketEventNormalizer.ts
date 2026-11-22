import { MarketObservationNormalizer } from '../../market/MarketObservationNormalizer.js';
import type { MarketObservation } from '../../../../../packages/trading-contracts/src/index.js';
import type { BinanceAggTrade, BinanceDepthUpdate } from './BinanceL2Collector.js';

export class BinanceMarketEventNormalizer {
  private readonly normalizer = new MarketObservationNormalizer();

  depth(symbol: string, update: BinanceDepthUpdate, receivedAt: string): MarketObservation {
    return this.normalizer.normalize({
      observationId: `binance-usdm:${symbol}:depth:${update.u}`,
      observationType: 'order-book', instrument: symbol, venue: 'BINANCE',
      eventTime: epoch(update.E), observedAt: receivedAt, receivedAt,
      sequence: update.u, sequenceScope: `binance-usdm:${symbol}:depth`,
      sourceRef: `binance-usdm:depth:${symbol}:${update.U}-${update.u}`,
      value: { firstUpdateId: update.U, finalUpdateId: update.u, previousFinalUpdateId: update.pu, bids: update.b, asks: update.a, ...(update.T === undefined ? {} : { transactionTime: epoch(update.T) }) },
      quality: 'valid', schemaVersion: '1',
    });
  }

  trade(symbol: string, trade: BinanceAggTrade, receivedAt: string): MarketObservation {
    const aggressorSide = trade.m ? 'SELL' : 'BUY';
    return this.normalizer.normalize({
      observationId: `binance-usdm:${symbol}:agg-trade:${trade.a}`,
      observationType: 'trade', instrument: symbol, venue: 'BINANCE',
      eventTime: epoch(trade.T), observedAt: receivedAt, receivedAt,
      sequence: trade.a, sequenceScope: `binance-usdm:${symbol}:agg-trade`,
      sourceRef: `binance-usdm:agg-trade:${symbol}:${trade.a}`,
      value: { aggregateTradeId: trade.a, price: trade.p, quantity: trade.q, buyerIsMarketMaker: trade.m, aggressorSide },
      quality: 'valid', schemaVersion: '1',
    });
  }
}

function epoch(value: number): string {
  if (!Number.isInteger(value) || value < 0) throw new Error('Binance event time must be a non-negative integer');
  return new Date(value).toISOString();
}
