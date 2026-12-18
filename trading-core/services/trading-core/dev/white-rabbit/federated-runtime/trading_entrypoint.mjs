import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createCandleClient, createHummingbotM1Lifecycle } from '../wr-hummingbot-runtime.mjs';
import { createFederatedMarketDataAuthority } from '../federated-market-data-authority.mjs';
import { HummingbotHttpMarketDataProvider } from '/repo/dist/services/trading-core/trading-core/services/trading-core/src/market-data/providers/hummingbot/HummingbotHttpMarketDataProvider.js';

const policyPath = process.env.AXODUS_FED_POLICY_PATH;
const policySha256 = createHash('sha256').update(readFileSync(policyPath)).digest('hex');
if (policySha256 !== process.env.AXODUS_FED_POLICY_SHA256) throw new Error('FIXTURE_POLICY_DIGEST_MISMATCH');

const authority = createFederatedMarketDataAuthority();
const token = process.env.AXODUS_FED_MARKET_DATA_TOKEN;
const localFetch = async (url, options) => fetch(
  String(url).replace('http://hummingbot-api:8000', 'http://127.0.0.1:8000'), options,
);

const denied = await localFetch('http://127.0.0.1:8000/market-data/candles', {
  method: 'POST', headers: { authorization: 'Bearer wrong-fixture-token', 'content-type': 'application/json' },
  body: JSON.stringify({connector_name:'binance_perpetual',trading_pair:'BTC-USDT',interval:'1m',max_records:50,
    transport_priority:'P1'}),
});
if (denied.status !== 401) throw new Error(`AUTH_REJECTION_FAILED_${denied.status}`);

const client = createCandleClient({ authority, marketDataToken: token, fetchImpl: localFetch });
const provider = new HummingbotHttpMarketDataProvider({ client });
const rows = [];
const lifecycle = createHummingbotM1Lifecycle({
  provider,
  getPositions: async () => [],
  getCandidates: async () => [{symbol:'BTCUSDT',priority:'P1'},{symbol:'ETHUSDT',priority:'P1'}],
  authority,
  intervalMs: 60_000,
  onObservation: async observations => rows.push(...observations),
});
lifecycle.start();
await lifecycle.tick();
const lifecycleStatus = lifecycle.status();
await lifecycle.stop();
const observations = rows;
if (observations.length !== 2 || observations.some(row => row.status !== 'AVAILABLE')) {
  throw new Error(`TRADING_ENTRYPOINT_FAILED:${JSON.stringify(observations)}`);
}
console.log(JSON.stringify({
  result: 'OFFLINE_HTTP_INTEGRATION_PASS',
  entrypoint: 'createHummingbotM1Lifecycle -> HummingbotHttpMarketDataProvider -> createCandleClient -> API',
  lifecycleStatus,
  deniedWrongCredentialStatus: denied.status,
  observationCount: rows.length,
  statuses: rows.map(({symbol,status,transportPriority,bar}) => ({symbol,status,transportPriority,closeAt:bar.closeAt})),
  executionProviderInstantiated: false,
  ordersSent: 0,
  capitalUsed: 0,
  transport: 'fixture REST response through the real HTTP endpoint; no external network',
}));
