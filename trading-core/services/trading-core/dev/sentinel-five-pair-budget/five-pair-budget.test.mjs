import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createProfileWatch, ProfileWatchStore } from '../sentinel-profile-watch/profile-watch.mjs';
import { selectFivePairBudget, selectFromLongitudinalStore } from './five-pair-budget.mjs';

const at = Date.parse('2026-12-05T12:00:00.000Z');
const pair = (symbol, state = 'WATCH', ageMinutes = 0) => ({ symbol, state,
  lastObservedAt: new Date(at - ageMinutes * 60_000).toISOString(), votes: [] });

test('three tracked and two new, with the two most recent eligible tracked first', () => {
  const result = selectFivePairBudget({ tracked: [pair('AAUSDT', 'ELIGIBLE', 10), pair('BBUSDT', 'ELIGIBLE', 1),
    pair('CCUSDT', 'ELIGIBLE', 5), pair('DDUSDT'), pair('EEUSDT')],
  discovered: ['N3USDT', 'N1USDT', 'N2USDT'], at, roundIndex: 0 });
  assert.deepEqual(result.selectedTracked.slice(0, 2), ['BBUSDT', 'CCUSDT']);
  assert.equal(result.selectedTracked.length, 3);
  assert.deepEqual(result.selectedNew, ['N1USDT', 'N2USDT']);
  assert.equal(result.selected.length, 5);
  assert.equal(new Set(result.selected).size, 5);
  assert.ok(result.skipped.every((item) => item.rechecked === false && item.voteRecorded === false
    && item.publishedState === 'STALE'));
});

test('unused capacity refills across pools without exceeding five', () => {
  const trackedOnly = selectFivePairBudget({ tracked: Array.from({ length: 7 }, (_, i) => pair(`T${i}USDT`)),
    discovered: [], at, roundIndex: 0 });
  assert.equal(trackedOnly.selectedTracked.length, 5);
  assert.equal(trackedOnly.selectedNew.length, 0);
  const newHeavy = selectFivePairBudget({ tracked: [pair('T0USDT')],
    discovered: Array.from({ length: 7 }, (_, i) => `N${i}USDT`), at, roundIndex: 0 });
  assert.equal(newHeavy.selectedTracked.length, 1);
  assert.equal(newHeavy.selectedNew.length, 4);
  const empty = selectFivePairBudget({ tracked: [], discovered: [], at, roundIndex: 0 });
  assert.deepEqual(empty.selected, []);
});

test('stable tracked pool is rechecked within its explicit round bound despite eligible priority', () => {
  const tracked = Array.from({ length: 20 }, (_, i) => pair(`T${String(i).padStart(2, '0')}USDT`,
    i < 10 ? 'ELIGIBLE' : 'WATCH', i < 10 ? i : 0));
  const seen = new Set();
  for (let roundIndex = 0; roundIndex < tracked.length; roundIndex++) {
    const result = selectFivePairBudget({ tracked, discovered: ['NEW1USDT', 'NEW2USDT'], at, roundIndex });
    assert.equal(result.selectedTracked.length, 3);
    assert.equal(result.selectedNew.length, 2);
    assert.equal(result.trackedStablePoolRecheckBoundRounds, 20);
    result.selectedTracked.forEach((symbol) => seen.add(symbol));
  }
  assert.equal(seen.size, tracked.length);
});

test('expired eligibility loses priority and skipped entries never gain a fresh observation or vote', () => {
  const tracked = [pair('AAUSDT', 'ELIGIBLE', 1), pair('BBUSDT', 'ELIGIBLE', 31),
    pair('CCUSDT'), pair('DDUSDT'), pair('EEUSDT')];
  const first = selectFivePairBudget({ tracked, discovered: ['N1USDT', 'N2USDT'], at, roundIndex: 3 });
  const again = selectFivePairBudget({ tracked, discovered: ['N1USDT', 'N2USDT'], at, roundIndex: 3 });
  assert.deepEqual(again, first);
  assert.equal(first.selectedTracked[0], 'AAUSDT');
  assert.ok(first.skipped.some((item) => item.symbol === 'BBUSDT' && item.lastObservedAt === tracked[1].lastObservedAt));
  assert.equal(tracked[1].votes.length, 0);
  assert.equal(first.skipped.some((item) => item.publishedState === 'ELIGIBLE'), false);
});

