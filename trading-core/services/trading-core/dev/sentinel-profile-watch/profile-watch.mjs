import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, realpath, rename, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { runOfflineSelection } from '../../scripts/asset-selection-offline.mjs';

export const M30_PROFILE = 'M30';
const M30_MS = 1_800_000;
const MAX_PAIRS = 1_000;
const MAX_STATE_BYTES = 2_000_000;
const MAX_HISTORY = 100;

function blankState() {
  return { schemaVersion: 1, source: 'FIXED_SYNTHETIC', fixtureIdentity: null, cursor: 0, profiles: { M30: { pairs: {},
    history: [], lastRound: null, health: 'NOT_OBSERVED' } } };
}

function assertSymbol(symbol) {
  if (typeof symbol !== 'string' || !/^[A-Z0-9]{2,20}USDT$/.test(symbol)) throw new Error('SYMBOL_INVALID');
}

export class ProfileWatchStore {
  constructor(directory) {
    if (typeof directory !== 'string' || !directory.startsWith('/')) throw new Error('STATE_ABSOLUTE_DIRECTORY_REQUIRED');
    this.directory = resolve(directory);
    this.statePath = join(this.directory, 'profile-watch-state.json');
    this.lockPath = join(this.directory, 'profile-watch-cycle.lock');
  }

  async initialize() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const info = await lstat(this.directory);
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid()
      || (info.mode & 0o777) !== 0o700 || await realpath(this.directory) !== this.directory) {
      throw new Error('STATE_DIRECTORY_NOT_PRIVATE');
    }
  }

  async read() {
    await this.initialize();
    let handle;
    try { handle = await open(this.statePath, constants.O_RDONLY | constants.O_NOFOLLOW); }
    catch (error) {
      if (error?.code === 'ENOENT') return blankState();
      throw error;
    }
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o600
        || info.size > MAX_STATE_BYTES || info.nlink !== 1) throw new Error('STATE_FILE_INVALID');
      const state = JSON.parse(await handle.readFile('utf8'));
      if (state?.schemaVersion !== 1 || !['FIXED_SYNTHETIC', 'SIMULATED_PUBLIC_REST', 'BINANCE_USDM_PUBLIC_REST'].includes(state?.source)
        || !state.profiles?.M30 || !Number.isSafeInteger(state.cursor) || state.cursor < 0
        || !state.profiles.M30.pairs || Array.isArray(state.profiles.M30.pairs)
        || typeof state.profiles.M30.pairs !== 'object'
        || Object.keys(state.profiles.M30.pairs).length > MAX_PAIRS
        || !Array.isArray(state.profiles.M30.history)) throw new Error('STATE_SCHEMA_INVALID');
      return state;
    } finally { await handle.close(); }
  }

  async cycle(operation) {
    await this.initialize();
    let lock;
    try { lock = await open(this.lockPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); }
    catch (error) {
      if (error?.code === 'EEXIST') throw new Error('CYCLE_ALREADY_RUNNING_OR_UNRECOVERED');
      throw error;
    }
    let temporary;
    try {
      await lock.writeFile(`${process.pid}\n`);
      await lock.sync();
      const current = await this.read();
      const result = await operation(current);
      if (!result.changed) return result;
      const data = Buffer.from(`${JSON.stringify(result.state, null, 2)}\n`);
      if (data.length > MAX_STATE_BYTES) throw new Error('STATE_BUDGET_EXCEEDED');
      temporary = join(this.directory, `.profile-watch-${process.pid}-${Date.now()}-${createHash('sha256').update(data).digest('hex').slice(0, 12)}.tmp`);
      const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { await file.writeFile(data); await file.sync(); } finally { await file.close(); }
      await rename(temporary, this.statePath);
      temporary = null;
      const directory = await open(this.directory, constants.O_RDONLY | constants.O_DIRECTORY);
      try { await directory.sync(); } finally { await directory.close(); }
      return result;
    } finally {
      if (temporary) await unlink(temporary).catch(() => {});
      await lock.close();
      await unlink(this.lockPath);
    }
  }
}

function voteIdentity(profileId, symbol, closeAt) {
  return `${profileId}:${symbol}:${closeAt}`;
}

