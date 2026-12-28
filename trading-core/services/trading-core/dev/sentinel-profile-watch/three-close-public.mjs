import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createBoundedPublicRound } from '../../scripts/asset-selection-public-adapter.mjs';
import { verifyAdministrativeGrant, verifyAdministrativeEnable } from '../../scripts/asset-selection-administrative-grant.mjs';
import { createPublicAuthorizationLedger } from '../../scripts/asset-selection-authorization-ledger.mjs';
import { selectFivePairBudget } from '../sentinel-five-pair-budget/five-pair-budget.mjs';
import { createProfileWatch, ProfileWatchStore } from './profile-watch.mjs';

const M30_MS = 1_800_000;
const PUBLIC_ENDPOINTS = new Set(['/fapi/v1/exchangeInfo', '/fapi/v1/ticker/24hr',
  '/fapi/v1/ticker/bookTicker', '/fapi/v1/depth', '/fapi/v1/klines', '/fapi/v1/premiumIndex']);
const STAGE_PLAN = '/opt/axodus/sentinel-profile-watch-3c/PLAN.json';
const STATE_ROOT = '/var/lib/axodus/sentinel/profile-watch-3c';
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function threeClosePlan(firstClose) {
  const first = Date.parse(firstClose);
  if (!Number.isSafeInteger(first) || first % M30_MS !== 0 || new Date(first).toISOString() !== firstClose) {
    throw new Error('FIRST_CLOSE_INVALID');
  }
  return { schemaVersion: 1, profileId: 'M30',
    cycles: [0, 1, 2].map((index) => ({ closeAt: new Date(first + index * M30_MS).toISOString(), discover: [] })) };
}

async function nativeTransport() {
  const { NativeBinancePublicHttpTransport } = await import('../../../../dist-test/trading-core/services/trading-core/src/market-data/binance/BinanceUsdMFuturesPublicClient.js');
  const transport = new NativeBinancePublicHttpTransport();
  return { get: (path, query, timeout, signal) => transport.get(path, query, timeout, signal) };
}

async function privateDirectory(path) {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid()
    || (info.mode & 0o777) !== 0o700 || await realpath(path) !== path) throw new Error('ROUND_PRIVATE_DIRECTORY_INVALID');
}

async function receiptExists(directory, runId) {
  const path = join(directory, `${createHash('sha256').update(runId).digest('hex')}.round.json`);
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.uid !== process.getuid()
    || (info.mode & 0o777) !== 0o600 || info.nlink !== 1) throw new Error('PRIOR_RECEIPT_INVALID');
  const recorded = JSON.parse(await readFile(path, 'utf8'));
  if (recorded.runId !== runId || recorded.terminalState !== 'COMPLETED') throw new Error('PRIOR_RECEIPT_NOT_ACCEPTABLE');
}

async function persistReceipt(directory, receipt) {
  await privateDirectory(directory);
  const name = `${createHash('sha256').update(receipt.runId).digest('hex')}.round.json`;
  const path = join(directory, name);
  const file = await open(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  try { await file.writeFile(`${JSON.stringify(receipt, null, 2)}\n`); await file.sync(); }
  finally { await file.close(); }
  const dir = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY);
  try { await dir.sync(); } finally { await dir.close(); }
  return path;
}

