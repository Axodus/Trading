import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProfileWatch, ProfileWatchStore } from './profile-watch.mjs';
import { createBoundedOfflineCycle } from './bounded-offline-cycle.mjs';
import { createBoundedPublicRound } from '../../scripts/asset-selection-public-adapter.mjs';

const closes = [0, 1, 2].map((index) => Date.parse('2026-12-05T12:00:00.000Z') + index * 1_800_000);
const symbolsByRound = [
  ['AAUSDT', 'BBUSDT'],
  ['AAUSDT', 'BBUSDT', 'CCUSDT', 'DDUSDT'],
  ['AAUSDT', 'BBUSDT', 'CCUSDT', 'DDUSDT', 'EEUSDT', 'FFUSDT', 'GGUSDT'],
];
const response = (body) => ({ status: 200, json: async () => body, text: async () => JSON.stringify(body),
  headers: { get: () => null } });

function simulatedTransport(evaluatedAt, evidence) {
  const index = closes.indexOf(evaluatedAt);
  if (index < 0) throw new Error('UNEXPECTED_CLOSE');
  const symbols = symbolsByRound[index];
  let active = 0;
  return { offlineMock: true, async get(path, query, timeoutMs, signal) {
    assert.equal(signal.aborted, false);
    assert.ok(timeoutMs > 0 && timeoutMs <= 600_000);
    active += 1;
    evidence.maximumActive = Math.max(evidence.maximumActive, active);
    evidence.calls.push({ index, path, query });
    try {
      await Promise.resolve();
      if (path.endsWith('/exchangeInfo')) return response({ symbols: [...symbols.map((symbol) => ({
        symbol, baseAsset: symbol.slice(0, -4), quoteAsset: 'USDT', contractType: 'PERPETUAL',
        status: 'TRADING', filters: [],
      })), { symbol: 'ZZUSDT', baseAsset: 'ZZ', quoteAsset: 'USDT', contractType: 'PERPETUAL',
        status: 'BREAK', filters: [] }] });
      if (path.endsWith('/ticker/24hr')) return response(symbols.map((symbol, rank) => ({
        symbol, quoteVolume: String(50_000 - rank * 100), count: 1000,
        lastPrice: '100', highPrice: '105', lowPrice: '95',
      })));
      if (path.endsWith('/ticker/bookTicker')) return response(symbols.map((symbol) => ({
        symbol, bidPrice: '99.98', askPrice: '100.02', bidQty: '20', askQty: '20', time: evaluatedAt - 1000,
      })));
      if (path.endsWith('/depth')) return response({ lastUpdateId: 1,
        ...(index === 1 && query.symbol === 'CCUSDT' ? {} : { E: index === 1 && query.symbol === 'BBUSDT'
          ? evaluatedAt - 120_000 : evaluatedAt - 1000 }),
        bids: [['99.98', '20']], asks: [['100.02', '20']] });
      if (path.endsWith('/premiumIndex')) return response({ symbol: query.symbol, lastFundingRate: '0.0001' });
      if (path.endsWith('/klines')) {
        if (index === 1 && query.symbol === 'DDUSDT') return response([]);
        const duration = query.interval === '30m' ? 1_800_000 : 60_000;
        const count = Number(query.limit);
        return response(Array.from({ length: count }, (_, candle) => {
          const openTime = evaluatedAt - (count - candle) * duration;
          return [openTime, String(100 + candle * 0.2), String(101 + candle * 0.2),
            String(99 + candle * 0.2), String(100 + candle * 0.2), '10', openTime + duration - 1];
        }));
      }
      throw new Error(`UNEXPECTED_MOCK_PATH:${path}`);
    } finally { active -= 1; }
  } };
}

