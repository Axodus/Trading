import { createBoundedPublicRound } from '../../scripts/asset-selection-public-adapter.mjs';
import { selectFivePairBudget } from '../sentinel-five-pair-budget/five-pair-budget.mjs';

export function createBoundedOfflineCycle({ transportFactory, consumeAuthorization,
  authorizationIdForCycle, now, preemptionSignal } = {}) {
  if (typeof transportFactory !== 'function' || typeof consumeAuthorization !== 'function'
    || typeof authorizationIdForCycle !== 'function' || typeof now !== 'function') {
    throw new Error('SIMULATED_BOUNDED_CYCLE_DEPENDENCIES_REQUIRED');
  }
  return async ({ evaluatedAt, trackedPairs, roundIndex }) => {
    const authorizationId = await authorizationIdForCycle({ evaluatedAt, roundIndex });
    let transport;
    const lazyMockTransport = { async get(...args) {
      if (!transport) {
        const candidate = await transportFactory({ evaluatedAt, roundIndex });
        if (candidate?.offlineMock !== true || typeof candidate.get !== 'function') {
          throw new Error('SIMULATED_TRANSPORT_REQUIRED');
        }
        transport = candidate;
      }
      return transport.get(...args);
    } };
    const adapter = createBoundedPublicRound({ transport: lazyMockTransport, consumeAuthorization,
      now, preemptionSignal, sourceLabel: 'SYNTHETIC_PUBLIC_REST' });
    return adapter.run({ authorizationId, evaluatedAt, m30RequestLimit: 50,
      selectShortlist({ eligible }) {
        const eligibleSymbols = new Set(eligible.map((item) => item.symbol));
        return selectFivePairBudget({
          tracked: Object.values(trackedPairs).filter((pair) => eligibleSymbols.has(pair.symbol)),
          discovered: eligible.map((item) => item.symbol), at: evaluatedAt, roundIndex,
        });
      } });
  };
}
