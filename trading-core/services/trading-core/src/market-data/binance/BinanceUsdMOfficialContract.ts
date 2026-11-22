export type BinanceUsdMPublicNetworkDisposition = 'READY' | 'BLOCKED_OFFICIAL_USDM_LIMITS_UNVERIFIED';
const networkExecutionDisposition: BinanceUsdMPublicNetworkDisposition = 'BLOCKED_OFFICIAL_USDM_LIMITS_UNVERIFIED';

export const BINANCE_USDM_PUBLIC_CONTRACT = {
  schemaVersion: '1',
  revision: '2026-11-22-dev',
  venue: 'BINANCE',
  market: 'USD_M_FUTURES',
  restBaseUrl: 'https://fapi.binance.com',
  webSocketRoutes: {
    publicMarketData: 'wss://fstream.binance.com/public',
    tradeMarketData: 'wss://fstream.binance.com/market',
  },
  admittedStreams: ['depth@100ms', 'bookTicker', 'aggTrade'],
  snapshot: { path: '/fapi/v1/depth', maximumLimit: 1000, maximumPilotRequests: 4 },
  pilotConnectionCeiling: 2,
  documentationEvidence: [
    'https://developers.binance.com/docs/derivatives/usds-margined-futures/websocket-market-streams/Connect',
    'https://developers.binance.com/docs/derivatives/usds-margined-futures/websocket-market-streams/How-to-manage-a-local-order-book-correctly',
    'https://developers.binance.com/docs/derivatives/usds-margined-futures/websocket-market-streams/Diff-Book-Depth-Streams',
    'https://developers.binance.com/docs/derivatives/usds-margined-futures/websocket-market-streams/Aggregate-Trade-Streams',
    'https://developers.binance.com/docs/derivatives/usds-margined-futures/market-data/rest-api/Order-Book',
  ],
  unresolvedOfficialLimits: [
    'connection-lifetime',
    'connection-attempt-window',
    'control-messages-per-second',
    'subscriptions-per-connection',
    'depth-1000-request-weight',
  ],
  networkExecutionDisposition,
} as const;

export function assertBinanceUsdMPublicNetworkContractReady(): void {
  const disposition: string = BINANCE_USDM_PUBLIC_CONTRACT.networkExecutionDisposition;
  if (disposition !== 'READY') {
    throw new Error(BINANCE_USDM_PUBLIC_CONTRACT.networkExecutionDisposition);
  }
}