export async function runThreeCloseCore({ firstClose, runId, stateDirectory, receiptDirectory,
  now = Date.now, readGrant = verifyAdministrativeGrant, readEnable = verifyAdministrativeEnable,
  ledgerFactory = () => createPublicAuthorizationLedger(now), transportFactory = nativeTransport,
  offlineMock = false } = {}) {
  if (typeof runId !== 'string' || !RUN_ID.test(runId)) throw new Error('RUN_ID_INVALID');
  await privateDirectory(stateDirectory);
  await privateDirectory(receiptDirectory);
  const store = new ProfileWatchStore(stateDirectory);
  const fixture = threeClosePlan(firstClose);
  const prior = await store.read();
  if (prior.fixtureIdentity !== null && prior.fixtureIdentity !== createHash('sha256').update(JSON.stringify(fixture)).digest('hex')) {
    throw new Error('THREE_CLOSE_PLAN_IDENTITY_MISMATCH');
  }
  if (prior.source !== 'FIXED_SYNTHETIC' && prior.source !== (offlineMock ? 'SIMULATED_PUBLIC_REST' : 'BINANCE_USDM_PUBLIC_REST')) {
    throw new Error('THREE_CLOSE_SOURCE_MISMATCH');
  }
  if (prior.cursor >= 3) return { status: 'NO_NEW_OBSERVATION', cursor: prior.cursor, requests: 0 };
  const closeAt = fixture.cycles[prior.cursor].closeAt;
  if (now() < Date.parse(closeAt)) return { status: 'NOT_DUE', closeAt, cursor: prior.cursor, requests: 0 };
  if (now() >= Date.parse(closeAt) + 600_000) throw new Error('CLOSE_WINDOW_EXPIRED');
  for (const entry of prior.profiles.M30.history) {
    if (!entry.runId) throw new Error('PRIOR_RUN_ID_MISSING');
    await receiptExists(receiptDirectory, entry.runId);
  }
  let roundResult = null;
  const collectCycle = async ({ evaluatedAt, trackedPairs, roundIndex }) => {
    const grant = await readGrant(runId, now);
    const enable = await readEnable(grant, now);
    if (grant?.valid !== true || grant.runId !== runId || grant.issuer !== 'Mauricio'
      || grant.purpose !== 'SENTINEL_M30_SINGLE_PUBLIC_ROUND'
      || grant.environment !== 'IDEAPAD_SENTINEL_EXCLUSIVE'
      || grant.source !== 'BINANCE_USDM_PUBLIC_REST'
      || enable?.authorization_id !== grant.authorizationId || enable?.run_id !== runId
      || enable?.enabled !== true || now() >= enable.expires_at) throw new Error('ROUND_AUTHORITY_INVALID');
    const ledger = ledgerFactory();
    const consumed = await ledger.consume(grant.authorizationId, runId);
    let transport;
    const guarded = { async get(path, query, timeout, signal) {
      if (!PUBLIC_ENDPOINTS.has(path) || !Number.isFinite(timeout) || timeout <= 0) {
        throw new Error('PUBLIC_ENDPOINT_OR_TIMEOUT_FORBIDDEN');
      }
      if (!transport) {
        transport = await transportFactory();
        if (!transport || typeof transport.get !== 'function' || (offlineMock && transport.offlineMock !== true)) {
          throw new Error('ROUND_TRANSPORT_INVALID');
        }
      }
      return transport.get(path, query, timeout, signal);
    } };
    const adapter = createBoundedPublicRound({ transport: guarded, now, consumeAuthorization: async (id) => {
      if (id !== grant.authorizationId) throw new Error('ROUND_AUTHORITY_ID_MISMATCH');
      return consumed;
    }, sourceLabel: offlineMock ? 'SYNTHETIC_PUBLIC_REST' : 'BINANCE_USDM_PUBLIC_REST' });
    roundResult = await adapter.run({ authorizationId: grant.authorizationId, evaluatedAt,
      absoluteDeadlineAt: Math.min(grant.expiresAt, enable.expires_at), m30RequestLimit: 50,
      selectShortlist({ eligible }) {
        const eligibleSymbols = new Set(eligible.map((item) => item.symbol));
        return selectFivePairBudget({ tracked: Object.values(trackedPairs).filter((item) => eligibleSymbols.has(item.symbol)),
          discovered: eligible.map((item) => item.symbol), at: evaluatedAt, roundIndex });
      } });
    roundResult.runId = runId;
    roundResult.ledgerAudit = await ledger.audit();
    return roundResult;
  };
  const watch = createProfileWatch({ store, fixture, clock: now, collectCycle,
    sourceMode: offlineMock ? 'SIMULATED_PUBLIC_REST' : 'BINANCE_USDM_PUBLIC_REST' });
  const cycle = await watch.runCycle('MANUAL', now());
  if (!roundResult) return { status: cycle.status, requests: 0 };
  const state = await watch.getState(now());
  const status = state.lastRound.status;
  const sourceStatus = roundResult.history[0]?.status;
  const ledgerComplete = roundResult.ledgerAudit?.some((item) => item.authorizationId === roundResult.authorizationId
    && item.runId === runId && item.state === sourceStatus);
  const terminalState = ['SUCCESS_WITH_CANDIDATES', 'SUCCESS_NO_ELIGIBLE_CANDIDATES'].includes(status)
    && sourceStatus !== 'COLLECTION_FAILURE' && roundResult.cancellation !== 'INCONCLUSIVE' && ledgerComplete
    ? 'COMPLETED' : 'INCONCLUSIVE';
  const receipt = { schemaVersion: 1, runId, authorizationId: roundResult.authorizationId,
    closeAt, roundIndex: prior.cursor, status, terminalState,
    requests: roundResult.requests, cancellation: roundResult.cancellation,
    marketSnapshotId: roundResult.marketSnapshot?.snapshotId ?? null,
    scannerSnapshotId: roundResult.history[0]?.snapshotId ?? null,
    coverage: state.lastRound.coverage, profileState: state.rows.map((row) => ({ symbol: row.symbol,
      state: row.state, confirmations: row.confirmations, reasons: row.reasons })),
    ledgerAudit: roundResult.ledgerAudit, recordedAt: new Date(now()).toISOString() };
  const receiptPath = await persistReceipt(receiptDirectory, receipt);
  return { status, terminalState, receiptPath, receipt, cursor: state.cursor, requests: roundResult.requests };
}

export async function runThreeCloseProduction(runId) {
  // The accepted stage is root-owned and verified by the administrator before this entry point runs.
  const plan = JSON.parse(await readFile(STAGE_PLAN, 'utf8'));
  if (Object.keys(plan).length !== 2 || plan.schemaVersion !== 1) throw new Error('STAGE_PLAN_INVALID');
  return runThreeCloseCore({ firstClose: plan.firstClose, runId,
    stateDirectory: join(STATE_ROOT, 'store'), receiptDirectory: join(STATE_ROOT, 'receipts') });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 4 || process.argv[2] !== '--run-id') {
    process.stderr.write('usage: node three-close-public.mjs --run-id ID\n');
    process.exitCode = 64;
  } else {
    try {
      const result = await runThreeCloseProduction(process.argv[3]);
      process.stdout.write(`${JSON.stringify(result)}\n`);
      if (result.terminalState && result.terminalState !== 'COMPLETED') process.exitCode = 2;
    } catch (error) { process.stderr.write(`${String(error)}\n`); process.exitCode = 2; }
  }
}
