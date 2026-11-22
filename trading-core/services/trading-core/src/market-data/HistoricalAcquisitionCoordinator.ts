import type {
  HistoricalAcquisitionAuthorizationV1,
  HistoricalAcquisitionExecutionReceiptV1,
  HistoricalAcquisitionPlanV1,
  HistoricalDataKind,
  HistoricalDataRequestV1,
  MarketDataProviderId,
  MarketDatasetArtifactRef,
} from '../../../../packages/trading-contracts/src/index.js';

export interface HistoricalAcquisitionProvider {
  readonly providerId: MarketDataProviderId;
  acquire(input: {
    request: HistoricalDataRequestV1;
    requestedWindow: { start: string; end: string };
    dataKinds: readonly HistoricalDataKind[];
    maximumArtifacts: number;
    maximumRequests: number;
    maximumRecords: number;
  }): Promise<{ artifacts: readonly MarketDatasetArtifactRef[]; requestsUsed: number; recordsWritten: number }>;
}

export class HistoricalAcquisitionCoordinator {
  constructor(
    providers: readonly HistoricalAcquisitionProvider[],
    private readonly now: () => Date = () => new Date(),
  ) {
    this.providers = new Map(providers.map((provider) => [provider.providerId, provider]));
  }

  private readonly providers: ReadonlyMap<MarketDataProviderId, HistoricalAcquisitionProvider>;

  async execute(
    plan: HistoricalAcquisitionPlanV1,
    authorization: HistoricalAcquisitionAuthorizationV1,
  ): Promise<HistoricalAcquisitionExecutionReceiptV1> {
    const blockers = validate(plan, authorization, this.now());
    if (blockers.length > 0) return receipt(plan, authorization, [], [], blockers);
    const artifacts: MarketDatasetArtifactRef[] = [];
    const providersUsed: MarketDataProviderId[] = [];
    let remainingRequests = authorization.maximumRequests;
    let remainingRecords = authorization.maximumRecords;
    for (const providerId of plan.selectedProviders) {
      const provider = this.providers.get(providerId);
      if (!provider) return receipt(plan, authorization, providersUsed, artifacts, [`provider-not-configured:${providerId}`]);
      const dataKinds = Object.entries(plan.providerAssignments)
        .filter(([, assigned]) => assigned === providerId)
        .map(([kind]) => kind as HistoricalDataKind);
      let acquired: Awaited<ReturnType<HistoricalAcquisitionProvider['acquire']>>;
      try {
        acquired = await provider.acquire({ request: plan.request, requestedWindow: plan.requestedWindow, dataKinds, maximumArtifacts: authorization.maximumArtifacts - artifacts.length, maximumRequests: remainingRequests, maximumRecords: remainingRecords });
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'unknown-provider-error';
        return receipt(plan, authorization, providersUsed, artifacts, [`provider-acquisition-failed:${providerId}:${reason}`]);
      }
      if (!Number.isInteger(acquired.requestsUsed) || acquired.requestsUsed < 0 || acquired.requestsUsed > remainingRequests) return receipt(plan, authorization, providersUsed, artifacts, ['request-resource-limit-exceeded']);
      if (!Number.isInteger(acquired.recordsWritten) || acquired.recordsWritten < 0 || acquired.recordsWritten > remainingRecords) return receipt(plan, authorization, providersUsed, artifacts, ['record-resource-limit-exceeded']);
      remainingRequests -= acquired.requestsUsed;
      remainingRecords -= acquired.recordsWritten;
      if (artifacts.length + acquired.artifacts.length > authorization.maximumArtifacts) return receipt(plan, authorization, providersUsed, artifacts, ['artifact-resource-limit-exceeded']);
      for (const artifact of acquired.artifacts) {
        if (artifact.provider !== providerId) return receipt(plan, authorization, providersUsed, artifacts, [`provider-identity-mismatch:${providerId}`]);
        if (!dataKinds.includes(artifact.dataKind)) return receipt(plan, authorization, providersUsed, artifacts, [`data-kind-outside-plan:${artifact.dataKind}`]);
        if (!/^[a-f0-9]{64}$/.test(artifact.digest)) return receipt(plan, authorization, providersUsed, artifacts, [`artifact-digest-invalid:${artifact.id}`]);
        artifacts.push(artifact);
      }
      providersUsed.push(providerId);
    }
    const missingArtifacts = plan.missingData.filter((kind) => !artifacts.some((artifact) => artifact.dataKind === kind));
    if (missingArtifacts.length > 0) return receipt(plan, authorization, providersUsed, artifacts, missingArtifacts.map((kind) => `artifact-not-produced:${kind}`));
    return receipt(plan, authorization, providersUsed, artifacts, []);
  }
}

function validate(plan: HistoricalAcquisitionPlanV1, authorization: HistoricalAcquisitionAuthorizationV1, now: Date): string[] {
  const blockers: string[] = [];
  if (plan.status !== 'READY_FOR_AUTHORIZATION') blockers.push('acquisition-plan-blocked');
  if (canonical(plan.request) !== canonical(authorization.request)) blockers.push('authorization-request-mismatch');
  if (canonical(plan.requestedWindow) !== canonical(authorization.requestedWindow)) blockers.push('authorization-window-mismatch');
  if (!Number.isInteger(authorization.maximumArtifacts) || authorization.maximumArtifacts < 1) blockers.push('authorization-resource-limit-invalid');
  if (!Number.isInteger(authorization.maximumRequests) || authorization.maximumRequests < 1) blockers.push('authorization-request-limit-invalid');
  if (!Number.isInteger(authorization.maximumRecords) || authorization.maximumRecords < 1) blockers.push('authorization-record-limit-invalid');
  if (!Number.isFinite(Date.parse(authorization.expiresAt)) || Date.parse(authorization.expiresAt) <= now.getTime()) blockers.push('authorization-expired-or-invalid');
  for (const provider of plan.selectedProviders) if (!authorization.approvedProviders.includes(provider)) blockers.push(`provider-not-authorized:${provider}`);
  for (const kind of plan.missingData) if (!authorization.approvedDataKinds.includes(kind)) blockers.push(`data-kind-not-authorized:${kind}`);
  if (plan.selectedProviders.includes('TENDERLY')) blockers.push('tenderly-not-applicable-to-binance-cex-market-data');
  return blockers;
}

function receipt(
  plan: HistoricalAcquisitionPlanV1,
  authorization: HistoricalAcquisitionAuthorizationV1,
  providersUsed: readonly MarketDataProviderId[],
  artifacts: readonly MarketDatasetArtifactRef[],
  blockers: readonly string[],
): HistoricalAcquisitionExecutionReceiptV1 {
  return {
    schemaVersion: '1',
    authorizationId: authorization.authorizationId,
    status: blockers.length === 0 ? 'CAPTURED_AWAITING_QUALIFICATION' : 'BLOCKED',
    request: plan.request,
    requestedWindow: plan.requestedWindow,
    providersUsed,
    artifacts,
    blockers,
  };
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`;
}
