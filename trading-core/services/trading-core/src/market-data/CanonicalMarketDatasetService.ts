import type {
  CanonicalMarketDatasetManifestV1,
  MarketDataAcquisitionState,
  StrategyDatasetDeliveryV1,
} from '../../../../packages/trading-contracts/src/index.js';

const STATE_ORDER: readonly MarketDataAcquisitionState[] = ['RAW_CAPTURED', 'NORMALIZED', 'STRUCTURALLY_VALIDATED', 'CAUSALLY_QUALIFIED', 'STRATEGY_INPUT_QUALIFIED', 'ECONOMICALLY_EVALUATED'];

export class CanonicalMarketDatasetService {
  async createManifest(input: Omit<CanonicalMarketDatasetManifestV1, 'manifestDigest'>): Promise<CanonicalMarketDatasetManifestV1> {
    if (input.venue.venue !== 'BINANCE' || input.venue.market !== 'USD_M_FUTURES') throw new Error('Dataset venue/market must remain Binance USD-M Futures');
    if (!input.symbol || input.artifacts.length === 0) throw new Error('Dataset requires an identity and at least one artifact');
    if (input.researchLineage === 'PROTECTED_OOS' || input.researchLineage === 'CONSUMED_OOS') throw new Error('Protected OOS datasets are not deliverable through the acquisition service');
    const providers = new Set(input.artifacts.map((artifact) => artifact.provider));
    if (input.sourceEnvironment === 'BINANCE_TESTNET_PUBLIC' && (input.sourceProvider === 'CRYPTOHFTDATA' || input.sourceProvider === 'MULTI_SOURCE_SAME_VENUE')) {
      throw new Error('Historical fallback providers cannot be represented as Binance Testnet market data');
    }
    if (input.sourceProvider === 'MULTI_SOURCE_SAME_VENUE') {
      if (providers.size < 2 || [...providers].some((provider) => provider !== 'VENUE_NATIVE' && provider !== 'CRYPTOHFTDATA')) {
        throw new Error('Multi-source datasets require both approved Binance same-venue providers');
      }
    }
    for (const artifact of input.artifacts) {
      if (!/^[a-f0-9]{64}$/.test(artifact.digest)) throw new Error(`Invalid artifact digest: ${artifact.id}`);
      if (input.sourceProvider !== 'MULTI_SOURCE_SAME_VENUE' && artifact.provider !== input.sourceProvider) throw new Error('Cross-provider artifact substitution is forbidden');
    }
    const manifestDigest = await digest(input);
    return { ...input, manifestDigest };
  }

  async advance(manifest: CanonicalMarketDatasetManifestV1, next: MarketDataAcquisitionState): Promise<CanonicalMarketDatasetManifestV1> {
    const current = STATE_ORDER.indexOf(manifest.acquisitionState);
    const requested = STATE_ORDER.indexOf(next);
    if (requested !== current + 1) throw new Error(`Dataset state must advance by one step: ${manifest.acquisitionState} -> ${next}`);
    return this.createManifest({ ...manifest, acquisitionState: next });
  }

  deliver(target: StrategyDatasetDeliveryV1['target'], strategyId: string, strategyRevision: string, dataset: CanonicalMarketDatasetManifestV1): StrategyDatasetDeliveryV1 {
    const qualified = dataset.acquisitionState === 'STRATEGY_INPUT_QUALIFIED' || dataset.acquisitionState === 'ECONOMICALLY_EVALUATED';
    const requiredFeatureIds = strategyId === 'trend.microtrend.scalper' ? MICROTREND_JEV_FEATURES : [];
    const blockedFeatureIds = qualified ? [] : requiredFeatureIds;
    const allowed = target === 'DEV_REAL_EXECUTION_HANDOFF' ? false : qualified && blockedFeatureIds.length === 0;
    const executionRepresentation = target === 'HISTORICAL_BACKTEST' ? 'SIMULATION_ONLY'
      : target === 'PAPER' ? 'PAPER_SIMULATION'
        : target === 'TESTNET' ? 'TESTNET_EXECUTION_REFERENCE'
          : 'DATA_ONLY_REAL_EXECUTION_HANDOFF';
    const reason = !allowed
      ? target === 'DEV_REAL_EXECUTION_HANDOFF' ? 'data-only-handoff-does-not-authorize-execution' : 'dataset-not-strategy-input-qualified'
      : target === 'TESTNET' && dataset.sourceEnvironment === 'BINANCE_MAINNET_PUBLIC'
        ? 'qualified-mainnet-reference-data-testnet-fills-remain-testnet-only'
        : 'qualified-dataset-delivery';
    return { schemaVersion: '1', target, strategyId, strategyRevision, dataset, marketDataEnvironment: dataset.sourceEnvironment, executionRepresentation, requiredFeatureIds, blockedFeatureIds, allowed, reason };
  }
}

const MICROTREND_JEV_FEATURES = [
  'signed_queue_imbalance_L1', 'normalized_OFI_L5', 'normalized_weighted_pressure',
  'aggression_imbalance', 'signed_volume_velocity', 'buy_absorption_score',
  'sell_absorption_score', 'buy_sweep_score', 'sell_sweep_score',
] as const;

async function digest(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonical(value));
  const result = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(result)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).filter((key) => key !== 'manifestDigest').sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`;
}
