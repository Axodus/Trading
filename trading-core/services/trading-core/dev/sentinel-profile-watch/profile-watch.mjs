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
      if (state?.schemaVersion !== 1 || state?.source !== 'FIXED_SYNTHETIC'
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
  pair.votes = pair.votes.filter((vote) => Date.parse(vote.closeAt) > closeMs - 3 * M30_MS);
  const duplicate = pair.votes.some((vote) => vote.id === voteIdentity(profileId, row.symbol, closeAt));
  if (duplicate) return pair;
  const reasons = row.reasons ?? [];
  const unavailable = reasons.some((reason) => reason.startsWith('data:') || reason.startsWith('candles:'));
  const critical = reasons.some((reason) => reason.startsWith('liquidity:window-filter-failed')
    || reason.startsWith('book:spread-or-depth-filter-failed'));
  const pass = reasons.includes('volatility:persistent-closed-30m');
  const peak = reasons.includes('volatility:single-candle-concentration');
  pair.lastAttemptAt = closeAt;
  pair.reasons = reasons.filter((reason) => !reason.startsWith('rotation:'));
  pair.rank = row.rank ?? null;
  pair.lastMetrics = { volume1hUSDT: row.quoteVolumeByWindow?.['1h'] ?? null,
    volume4hUSDT: row.quoteVolumeByWindow?.['4h'] ?? null, spreadBps: row.spreadBps ?? null,
    depthUSDT: row.depthNotional ?? null, volatilityM30: row.volatility30m ?? null };
  if (unavailable) {
    pair.state = 'STALE';
    pair.change = 'DADOS_INSUFICIENTES';
    pair.freshness = 'UNAVAILABLE';
    pair.degradationStreak = 0;
    pair.reasons.push('watch:observation-unavailable');
  } else {
    pair.lastObservedAt = closeAt;
    pair.freshness = 'VALID';
    pair.votes.push({ id: voteIdentity(profileId, row.symbol, closeAt), profileId,
      symbol: row.symbol, closeAt, pass: pass && !critical });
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
  pair.votes = pair.votes.filter((vote) => Date.parse(vote.closeAt) > Date.parse(closeAt) - 3 * M30_MS);
  pair.state = 'STALE';
  pair.change = 'DADOS_INSUFICIENTES';
  pair.freshness = 'UNAVAILABLE';
  pair.degradationStreak = 0;
  pair.reasons = [reason];
  pair.lastAttemptAt = closeAt;
  pair.confirmations = pair.votes.filter((vote) => vote.pass).length;
  pair.updatedAt = now;
}

export function createProfileWatch({ store, fixture, clock = Date.now, evaluate = runOfflineSelection,
  sourceFactory = null } = {}) {
  if (!store || !fixture || !Array.isArray(fixture.cycles)) throw new Error('OFFLINE_PROFILE_WATCH_CONFIGURATION_REQUIRED');
  if (fixture.schemaVersion !== 1 || fixture.profileId !== M30_PROFILE || fixture.cycles.length > MAX_HISTORY) {
    throw new Error('OFFLINE_FIXTURE_INVALID');
  }
  let lastClose = -Infinity;
  for (const cycle of fixture.cycles) {
    if (!Number.isFinite(Date.parse(cycle.closeAt)) || !Array.isArray(cycle.discover)) throw new Error('OFFLINE_FIXTURE_INVALID');
    const close = Date.parse(cycle.closeAt);
    if (close <= lastClose || close % M30_MS !== 0) throw new Error('OFFLINE_FIXTURE_CLOSE_INVALID');
    lastClose = close;
    cycle.discover.forEach(assertSymbol);
  }
  const fixtureIdentity = fixture.identity ?? createHash('sha256').update(JSON.stringify(fixture)).digest('hex');

  function verifyFixture(state) {
    if (state.fixtureIdentity !== null && state.fixtureIdentity !== fixtureIdentity) throw new Error('FIXTURE_IDENTITY_MISMATCH');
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
      health: publishedHealth, rows, history: profile.history,
      newCandidates: profile.lastRound?.newCandidates ?? [], cursor: state.cursor };
  }

  async function runCycle(trigger = 'MANUAL', at = clock()) {
    return store.cycle(async (state) => {
      verifyFixture(state);
      const plan = fixture.cycles[state.cursor];
      if (!plan) return { changed: false, status: 'NO_NEW_OBSERVATION', state };
      const closeMs = Date.parse(plan.closeAt);
      if (trigger === 'SCHEDULE' && at < closeMs) return { changed: false, status: 'NOT_DUE', state };
      const profile = state.profiles.M30;
      if (profile.lastRound && closeMs <= Date.parse(profile.lastRound.closeAt)) {
        throw new Error('CLOSE_TIME_NOT_INCREASING');
      }
      const tracked = Object.keys(profile.pairs);
      const symbols = [...new Set([...plan.discover, ...tracked])].sort();
      if (symbols.length > MAX_PAIRS) throw new Error('TRACKED_PAIR_BUDGET_EXCEEDED');
      const result = await evaluate({ closeTimes: [closeMs], symbols,
        spikeSymbol: plan.spikeSymbol, illiquidSymbol: plan.illiquidSymbol,
        missingCandlesSymbol: plan.missingCandlesSymbol, collectionFailure: plan.collectionFailure,
        ...(sourceFactory ? { sourceFactory: (cutoff) => sourceFactory({ cutoff, symbols, plan, profileId: M30_PROFILE }),
          sourceLabel: 'INJECTED_OFFLINE_SOURCE' } : {}) });
      const observation = result.history[0];
      const now = new Date(at).toISOString();
      const before = new Set(tracked);
      const evaluated = new Set();
      if (observation?.status !== 'COLLECTION_FAILURE') {
        for (const row of observation?.rows ?? []) {
          evaluated.add(row.symbol);
          profile.pairs[row.symbol] = updatePair(profile.pairs[row.symbol], row, M30_PROFILE, plan.closeAt, now);
        }
      }
      for (const symbol of symbols) {
        if (evaluated.has(symbol)) continue;
        if (!profile.pairs[symbol]) profile.pairs[symbol] = { symbol, profileId: M30_PROFILE,
          discoveredAt: plan.closeAt, votes: [], everEligible: false, confirmations: 0, confirmationWindow: 3 };
        markUnavailable(profile.pairs[symbol], plan.closeAt,
          observation?.status === 'COLLECTION_FAILURE' ? 'collection:failure' : 'data:not-collected', now);
      }
      const newCandidates = [...new Set(plan.discover.filter((symbol) => !before.has(symbol)
        && profile.pairs[symbol]?.freshness === 'VALID'
        && profile.pairs[symbol]?.reasons?.includes('volatility:persistent-closed-30m')
        && !profile.pairs[symbol]?.reasons?.some((reason) => reason.startsWith('liquidity:window-filter-failed')
          || reason.startsWith('book:spread-or-depth-filter-failed'))))];
      profile.health = observation?.status === 'COLLECTION_FAILURE' ? 'COLLECTION_FAILURE'
        : (observation?.status === 'INSUFFICIENT_OR_STALE_DATA' || evaluated.size < symbols.length)
          ? 'PARTIAL_OR_STALE' : 'VALID_DATA';
      const publishedEligible = Object.values(profile.pairs).some((pair) => pair.state === 'ELIGIBLE');
      const insufficient = Object.values(profile.pairs).some((pair) => pair.state === 'STALE');
      const publishedStatus = observation?.status === 'COLLECTION_FAILURE' ? 'COLLECTION_FAILURE'
        : publishedEligible ? 'SUCCESS_WITH_CANDIDATES'
          : (profile.health === 'PARTIAL_OR_STALE' || insufficient) ? 'INSUFFICIENT_OR_STALE_DATA'
            : 'SUCCESS_NO_ELIGIBLE_CANDIDATES';
      profile.lastRound = { profileId: M30_PROFILE, closeAt: plan.closeAt, trigger,
        status: publishedStatus, sourceEvaluationStatus: observation?.status ?? 'COLLECTION_FAILURE',
        parameterRevision: result.parameterRevision,
        snapshotId: observation?.snapshotId ?? null, universeCount: symbols.length,
        evaluatedCount: observation?.coverage?.evaluatedCount ?? 0,
        newCandidates, finishedAt: now };
      profile.history.push({ ...profile.lastRound,
        changes: symbols.map((symbol) => ({ symbol, state: profile.pairs[symbol].state,
          change: profile.pairs[symbol].change, confirmations: profile.pairs[symbol].confirmations })) });
      profile.history = profile.history.slice(-MAX_HISTORY);
      state.fixtureIdentity = fixtureIdentity;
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