function updatePair(previous, row, profileId, closeAt, now) {
  const pair = previous ?? { symbol: row.symbol, profileId, discoveredAt: closeAt,
    votes: [], state: 'WATCH', everEligible: false, degradationStreak: 0 };
  const priorState = pair.state;
  const closeMs = Date.parse(closeAt);
  if (pair.lastCycleAt && Date.parse(pair.lastCycleAt) >= closeMs) return pair;
  const duplicate = pair.votes.some((vote) => vote.id === voteIdentity(profileId, row.symbol, closeAt));
  if (duplicate) return pair;
  const reasons = row.reasons ?? [];
  const unavailable = reasons.some((reason) => reason.startsWith('data:') || reason.startsWith('candles:'));
  const critical = reasons.some((reason) => reason.startsWith('liquidity:window-filter-failed')
    || reason.startsWith('book:spread-or-depth-filter-failed'));
  const pass = reasons.includes('volatility:persistent-closed-30m');
  const peak = reasons.includes('volatility:single-candle-concentration');
  const closedCandleValid = row.closedCandleCloseTime === closeMs - 1;
  const evidenceInvalid = unavailable || !closedCandleValid || !(critical || pass || peak);
  pair.lastCycleAt = closeAt;
  pair.lastProcessedObservationId = voteIdentity(profileId, row.symbol, closeAt);
  pair.lastAttemptAt = closeAt;
  pair.reasons = reasons.filter((reason) => !reason.startsWith('rotation:'));
  pair.rank = row.rank ?? null;
  pair.lastMetrics = { volume1hUSDT: row.quoteVolumeByWindow?.['1h'] ?? null,
    volume4hUSDT: row.quoteVolumeByWindow?.['4h'] ?? null, spreadBps: row.spreadBps ?? null,
    depthUSDT: row.depthNotional ?? null, volatilityM30: row.volatility30m ?? null };
  if (evidenceInvalid) {
    pair.state = 'STALE';
    pair.change = 'DADOS_INSUFICIENTES';
    pair.freshness = 'UNAVAILABLE';
    pair.degradationStreak = 0;
    pair.reasons.push(unavailable ? 'watch:observation-unavailable'
      : !closedCandleValid ? 'candles:noncanonical-close' : 'watch:evidence-invalid');
  } else {
    pair.votes = pair.votes.filter((vote) => Date.parse(vote.closeAt) > closeMs - 3 * M30_MS);
    pair.lastClosedCandleCloseTime = row.closedCandleCloseTime;
    pair.lastObservedAt = closeAt;
    pair.freshness = 'VALID';
    pair.votes.push({ id: voteIdentity(profileId, row.symbol, closeAt), profileId,
      symbol: row.symbol, closeAt, closedCandleCloseTime: row.closedCandleCloseTime,
      pass: pass && !critical });
    if (critical) {
      pair.votes = pair.votes.slice(-1);
      pair.state = pair.everEligible ? 'SUSPENDED' : 'EXCLUDED';
      pair.degradationStreak = 0;
      pair.change = pair.everEligible ? 'SUSPENSO' : 'EXCLUIDO';
      pair.reasons.push('watch:critical-filter-suspension');
    } else if (peak) {
      pair.degradationStreak += 1;
      pair.state = pair.everEligible && priorState === 'ELIGIBLE' && pair.degradationStreak < 2 ? 'ELIGIBLE' : 'WATCH';
      pair.change = pair.state === 'ELIGIBLE' ? 'FICOU_CONDICIONAL' : priorState === 'ELIGIBLE' ? 'SAIU' : 'EM_OBSERVACAO';
      pair.reasons.push(pair.state === 'ELIGIBLE' ? 'watch:conditional-retention'
        : priorState === 'ELIGIBLE' ? 'watch:consecutive-degradation-exit' : 'watch:isolated-spike');
    } else {
      pair.degradationStreak = 0;
      const confirmations = pair.votes.filter((vote) => vote.pass).length;
      pair.state = confirmations >= 2 ? 'ELIGIBLE' : 'WATCH';
      pair.change = pair.state === 'ELIGIBLE' ? priorState === 'ELIGIBLE' ? 'FICOU' : 'ENTROU'
        : priorState === 'ELIGIBLE' ? 'SAIU' : 'EM_OBSERVACAO';
      if (pair.state === 'ELIGIBLE') pair.everEligible = true;
      pair.reasons.push(pair.state === 'ELIGIBLE' ? 'watch:two-of-three-confirmed' : 'watch:awaiting-confirmation');
    }
  }
  pair.confirmations = pair.votes.filter((vote) => vote.pass).length;
  pair.confirmationWindow = 3;
  pair.updatedAt = now;
  return pair;
}

function markUnavailable(pair, closeAt, reason, now) {
  if (pair.lastCycleAt && Date.parse(pair.lastCycleAt) >= Date.parse(closeAt)) return;
  pair.state = 'STALE';
  pair.change = 'DADOS_INSUFICIENTES';
  pair.freshness = 'UNAVAILABLE';
  pair.degradationStreak = 0;
  pair.reasons = [reason];
  pair.lastCycleAt = closeAt;
  pair.lastProcessedObservationId = voteIdentity(pair.profileId, pair.symbol, closeAt);
  pair.confirmations = pair.votes.filter((vote) => vote.pass).length;
  pair.updatedAt = now;
}

