import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

const MAX_TRADING_REST_WEIGHT_PER_MINUTE = 600;
const EXPECTED_DEMAND = Object.freeze({p0: 3, p1: 5, p2: 2, uniqueSymbols: 10, historyCandles: 50});

function assert(condition, code) {
  if (!condition) throw new Error(code);
}

function readPinnedPolicy({policyPath, expectedSha256, clock}) {
  assert(process.env.AXODUS_FED_M1_TRANSPORT_ENABLED === '1', 'FED_M1_TRANSPORT_DISABLED');
  assert(typeof policyPath === 'string' && policyPath.length > 0, 'FED_POLICY_PATH_REQUIRED');
  assert(/^[a-f0-9]{64}$/.test(expectedSha256 ?? ''), 'FED_POLICY_PIN_REQUIRED');
  let bytes;
  try { bytes = readFileSync(policyPath); } catch { throw new Error('FED_POLICY_UNAVAILABLE'); }
  assert(createHash('sha256').update(bytes).digest('hex') === expectedSha256, 'FED_POLICY_DIGEST_MISMATCH');
  let policy;
  try { policy = JSON.parse(bytes.toString('utf8')); } catch { throw new Error('FED_POLICY_INVALID_JSON'); }
  const now = clock();
  assert(policy?.schemaVersion === 1 && typeof policy.policyId === 'string' && policy.policyId.length > 0,
    'FED_POLICY_SCHEMA_INVALID');
  assert(Date.parse(policy.issuedAt) <= now && Number.isFinite(Date.parse(policy.issuedAt)) &&
    Number.isFinite(Date.parse(policy.expiresAt)) && now < Date.parse(policy.expiresAt), 'FED_POLICY_EXPIRED_OR_FUTURE');
  assert(policy.authorityRef === 'AXODUS-EXEC-MANDATE-FEDERATED-MARKET-DATA-01' &&
    policy.expectedApiBaseRevision === 'd171a714a709da44f5d0780f72bb323bf1b00617' &&
    policy.expectedCoreBaseRevision === '3a28e762b8a39cb5d57432e5eed9f50ec30b7425', 'FED_DEPENDENCY_PIN_MISMATCH');
  assert(/^[a-f0-9]{40}$/.test(policy.expectedApiRevision ?? '') &&
    process.env.AXODUS_HUMMINGBOT_API_REVISION === policy.expectedApiRevision &&
    process.env.AXODUS_HUMMINGBOT_API_BASE_REVISION === policy.expectedApiBaseRevision &&
    /^[a-f0-9]{40}$/.test(policy.expectedCoreRevision ?? '') &&
    process.env.AXODUS_HUMMINGBOT_CORE_REVISION === policy.expectedCoreRevision &&
    process.env.AXODUS_HUMMINGBOT_CORE_BASE_REVISION === policy.expectedCoreBaseRevision &&
    /^[a-f0-9]{64}$/.test(policy.expectedCorePatchSha256 ?? '') &&
    process.env.AXODUS_HUMMINGBOT_CORE_PATCH_SHA256 === policy.expectedCorePatchSha256,
    'FED_RUNTIME_REVISION_UNVERIFIED');
  assert(policy.instanceCount === 1 && typeof policy.instanceId === 'string' && policy.instanceId.length > 0,
    'FED_INSTANCE_TOPOLOGY_INVALID');
  assert(Number.isInteger(policy.rest?.weightPer60s) && policy.rest.weightPer60s > 0 &&
    policy.rest.weightPer60s <= MAX_TRADING_REST_WEIGHT_PER_MINUTE && policy.rest.windowSeconds === 60,
    'FED_REST_ALLOCATION_INVALID');
  const laneWeights = ['p0WeightPer60s', 'p1WeightPer60s', 'p2WeightPer60s'].map(key => policy.rest[key]);
  assert(laneWeights.every(value => Number.isInteger(value) && value > 0) &&
    laneWeights.reduce((sum, value) => sum + value, 0) <= policy.rest.weightPer60s,
    'FED_REST_ALLOCATION_INVALID');
  assert(Number.isInteger(policy.websocket?.maxConnections) && policy.websocket.maxConnections > 0 &&
    Number.isInteger(policy.websocket?.maxSubscriptions) && policy.websocket.maxSubscriptions > 0 &&
    Number.isInteger(policy.websocket?.controlMessagesPerSecond) && policy.websocket.controlMessagesPerSecond > 0 &&
    Number.isInteger(policy.websocket?.reconnectBaseMs) && policy.websocket.reconnectBaseMs > 0 &&
    Number.isInteger(policy.websocket?.reconnectMaxMs) && policy.websocket.reconnectMaxMs >= policy.websocket.reconnectBaseMs &&
    Number.isInteger(policy.websocket?.reconnectMaxAttemptsPer5m) && policy.websocket.reconnectMaxAttemptsPer5m > 0 &&
    policy.websocket.maxConnections >= EXPECTED_DEMAND.uniqueSymbols &&
    policy.websocket.maxSubscriptions >= EXPECTED_DEMAND.uniqueSymbols &&
    policy.websocket.controlMessagesPerSecond <= 10,
    'FED_WEBSOCKET_ALLOCATION_INVALID');
  const wsLanes = ['p0ControlMessagesPerSecond', 'p1ControlMessagesPerSecond', 'p2ControlMessagesPerSecond']
    .map(key => policy.websocket[key]);
  assert(wsLanes.every(value => Number.isInteger(value) && value > 0) &&
    wsLanes.reduce((sum, value) => sum + value, 0) <= policy.websocket.controlMessagesPerSecond,
    'FED_WEBSOCKET_ALLOCATION_INVALID');
  assert(policy.demand && typeof policy.demand === 'object' &&
    Object.keys(policy.demand).sort().join(',') === Object.keys(EXPECTED_DEMAND).sort().join(',') &&
    Object.entries(EXPECTED_DEMAND).every(([key, value]) => policy.demand[key] === value),
  'FED_DEMAND_POLICY_INVALID');
  return Object.freeze({...policy, policySha256: expectedSha256});
}

/**
 * Verifies the deployment-pinned federated policy before the Core asks the
 * internal Hummingbot API for a feed. The API independently verifies the same
 * policy at the transport boundary; this Core check is not a transport permit.
 */
export function createFederatedMarketDataAuthority({
  policyPath = process.env.AXODUS_FED_POLICY_PATH,
  expectedSha256 = process.env.AXODUS_FED_POLICY_SHA256,
  clock = Date.now,
} = {}) {
  let cached;
  function current() {
    const policy = readPinnedPolicy({policyPath, expectedSha256, clock});
    cached = policy;
    return policy;
  }
  return Object.freeze({
    isCurrent() {
      try { current(); return true; } catch { cached = undefined; return false; }
    },
    authorizeFeed({symbol, priority}) {
      const policy = current();
      assert(typeof symbol === 'string' && /^[A-Z0-9]{1,20}USDT$/.test(symbol), 'FED_SYMBOL_INVALID');
      assert(['P0', 'P1', 'P2'].includes(priority), 'FED_PRIORITY_INVALID');
      return Object.freeze({policyId: policy.policyId, policySha256: policy.policySha256,
        instanceId: policy.instanceId, priority, symbol, validUntil: policy.expiresAt});
    },
    policy() { return current(); },
    status() { return cached ? 'AUTHORIZED' : this.isCurrent() ? 'AUTHORIZED' : 'BLOCKED_FEDERATED_POLICY'; },
  });
}

export const FEDERATED_M1_DEMAND = EXPECTED_DEMAND;
