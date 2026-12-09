import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const [decisionPath, corePath] = process.argv.slice(2);
const input = JSON.parse(readFileSync(decisionPath, 'utf8'));
assert.equal(input.strategyId, 'trend.microtrend.scalper');
assert.equal(input.revision, 'microtrend-v3');
const core = await import(corePath);
const provider = new core.SimulationProvider({ deterministicPrice: '121' });
await provider.connect();
const status = await provider.getStatus();
assert.equal(status.mode, 'paper');
const entry = input.decisions.find((decision) => decision.action === 'ENTER');
assert.ok(entry, 'audited Microtrend fixture must produce an entry');
assert.equal(entry.side, 'BUY');
const result = await provider.executeOrder({
  requestId: `microtrend-paper:${entry.closedAt}`,
  clientOrderId: entry.id,
  providerId: 'simulation',
  market: 'BTC-USDT',
  side: 'buy',
  orderType: 'market',
  quantity: entry.quantity,
});
assert.equal(result.fills?.length, 1);
const risk = await new core.PaperRiskDecisionService().evaluate({
  correlationId: 'microtrend-paper-fixture', tenantId: 'offline-paper',
  executionDomain: 'user', userId: 'offline-paper', providerId: 'simulation',
  strategyId: input.strategyId, runtimeInstanceId: 'microtrend-paper-fixture',
  expectedPrice: '121', averageLatencyMs: 0,
  runtimeHealth: { state: 'healthy' }, providerHealth: { state: 'healthy' },
  strategyHealth: { state: 'healthy' }, telemetryIngestionQuality: { state: 'healthy' },
  fills: result.fills.map((fill) => ({ price: fill.price, quantity: fill.quantity, filledAt: fill.filledAt })),
});
assert.equal(provider.receivedExecutions.length, 1);
assert.equal(risk.every((item) => item.authorizedExecution === false), true);
await provider.disconnect();
assert.equal((await provider.getStatus()).connected, false);
console.log(JSON.stringify({ strategyId: input.strategyId, revision: input.revision,
  sourceHash: input.sourceHash, closedCandles: input.decisions.length,
  decision: entry.action, side: entry.side, provider: provider.id,
  simulatedFills: result.fills.length, riskDecisions: risk.length,
  liveAuthorized: false, stopped: true }));