export function createProfileWatch({ store, fixture, clock = Date.now, evaluate = runOfflineSelection,
  sourceFactory = null, collectCycle = null, sourceMode: requestedSourceMode = null } = {}) {
  if (!store || !fixture || !Array.isArray(fixture.cycles)) throw new Error('OFFLINE_PROFILE_WATCH_CONFIGURATION_REQUIRED');
  if (sourceFactory && collectCycle) throw new Error('MULTIPLE_SOURCE_PATHS_NOT_ALLOWED');
  if (fixture.schemaVersion !== 1 || fixture.profileId !== M30_PROFILE || fixture.cycles.length > MAX_HISTORY) {
    throw new Error('OFFLINE_FIXTURE_INVALID');
  }
  let lastClose = -Infinity;
  for (const cycle of fixture.cycles) {
    if (!Number.isFinite(Date.parse(cycle.closeAt)) || !Array.isArray(cycle.discover)) throw new Error('OFFLINE_FIXTURE_INVALID');
    const close = Date.parse(cycle.closeAt);
    if (close <= lastClose || close % M30_MS !== 0 || cycle.closeAt !== new Date(close).toISOString()) {
      throw new Error('OFFLINE_FIXTURE_CLOSE_INVALID');
    }
    lastClose = close;
    cycle.discover.forEach(assertSymbol);
  }
  const fixtureIdentity = fixture.identity ?? createHash('sha256').update(JSON.stringify(fixture)).digest('hex');
  const sourceMode = requestedSourceMode ?? (collectCycle ? 'SIMULATED_PUBLIC_REST' : 'FIXED_SYNTHETIC');
  if (!['FIXED_SYNTHETIC', 'SIMULATED_PUBLIC_REST', 'BINANCE_USDM_PUBLIC_REST'].includes(sourceMode)
    || (sourceMode === 'BINANCE_USDM_PUBLIC_REST' && !collectCycle)) throw new Error('SOURCE_MODE_INVALID');

  function verifyFixture(state) {
    if (state.fixtureIdentity !== null && state.fixtureIdentity !== fixtureIdentity) throw new Error('FIXTURE_IDENTITY_MISMATCH');
    if (state.cursor > 0 && state.source !== sourceMode) throw new Error('SOURCE_MODE_MISMATCH');
  }

  async function getState(now = clock()) {
    const state = await store.read();
    verifyFixture(state);
    const profile = state.profiles.M30;
    const next = fixture.cycles[state.cursor] ?? null;
    const rows = Object.values(profile.pairs).map((pair) => ({ ...pair,
      historicalState: pair.state,
      state: pair.state === 'ELIGIBLE' && pair.lastObservedAt
        && now - Date.parse(pair.lastObservedAt) > M30_MS ? 'STALE' : pair.state,
      observationAgeMs: pair.lastObservedAt ? Math.max(0, now - Date.parse(pair.lastObservedAt)) : null }))
      .sort((a, b) => Number(b.state === 'ELIGIBLE') - Number(a.state === 'ELIGIBLE')
        || (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER)
        || a.symbol.localeCompare(b.symbol));
    const publishedHealth = rows.some((row) => row.historicalState === 'ELIGIBLE' && row.state === 'STALE')
      ? 'HISTORICAL_OBSERVATION_EXPIRED' : profile.health;
    return { schemaVersion: 1, source: state.source, fixtureIdentity, profileId: M30_PROFILE,
      asOfAt: new Date(now).toISOString(), operationallyActionable: false,
      parameterRevision: profile.lastRound?.parameterRevision ?? null,
      lastRound: profile.lastRound, nextRoundAt: next?.closeAt ?? null,
      health: publishedHealth, haltReason: state.haltReason ?? null, rows, history: profile.history,
      newCandidates: profile.lastRound?.newCandidates ?? [], cursor: state.cursor };
  }

  async function runCycle(trigger = 'MANUAL', at = clock()) {
    return store.cycle(async (state) => {
      verifyFixture(state);
      if (state.haltReason) throw new Error('WATCH_PROGRESS_HALTED');
      const plan = fixture.cycles[state.cursor];
      if (!plan) return { changed: false, status: 'NO_NEW_OBSERVATION', state };
      const closeMs = Date.parse(plan.closeAt);
      if (at < closeMs) return { changed: false, status: 'NOT_DUE', state };
      const profile = state.profiles.M30;
      if (profile.lastRound && closeMs <= Date.parse(profile.lastRound.closeAt)) {
        throw new Error('CLOSE_TIME_NOT_INCREASING');
      }
      const tracked = Object.keys(profile.pairs);
      const fixtureSymbols = [...new Set([...plan.discover, ...tracked])].sort();
      if (fixtureSymbols.length > MAX_PAIRS) throw new Error('TRACKED_PAIR_BUDGET_EXCEEDED');
      const result = collectCycle
        ? await collectCycle({ evaluatedAt: closeMs, trackedPairs: structuredClone(profile.pairs),
          roundIndex: state.cursor, profileId: M30_PROFILE, plan: structuredClone(plan) })
        : await evaluate({ closeTimes: [closeMs], symbols: fixtureSymbols,
          spikeSymbol: plan.spikeSymbol, illiquidSymbol: plan.illiquidSymbol,
          missingCandlesSymbol: plan.missingCandlesSymbol, collectionFailure: plan.collectionFailure,
          ...(sourceFactory ? { sourceFactory: (cutoff) => sourceFactory({ cutoff, symbols: fixtureSymbols, plan, profileId: M30_PROFILE }),
            sourceLabel: 'INJECTED_OFFLINE_SOURCE' } : {}) });
      const discovered = collectCycle ? result.discoveredSymbols ?? [] : plan.discover;
      if (!Array.isArray(discovered)) throw new Error('DISCOVERY_EVIDENCE_INVALID');
      discovered.forEach(assertSymbol);
      // Base discovery is coverage evidence; only detailed observations become new tracked pairs.
      const selected = collectCycle ? result.allocation?.selected ?? [] : discovered;
      if (collectCycle && (!Array.isArray(selected) || selected.some((symbol) => !discovered.includes(symbol)))) {
        throw new Error('DISCOVERY_ALLOCATION_INVALID');
      }
      const collectionFailed = !result.history?.[0] || ['COLLECTION_FAILURE', 'CANCELLATION_INCONCLUSIVE']
        .includes(result.history[0].status);
      const symbols = [...new Set([...(collectionFailed && collectCycle ? [] : selected), ...tracked])].sort();
      if (symbols.length > MAX_PAIRS) throw new Error('TRACKED_PAIR_BUDGET_EXCEEDED');
      const observation = result.history[0];
      if (observation?.rows?.length && observation.candleCutoffAt !== plan.closeAt) {
        throw new Error('CANDLE_CUTOFF_IDENTITY_MISMATCH');
      }
      const now = new Date(at).toISOString();
      const before = new Set(tracked);
      const evaluated = new Set();
      const failed = !observation || observation.status === 'COLLECTION_FAILURE'
        || observation.status === 'CANCELLATION_INCONCLUSIVE';
      if (!failed) {
        for (const row of observation?.rows ?? []) {
          if (!symbols.includes(row.symbol) || evaluated.has(row.symbol)) throw new Error('EVALUATION_IDENTITY_INVALID');
          evaluated.add(row.symbol);
          profile.pairs[row.symbol] = updatePair(profile.pairs[row.symbol], row, M30_PROFILE, plan.closeAt, now);
        }
      }
      const skipped = new Map((result.allocation?.skipped ?? []).map((item) => [item.symbol, item]));
      if (result.allocation && (skipped.size !== result.allocation.skipped.length
        || [...skipped.values()].some((item) => !discovered.includes(item.symbol)
          || result.allocation.selected.includes(item.symbol)
          || item.reason !== 'BUDGET_NOT_REEVALUATED'))) {
        throw new Error('BUDGET_EVIDENCE_INVALID');
      }
      for (const symbol of symbols) {
        if (evaluated.has(symbol)) continue;
        if (!profile.pairs[symbol]) profile.pairs[symbol] = { symbol, profileId: M30_PROFILE,
          discoveredAt: plan.closeAt, votes: [], everEligible: false, confirmations: 0, confirmationWindow: 3 };
        markUnavailable(profile.pairs[symbol], plan.closeAt,
          failed ? observation?.status === 'CANCELLATION_INCONCLUSIVE'
            ? 'collection:cancellation-inconclusive' : 'collection:failure'
            : skipped.has(symbol) ? 'budget:not-reevaluated' : 'data:not-collected', now);
      }
      const newCandidates = [...new Set(discovered.filter((symbol) => !before.has(symbol)
        && profile.pairs[symbol]?.freshness === 'VALID'
        && profile.pairs[symbol]?.reasons?.includes('volatility:persistent-closed-30m')
        && !profile.pairs[symbol]?.reasons?.some((reason) => reason.startsWith('liquidity:window-filter-failed')
          || reason.startsWith('book:spread-or-depth-filter-failed'))))];
      profile.health = failed ? observation?.status === 'CANCELLATION_INCONCLUSIVE'
        ? 'CANCELLATION_INCONCLUSIVE' : 'COLLECTION_FAILURE'
        : (observation?.status === 'INSUFFICIENT_OR_STALE_DATA' || evaluated.size < symbols.length)
          ? 'PARTIAL_OR_STALE' : 'VALID_DATA';
      const publishedEligible = Object.values(profile.pairs).some((pair) => pair.state === 'ELIGIBLE');
      const insufficient = Object.values(profile.pairs).some((pair) => pair.state === 'STALE');
      const publishedStatus = failed ? observation?.status === 'CANCELLATION_INCONCLUSIVE'
        ? 'CANCELLATION_INCONCLUSIVE' : 'COLLECTION_FAILURE'
        : publishedEligible ? 'SUCCESS_WITH_CANDIDATES'
          : (profile.health === 'PARTIAL_OR_STALE' || insufficient) ? 'INSUFFICIENT_OR_STALE_DATA'
            : 'SUCCESS_NO_ELIGIBLE_CANDIDATES';
      const excluded = (observation?.rows ?? []).filter((row) => row.reasons?.some((reason) =>
        reason.startsWith('liquidity:window-filter-failed') || reason.startsWith('book:spread-or-depth-filter-failed')))
        .map((row) => ({ symbol: row.symbol, reasons: row.reasons.filter((reason) =>
          reason.startsWith('liquidity:') || reason.startsWith('book:')) }));
      const baseExcluded = (result.marketSnapshot?.instruments ?? []).filter((item) =>
        item.detail?.reason === 'BASE_MARKET_FILTER').map((item) => ({ symbol: item.instrument.symbol,
          reason: 'BASE_MARKET_FILTER' }));
      const unavailable = symbols.filter((symbol) => profile.pairs[symbol].state === 'STALE'
        && !skipped.has(symbol)).map((symbol) => ({ symbol, reasons: profile.pairs[symbol].reasons }));
      const coverage = { evaluated: [...evaluated].sort(), skipped: [...skipped.values()],
        unavailable, excluded, baseExcluded };
      profile.lastRound = { profileId: M30_PROFILE, closeAt: plan.closeAt, trigger,
        runId: result.runId ?? null, authorizationId: result.authorizationId ?? null,
        status: publishedStatus, sourceEvaluationStatus: observation?.status ?? 'COLLECTION_FAILURE',
        parameterRevision: result.parameterRevision,
        snapshotId: observation?.snapshotId ?? null, marketSnapshotId: result.marketSnapshot?.snapshotId ?? null,
        acquisitionPolicyRevision: result.allocation?.policyRevision ?? null,
        universeCount: collectCycle ? new Set([...discovered, ...tracked]).size : symbols.length, coverage,
        evaluatedCount: observation?.coverage?.evaluatedCount ?? 0,
        newCandidates, finishedAt: now };
      const { coverage: detailedCoverage, ...roundSummary } = profile.lastRound;
      profile.history.push({ ...roundSummary, coverage: detailedCoverage,
        changes: [...evaluated].map((symbol) => ({ symbol, state: profile.pairs[symbol].state,
          change: profile.pairs[symbol].change, confirmations: profile.pairs[symbol].confirmations })) });
      profile.history = profile.history.slice(-MAX_HISTORY);
      // Retain exact per-round reasons while respecting the fixed private state-file budget.
      while (profile.history.length > 1 && Buffer.byteLength(JSON.stringify(state)) > MAX_STATE_BYTES) {
        profile.history.shift();
      }
      if (observation?.status === 'CANCELLATION_INCONCLUSIVE' || result.cancellation === 'INCONCLUSIVE') {
        state.haltReason = 'CANCELLATION_INCONCLUSIVE';
      }
      state.fixtureIdentity = fixtureIdentity;
      state.source = sourceMode;
      state.cursor += 1;
      return { changed: true, status: profile.lastRound.status, state };
    });
  }

  return { getState, runCycle, tick: (at = clock()) => runCycle('SCHEDULE', at) };
}

export async function loadFixture(path) {
  const data = await readFile(path, 'utf8');
  if (data.length > 100_000) throw new Error('FIXTURE_TOO_LARGE');
  const fixture = JSON.parse(data);
  fixture.identity = createHash('sha256').update(data).digest('hex');
  return fixture;
}