test('a duplicate, invalid identity or invalid round is rejected', () => {
  assert.throws(() => selectFivePairBudget({ tracked: [pair('AAUSDT'), pair('AAUSDT')], discovered: [], at, roundIndex: 0 }),
    /BUDGET_DUPLICATE_TRACKED/);
  assert.throws(() => selectFivePairBudget({ tracked: [], discovered: ['BAD', 'BAD'], at, roundIndex: 0 }),
    /BUDGET_SYMBOL_INVALID/);
  assert.throws(() => selectFivePairBudget({ tracked: [], discovered: ['AAUSDT', 'AAUSDT'], at, roundIndex: 0 }),
    /BUDGET_DUPLICATE_DISCOVERY/);
  assert.throws(() => selectFivePairBudget({ tracked: [], discovered: [], at, roundIndex: -1 }),
    /BUDGET_INPUT_INVALID/);
});

test('the plan reads the existing longitudinal store cursor and pairs without mutating votes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sentinel-budget-'));
  try {
    const store = new ProfileWatchStore(root);
    await store.cycle(async (state) => {
      state.cursor = 2;
      state.profiles.M30.pairs = Object.fromEntries(['AAUSDT', 'BBUSDT', 'CCUSDT', 'DDUSDT'].map((symbol) =>
        [symbol, { ...pair(symbol), votes: [{ id: `M30:${symbol}:prior`, pass: true }] }]));
      return { changed: true, state };
    });
    const before = await store.read();
    const result = await selectFromLongitudinalStore({ store, discovered: ['N1USDT', 'N2USDT'], at });
    const after = await store.read();
    assert.equal(result.roundIndex, 2);
    assert.equal(result.selected.length, 5);
    assert.deepEqual(after, before);
    assert.equal(after.profiles.M30.pairs.AAUSDT.votes.length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('budgeted mock source feeds the existing watch cycle; skipped pairs gain no vote', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sentinel-budget-cycle-'));
  try {
    const store = new ProfileWatchStore(root);
    const closeAt = new Date(at).toISOString();
    const priorClose = new Date(at - 1_800_000).toISOString();
    const tracked = ['AAUSDT', 'BBUSDT', 'CCUSDT', 'DDUSDT'];
    const discovered = ['N1USDT', 'N2USDT', 'N3USDT'];
    await store.cycle(async (state) => {
      state.profiles.M30.pairs = Object.fromEntries(tracked.map((symbol) => [symbol, {
        ...pair(symbol, 'ELIGIBLE', 30), profileId: 'M30', everEligible: true,
        votes: [{ id: `M30:${symbol}:${priorClose}`, profileId: 'M30', symbol, closeAt: priorClose, pass: true }],
        confirmations: 1,
      }]));
      return { changed: true, state };
    });
    let budget;
    const sourceFactory = async ({ cutoff, plan }) => {
      budget = await selectFromLongitudinalStore({ store, discovered: plan.discover, at: cutoff });
      const selected = budget.selected;
      const source = {
        observationTime: (depth) => depth.E,
        getExchangeInfo: async () => ({ symbols: selected.map((symbol) => ({ symbol, baseAsset: symbol.slice(0, -4),
          quoteAsset: 'USDT', contractType: 'PERPETUAL', status: 'TRADING', filters: [] })) }),
        get24hTickers: async () => selected.map((symbol) => ({ symbol, quoteVolume: '50000', count: 1000,
          lastPrice: '100', highPrice: '105', lowPrice: '95' })),
        getBookTickers: async () => selected.map((symbol) => ({ symbol, bidPrice: '99.98', askPrice: '100.02',
          bidQty: '20', askQty: '20', time: cutoff - 1000 })),
        getKlines: async () => Array.from({ length: 12 }, (_, index) => {
          const openTime = cutoff - (12 - index) * 1_800_000;
          return { openTime, closeTime: openTime + 1_800_000 - 1, open: String(100 + index * 0.8),
            high: String(101 + index * 0.8), low: String(99 + index * 0.8), close: String(100 + index * 0.8),
            volume: '10', closed: true };
        }),
        getDepth: async () => ({ E: cutoff - 1000, bids: [['99.98', '20']], asks: [['100.02', '20']] }),
        getFundingInfo: async () => ({ lastFundingRate: '0.0001' }),
      };
      return { source, symbols: selected };
    };
    const fixture = { schemaVersion: 1, profileId: 'M30', cycles: [{ closeAt, discover: discovered }] };
    const watch = createProfileWatch({ store, fixture, sourceFactory });
    await watch.runCycle('MANUAL', at);
    const state = await store.read();
    assert.equal(budget.selected.length, 5);
    assert.equal(state.profiles.M30.lastRound.evaluatedCount, 5);
    for (const item of budget.skipped) {
      const pairState = state.profiles.M30.pairs[item.symbol];
      assert.equal(pairState.state, 'STALE');
      assert.equal(pairState.votes.some((vote) => vote.closeAt === closeAt), false);
      assert.deepEqual(pairState.reasons, ['data:not-collected']);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