test('three simulated closes traverse bounded adapter and one durable profile store without duplicate votes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sentinel-integrated-'));
  try {
    const store = new ProfileWatchStore(root);
    const consumed = new Set();
    const evidence = { calls: [], maximumActive: 0, allocations: [] };
    const rounds = [];
    let activeClock = closes[0];
    const boundedCollect = createBoundedOfflineCycle({
      transportFactory: ({ evaluatedAt, roundIndex }) => {
        assert.equal(consumed.has(`simulated-grant-${roundIndex}`), true);
        return simulatedTransport(evaluatedAt, evidence);
      },
      consumeAuthorization: async (id) => {
        if (consumed.has(id)) throw new Error('SIMULATED_C06_REUSE');
        consumed.add(id);
      },
      authorizationIdForCycle: ({ evaluatedAt, roundIndex }) => {
        activeClock = evaluatedAt;
        return `simulated-grant-${roundIndex}`;
      },
      now: () => activeClock,
    });
    const collectCycle = async (input) => {
      const result = await boundedCollect(input);
      rounds.push(result);
      return result;
    };
    const fixture = { schemaVersion: 1, profileId: 'M30', cycles: closes.map((close) => ({
      closeAt: new Date(close).toISOString(), discover: [],
    })) };
    let watch = createProfileWatch({ store, fixture, collectCycle });
    await watch.runCycle('MANUAL', closes[0]);
    let state = await store.read();
    assert.equal(state.source, 'SIMULATED_PUBLIC_REST');
    assert.equal(state.profiles.M30.pairs.AAUSDT.confirmations, 1);
    assert.equal(state.profiles.M30.pairs.AAUSDT.lastProcessedObservationId,
      `M30:AAUSDT:${new Date(closes[0]).toISOString()}`);
    assert.equal(state.profiles.M30.pairs.AAUSDT.state, 'WATCH');
    assert.equal(state.profiles.M30.lastRound.marketSnapshotId.startsWith('market:sha256:'), true);
    assert.deepEqual(state.profiles.M30.lastRound.coverage.baseExcluded,
      [{ symbol: 'ZZUSDT', reason: 'BASE_MARKET_FILTER' }]);

    watch = createProfileWatch({ store: new ProfileWatchStore(root), fixture, collectCycle });
    await watch.tick(closes[1]);
    state = await store.read();
    assert.equal(state.profiles.M30.pairs.AAUSDT.state, 'ELIGIBLE');
    assert.equal(state.profiles.M30.pairs.AAUSDT.confirmations, 2);
    assert.equal(state.profiles.M30.pairs.BBUSDT.state, 'STALE');
    assert.equal(state.profiles.M30.pairs.BBUSDT.votes.length, 1);
    assert.equal(state.profiles.M30.pairs.CCUSDT.votes.length, 0);
    assert.equal(state.profiles.M30.pairs.DDUSDT.votes.length, 0);
    assert.equal((await watch.runCycle('MANUAL', closes[1])).status, 'NOT_DUE');
    assert.equal((await store.read()).cursor, 2);
    assert.equal(rounds.length, 2);

    watch = createProfileWatch({ store: new ProfileWatchStore(root), fixture, collectCycle });
    await watch.runCycle('MANUAL', closes[2]);
    state = await store.read();
    const profile = state.profiles.M30;
    assert.equal(profile.pairs.AAUSDT.state, 'ELIGIBLE');
    assert.equal(profile.pairs.AAUSDT.confirmations, 3);
    assert.equal(new Set(profile.pairs.AAUSDT.votes.map((vote) => vote.id)).size, 3);
    assert.equal(profile.pairs.BBUSDT.state, 'STALE');
    assert.equal(profile.pairs.BBUSDT.votes.length, 1);
    assert.equal(profile.pairs.BBUSDT.lastObservedAt, new Date(closes[0]).toISOString());
    assert.equal(profile.pairs.BBUSDT.reasons[0], 'budget:not-reevaluated');
    assert.equal(profile.lastRound.coverage.skipped.some((item) => item.symbol === 'BBUSDT'
      && item.voteRecorded === false), true);
    assert.equal(profile.lastRound.coverage.skipped.some((item) => item.symbol === 'EEUSDT'), true);
    assert.equal(Object.hasOwn(profile.pairs, 'EEUSDT'), false);
    assert.equal(profile.lastRound.universeCount, 7);
    assert.equal(profile.history[2].coverage.skipped.some((item) => item.symbol === 'EEUSDT'
      && item.reason === 'BUDGET_NOT_REEVALUATED'), true);
    assert.equal(profile.history[1].coverage.unavailable.some((item) => item.symbol === 'BBUSDT'), true);
    assert.equal(profile.lastRound.coverage.evaluated.length, 5);
    assert.equal(profile.lastRound.coverage.baseExcluded.length, 1);
    assert.equal(profile.lastRound.newCandidates.some((symbol) => profile.pairs[symbol].state === 'ELIGIBLE'), false);
    assert.equal(consumed.size, 3);
    assert.equal(evidence.maximumActive, 1);
    assert.ok([0, 1, 2].every((index) => evidence.calls.filter((call) => call.index === index).length <= 30));
    assert.equal(rounds[2].requests, 30);
    assert.equal(rounds[2].deadlineAt - rounds[2].startedAt, 600_000);
    assert.equal(rounds[2].marketSnapshot.instruments.length, 8);
    assert.equal(Object.hasOwn(rounds[2].marketSnapshot, 'profileId'), false);
    assert.ok(evidence.calls.filter((call) => call.path.endsWith('/klines') && call.query.interval === '30m')
      .every((call) => Number(call.query.limit) <= 50));
    assert.equal((await watch.tick(closes[2])).status, 'NO_NEW_OBSERVATION');
    assert.equal((await store.read()).cursor, 3);
    assert.deepEqual(await store.read(), state);
    assert.equal(rounds.length, 3);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('adapter rejects a six-pair allocation after the two base calls and before detail', async () => {
  const evidence = { calls: [], maximumActive: 0 };
  const transport = simulatedTransport(closes[2], evidence);
  const round = createBoundedPublicRound({ transport, consumeAuthorization: async () => {},
    now: () => closes[2], sourceLabel: 'SYNTHETIC_PUBLIC_REST' });
  const result = await round.run({ authorizationId: 'simulated-invalid-allocation', evaluatedAt: closes[2],
    selectShortlist: () => ({ policyRevision: 'invalid-six', selected: symbolsByRound[2].slice(0, 6) }) });
  assert.equal(result.history[0].status, 'COLLECTION_FAILURE');
  assert.match(result.history[0].error, /PUBLIC_ALLOCATION_INVALID/);
  assert.deepEqual(evidence.calls.map((call) => call.path), ['/fapi/v1/exchangeInfo', '/fapi/v1/ticker/24hr']);
});

test('unconfirmed cancellation halts the durable watch and cannot be replayed into a vote', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sentinel-halted-'));
  try {
    const store = new ProfileWatchStore(root);
    const fixture = { schemaVersion: 1, profileId: 'M30', cycles: closes.slice(0, 2).map((close) => ({
      closeAt: new Date(close).toISOString(), discover: [],
    })) };
    const watch = createProfileWatch({ store, fixture, collectCycle: async () => ({
      history: [{ status: 'CANCELLATION_INCONCLUSIVE', rows: [] }], cancellation: 'INCONCLUSIVE',
      discoveredSymbols: ['AAUSDT'], parameterRevision: 'pilot-m30-offline-fixture-v2',
    }) });
    await watch.runCycle('MANUAL', closes[0]);
    const first = await store.read();
    assert.equal(first.haltReason, 'CANCELLATION_INCONCLUSIVE');
    assert.equal(Object.hasOwn(first.profiles.M30.pairs, 'AAUSDT'), false);
    assert.equal(first.profiles.M30.lastRound.status, 'CANCELLATION_INCONCLUSIVE');
    await assert.rejects(watch.tick(closes[1]), /WATCH_PROGRESS_HALTED/);
    assert.deepEqual(await store.read(), first);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a mismatched candle cutoff cannot commit an observation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sentinel-cutoff-'));
  try {
    const store = new ProfileWatchStore(root);
    const fixture = { schemaVersion: 1, profileId: 'M30', cycles: [{ closeAt: new Date(closes[0]).toISOString(), discover: [] }] };
    const watch = createProfileWatch({ store, fixture, collectCycle: async () => ({
      history: [{ candleCutoffAt: new Date(closes[0] + 1_800_000).toISOString(),
        status: 'SUCCESS_WITH_CANDIDATES', rows: [{ symbol: 'AAUSDT', reasons: ['volatility:persistent-closed-30m'] }] }],
      discoveredSymbols: ['AAUSDT'], parameterRevision: 'pilot-m30-offline-fixture-v2',
    }) });
    await assert.rejects(watch.runCycle('MANUAL', closes[0]), /CANDLE_CUTOFF_IDENTITY_MISMATCH/);
    assert.equal((await store.read()).cursor, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});
