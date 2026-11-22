import type {
  HistoricalAcquisitionPlanV1,
  HistoricalCoverageCatalogEntry,
  HistoricalDataKind,
  HistoricalDataRequestV1,
} from '../../../../packages/trading-contracts/src/index.js';

export interface HistoricalProviderPolicy {
  nativeBinanceData: readonly HistoricalDataKind[];
  cryptoHftDataApproved: boolean;
  cryptoHftDataAvailable: boolean;
  cryptoHftDataVenue: string;
  cryptoHftDataMarket: string;
  cryptoHftDataKinds: readonly HistoricalDataKind[];
  maximumLookbackDays: number;
  maximumSymbols: number;
  maximumDataKinds: number;
}

export class HistoricalDataRequestResolver {
  plan(request: HistoricalDataRequestV1, catalog: readonly HistoricalCoverageCatalogEntry[], policy: HistoricalProviderPolicy): HistoricalAcquisitionPlanV1 {
    const blockers = validateRequest(request, policy);
    const requestedWindow = lookbackWindow(request.requestedAt, request.lookbackDays);
    const catalogEntry = catalog.find((entry) => entry.venue.venue === request.venue.venue && entry.venue.market === request.venue.market && entry.symbol === request.symbol);
    const missingData = request.requiredData.filter((kind) => !coversWindow(catalogEntry?.intervals ?? [], kind, requestedWindow));
    const fallbackBaseEligible = request.fallbackProvider === 'CRYPTOHFTDATA'
      && policy.cryptoHftDataApproved
      && policy.cryptoHftDataAvailable
      && policy.cryptoHftDataVenue === request.venue.venue
      && policy.cryptoHftDataMarket === request.venue.market;
    const providerAssignments: Partial<Record<HistoricalDataKind, 'VENUE_NATIVE' | 'CRYPTOHFTDATA'>> = {};
    for (const kind of missingData) {
      if (request.sourcePriority.includes('VENUE_NATIVE') && policy.nativeBinanceData.includes(kind)) providerAssignments[kind] = 'VENUE_NATIVE';
      else if (request.sourcePriority.includes('CRYPTOHFTDATA') && fallbackBaseEligible && policy.cryptoHftDataKinds.includes(kind)) providerAssignments[kind] = 'CRYPTOHFTDATA';
      else blockers.push(`coverage-unavailable:${kind}`);
    }
    const selectedProviders = [...new Set(Object.values(providerAssignments))];
    const selectedProvider = selectedProviders.length === 1 ? selectedProviders[0] : undefined;
    const fallbackEligible = missingData.some((kind) => providerAssignments[kind] === 'CRYPTOHFTDATA');
    return {
      schemaVersion: '1', request, requestedWindow, status: blockers.length === 0 ? 'READY_FOR_AUTHORIZATION' : 'BLOCKED', missingData,
      ...(selectedProvider ? { selectedProvider } : {}), fallbackEligible,
      selectedProviders,
      providerAssignments,
      steps: blockers.length === 0
        ? ['inspect-local-coverage-catalog', ...selectedProviders.map((provider) => `prepare-${provider.toLowerCase()}-scope`), 'require-explicit-acquisition-authorization', 'normalize-and-qualify-before-delivery']
        : ['inspect-local-coverage-catalog', 'return-coverage-blocker'],
      blockers,
      estimatedResourceLimits: { maxDays: policy.maximumLookbackDays, maxSymbols: policy.maximumSymbols, maxDataKinds: policy.maximumDataKinds },
    };
  }
}

function validateRequest(request: HistoricalDataRequestV1, policy: HistoricalProviderPolicy): string[] {
  const blockers: string[] = [];
  if (request.venue.venue !== 'BINANCE' || request.venue.market !== 'USD_M_FUTURES') blockers.push('cross-venue-or-market-substitution-forbidden');
  if (!Number.isFinite(Date.parse(request.requestedAt))) blockers.push('requested-at-invalid');
  if (!request.symbol || request.lookbackDays < 1 || request.lookbackDays > policy.maximumLookbackDays) blockers.push('lookback-outside-resource-limit');
  if (!request.requiredData.length || request.requiredData.length > policy.maximumDataKinds) blockers.push('invalid-required-data');
  if (request.fallbackProvider && request.fallbackProvider !== 'CRYPTOHFTDATA') blockers.push('unsupported-fallback-provider');
  if (!request.sourcePriority.includes('VENUE_NATIVE')) blockers.push('native-venue-priority-required');
  return blockers;
}

function lookbackWindow(requestedAt: string, lookbackDays: number): { start: string; end: string } {
  const end = Date.parse(requestedAt);
  return { start: new Date(end - lookbackDays * 86_400_000).toISOString(), end: new Date(end).toISOString() };
}

function coversWindow(
  intervals: readonly HistoricalCoverageCatalogEntry['intervals'][number][],
  kind: HistoricalDataKind,
  requested: { start: string; end: string },
): boolean {
  const start = Date.parse(requested.start);
  const end = Date.parse(requested.end);
  const eligible = intervals
    .filter((interval) => interval.qualificationState === 'STRATEGY_INPUT_QUALIFIED' && interval.dataKinds.includes(kind))
    .map((interval) => ({ start: Math.max(start, Date.parse(interval.start)), end: Math.min(end, Date.parse(interval.end)) }))
    .filter((interval) => Number.isFinite(interval.start) && Number.isFinite(interval.end) && interval.start < interval.end)
    .sort((left, right) => left.start - right.start);
  let cursor = start;
  for (const interval of eligible) {
    if (interval.start > cursor) return false;
    cursor = Math.max(cursor, interval.end);
    if (cursor >= end) return true;
  }
  return cursor >= end;
}
