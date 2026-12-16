import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const [decisionPath, corePath] = process.argv.slice(2);
const input = JSON.parse(readFileSync(decisionPath, 'utf8'));
const approved = new Map([
  ['trend.microtrend.scalper', { revision: 'microtrend-v3',
    sourceHash: 'dc6e398865a942500c55393d099a61f5ed5b1eee0ad3bfbe4c515edb92e5a034' }],
  ['trend.ema.9x21.pullback.scalper.dev', { revision: 'ema-9x21-dev-v1',
    sourceHash: '27b1f6e79019bec1f5c3ca592a1cd02216ae8f83c03ad93502b6f25bd4690768' }],
]);
assert.ok(approved.has(input.strategyId));
assert.equal(input.revision, approved.get(input.strategyId).revision);
assert.equal(input.sourceHash, approved.get(input.strategyId).sourceHash);
const core = await import(corePath);
const provider = new core.SimulationProvider({ deterministicPrice: '121' });
const registry = new core.ExecutionProviderRegistry();
registry.register(provider);
const sessions = new core.PaperTradingSessionService({ registry });
const lifecycle = new core.RuntimeLifecycleService();
const runtimeId = `${input.revision}-isolated-paper`;
const context = { executionDomain: 'user', userId: 'offline-paper',
  strategyProductId: input.revision, runtimeInstanceId: runtimeId,
  providerId: 'simulation', strategyId: input.strategyId };
lifecycle.register({ id: runtimeId, userId: 'offline-paper', strategyProductId: input.revision,
  providerId: 'simulation', executionDomain: 'user', status: 'active',
  createdAt: '2026-09-30T00:00:00Z', updatedAt: '2026-09-30T00:00:00Z' });
const session = await sessions.requestSession({ id: `${runtimeId}-session`,
  correlationId: `${runtimeId}-session`, tenantId: 'offline-paper',
  requestedBy: 'offline-dev', context,
  connectorConfig: { providerId: 'simulation', providerType: 'simulation', mode: 'paper',
    connectorName: 'simulation-paper', market: 'BTC-USDT' } });
assert.equal(session.status, 'active');
const entry = input.decisions.find((decision) => decision.action === 'ENTER');
assert.ok(entry, 'audited strategy fixture must produce an entry');
assert.equal(entry.side, 'BUY');
const result = await sessions.ingestOrder(session.id, {
  requestId: `${input.revision}-paper:${entry.closedAt}`,
  clientOrderId: entry.id,
  providerId: 'simulation',
  market: 'BTC-USDT',
  side: entry.side.toLowerCase(),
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
await sessions.pause(session.id, 'offline proof complete');
lifecycle.pause(runtimeId);
await provider.disconnect();
assert.equal((await provider.getStatus()).connected, false);
console.log(JSON.stringify({ strategyId: input.strategyId, revision: input.revision,
  sourceHash: input.sourceHash, closedCandles: input.decisions.length,
  decision: entry.action, side: entry.side, provider: provider.id, started: session.status,
  simulatedFills: result.fills.length, riskDecisions: risk.length,
  liveAuthorized: false, stopped: lifecycle.get(runtimeId).runtime.status }));
