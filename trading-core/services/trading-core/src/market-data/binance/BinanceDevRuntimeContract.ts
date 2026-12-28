import type { BinancePilotArtifactSinkOptions } from './BinancePilotArtifactSink.js';

/** Offline-recovered DEV contract. This module does not grant network admission. */
export const BINANCE_DEV_RUNTIME_CONTRACT = Object.freeze({
  profile: 'DEV_PUBLIC_DATA', environment: 'DEV', authorityMode: 'DEV_LOCAL', qualificationScope: 'DEVELOPMENT_ONLY',
  collector: Object.freeze({ cpu: 2, memoryBytes: 1024 ** 3, pids: 64, pendingEvents: 4000, artifactBytes: 2 * 1024 ** 3, diskWatchdogBytes: 7 * 1024 ** 3 / 4 }),
  gateway: Object.freeze({ cpu: 0.5, memoryBytes: 256 * 1024 ** 2, pids: 32 }),
  maxDurationMs: 30 * 60 * 1000,
  independentHardStopMs: 1920 * 1000,
  executionDisposition: 'BLOCKED_RUNTIME_ISOLATION_NOT_VALIDATED',
} as const);

export interface BinanceDevSessionAuthorization {
  schemaVersion: '1';
  authorizationId: string;
  runId: string;
  environment: 'DEV';
  profile: 'DEV_PUBLIC_DATA';
  authorityMode: 'DEV_LOCAL';
  qualificationScope: 'DEVELOPMENT_ONLY';
  issuedAt: string;
  expiresAt: string;
  durationMs: number;
}

export function assertBinanceDevSessionAuthorization(
  input: unknown, targetEnvironment: string, nowMs: number, environmentVariableNames: readonly string[] = [],
): asserts input is BinanceDevSessionAuthorization {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('DEV_AUTHORIZATION_MALFORMED');
  const value = input as Record<string, unknown>;
  const admittedFields = ['schemaVersion', 'authorizationId', 'runId', 'environment', 'profile', 'authorityMode', 'qualificationScope', 'issuedAt', 'expiresAt', 'durationMs'];
  if (Object.keys(value).some((key) => !admittedFields.includes(key))) throw new Error('DEV_AUTHORIZATION_FIELDS_INVALID');
  if (targetEnvironment !== 'DEV' || value.environment !== 'DEV' || value.schemaVersion !== '1'
    || value.profile !== 'DEV_PUBLIC_DATA' || value.authorityMode !== 'DEV_LOCAL' || value.qualificationScope !== 'DEVELOPMENT_ONLY') {
    throw new Error('DEV_PROFILE_ENVIRONMENT_PROHIBITED');
  }
  for (const name of ['authorizationId', 'runId']) {
    if (typeof value[name] !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value[name])) throw new Error('DEV_AUTHORIZATION_ID_INVALID');
  }
  if (typeof value.issuedAt !== 'string' || typeof value.expiresAt !== 'string') throw new Error('DEV_AUTHORIZATION_TIME_INVALID');
  const issued = Date.parse(value.issuedAt), expires = Date.parse(value.expiresAt);
  if (!Number.isFinite(nowMs) || !Number.isFinite(issued) || !Number.isFinite(expires)
    || issued > nowMs || expires <= nowMs || expires <= issued) throw new Error('DEV_AUTHORIZATION_TIME_INVALID');
  if (typeof value.durationMs !== 'number' || !Number.isSafeInteger(value.durationMs) || value.durationMs <= 0
    || value.durationMs > BINANCE_DEV_RUNTIME_CONTRACT.maxDurationMs || nowMs + value.durationMs > expires) throw new Error('DEV_AUTHORIZATION_DURATION_INVALID');
  if (environmentVariableNames.some((key) => /(?:BINANCE|EXCHANGE|TRADING).*(?:KEY|SECRET|TOKEN)|(?:API|SECRET|TOKEN).*(?:KEY|BINANCE)/i.test(key))) {
    throw new Error('DEV_ENVIRONMENT_PROHIBITED_CREDENTIAL_VARIABLE_NAME');
  }
}

/** Admission policy only; NOT a proxy, firewall, DNS policy or TLS enforcement. */
export function isBinanceDevPublicEndpointAllowed(method: string, endpoint: string): boolean {
  if (method !== 'GET') return false;
  try {
    const url = new URL(endpoint);
    if (url.username || url.password || url.hash || (url.port && url.port !== '443')) return false;
    if (url.protocol === 'https:' && url.hostname === 'fapi.binance.com' && url.pathname === '/fapi/v1/depth') {
      const keys = [...url.searchParams.keys()].sort();
      return keys.join(',') === 'limit,symbol' && url.searchParams.get('limit') === '1000'
        && /^(BTCUSDT|ETHUSDT)$/.test(url.searchParams.get('symbol') ?? '');
    }
    if (url.protocol !== 'wss:' || url.hostname !== 'fstream.binance.com') return false;
    if ([...url.searchParams.keys()].join(',') !== 'streams') return false;
    const streams = (url.searchParams.get('streams') ?? '').split('/');
    const route = url.pathname === '/public/stream' ? 'depth@100ms' : url.pathname === '/market/stream' ? 'aggTrade' : undefined;
    return route !== undefined && streams.length >= 1 && streams.length <= 2 && new Set(streams).size === streams.length
      && streams.every((stream) => ['btcusdt', 'ethusdt'].some((symbol) => stream === `${symbol}@${route}`));
  } catch { return false; }
}

export function assertBinanceDevRuntimeNetworkAdmission(): never {
  // No caller-supplied boolean can convert this recovered policy into permission.
  throw new Error(BINANCE_DEV_RUNTIME_CONTRACT.executionDisposition);
}

export function binanceDevArtifactSinkOptions(artifactRoot: string, runId: string): BinancePilotArtifactSinkOptions {
  return {
    artifactRoot, runId, maxTotalBytes: BINANCE_DEV_RUNTIME_CONTRACT.collector.artifactBytes,
    maxFileBytes: 128 * 1024 ** 2, maxRecordBytes: 4 * 1024 ** 2,
    diskWatchdogBytes: BINANCE_DEV_RUNTIME_CONTRACT.collector.diskWatchdogBytes,
  };
}
