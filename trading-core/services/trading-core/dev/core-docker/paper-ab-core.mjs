// One stdio channel in an ephemeral, network-none Core container. No remote connector.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { compareCandidates, SYMBOL } from './compass-paper-gate.mjs';
import {
  SimulationProvider, RiskGateway, ExecutionProviderRegistry, PaperTradingSessionService, PaperRiskDecisionService,
} from '../../../../dist/services/trading-core/trading-core/services/trading-core/src/index.js';

const fixture = process.argv[2] === 'fixture';
assert(fixture || process.argv[2] === 'paper');
const arms = new Map();
const risk = new RiskGateway(false);
const paperRisk = new PaperRiskDecisionService();
const strategyId = 'trend.microtrend.scalper';
const health = { state: 'healthy' };
const events = new Set();
for (const name of ['HOT', 'HOT_OBSERVING']) {
  const provider = new SimulationProvider({ initialBalances: { USDT: 100000 } });
  const registry = new ExecutionProviderRegistry();
  registry.register(provider);
  await provider.connect();
  const status = await provider.getStatus();
  assert(status.connected && status.mode === 'paper' && status.type === 'simulation');
  arms.set(name, { sessions: new PaperTradingSessionService({ registry }), positions: new Map(), provider });
}

let current;
function admitted(input, now) {
  const { symbol, side, arm, action, signalAt, expires } = input;
  const { envelope, close, deadline, candidates } = current;
  if (!(now >= close && now < deadline && signalAt < close)) return false;
  if (action === 'EXIT') return true;
  if (signalAt < close - 60000 || expires <= now || !candidates.includes(symbol)) return false;
  const row = compareCandidates(envelope, now).rows.find(r => r.symbol === symbol);
  return row?.allowed && (arm !== 'HOT' || row.hotOnly) && row.side === (side === 'BUY' ? 'LONG' : 'SHORT');
}

async function processMessage(input) {
  const clock = fixture ? () => input.now : Date.now;
  if (input.op === 'observe') {
    const { envelope, m30 } = input;
    const comparison = compareCandidates(envelope, clock());
    const joined = !comparison.rejection && m30 && envelope.feed.sentinelCloseAt === m30;
    current = { ...input, candidates: joined ? input.candidates : [] };
    return joined ? comparison : { rows: [], rejection: comparison.rejection || 'M30_JOIN_FAILED' };
  }
  assert(current && input.op === 'fill');
  const { arm, action, side, symbol, price, reference } = input;
  assert(SYMBOL.test(symbol) && ['BUY', 'SELL'].includes(side) && ['ENTER', 'EXIT'].includes(action));
  const { sessions, positions, provider } = arms.get(arm);
  const entering = action === 'ENTER', sign = side === 'BUY' ? 1 : -1;
  assert.equal(positions.get(symbol) ?? 0, entering ? 0 : -sign);
  assert(Number(reference) > 0 && Math.abs(Number(price) / Number(reference) - (1 + sign * 0.0002)) < 1e-10);
  const id = [arm, symbol, current.close].join(':');
  assert(!events.has(id), 'DUPLICATE_FILL');
  events.add(id);
  const market = symbol.slice(0, -4) + '-USDT';
  const context = { userId: 'dev-paper', executionDomain: 'user', strategyProductId: 'microtrend-v3',
    runtimeInstanceId: id, providerId: 'simulation', strategyId };
  const request = { requestId: id, clientOrderId: id, providerId: 'simulation',
    market, side: side.toLowerCase(), orderType: 'market', quantity: '1', price };
  assert.equal((await risk.check({ request })).status, 'rejected');
  const session = await sessions.requestSession({ id, correlationId: id, tenantId: 'dev-paper',
    requestedBy: 'offline-dev', context, connectorConfig: { providerId: 'simulation', providerType: 'simulation',
      mode: 'paper', connectorName: 'simulation-paper', market } });
  assert.equal(session.status, 'active');
  try {
    const at = clock();
    if (!admitted(input, at)) return { refused: 'GATE_EXPIRED' };
    const { fills } = await sessions.ingestOrder(session.id, request);
    assert.equal(fills.length, 1);
    assert.equal(fills[0].price, price);
    assert.equal(fills[0].quantity, '1');
    const results = await paperRisk.evaluate({ ...context, tenantId: 'dev-paper', correlationId: id,
      expectedPrice: reference, runtimeHealth: health, providerHealth: health, strategyHealth: health,
      telemetryIngestionQuality: health, fills });
    assert(results.length && results.every(r => r.authorizedExecution === false && r.status === 'allowed'));
    const expected = entering ? sign : 0;
    const position = (await provider.getPositions()).positions.find(p => p.market === market);
    assert.equal(Number(position.quantity) * (position.side === 'short' ? -1 : 1), expected);
    positions.set(symbol, expected);
    return { id, price, at, paperRisk: 'allowed' };
  } finally {
    await sessions.pause(session.id, 'end of paper fill');
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  const result = await processMessage(JSON.parse(line));
  console.log(JSON.stringify({ result, provider: 'simulation', realOrderGate: 'CLOSED', fixture }));
}
for (const { provider } of arms.values()) await provider.disconnect();
