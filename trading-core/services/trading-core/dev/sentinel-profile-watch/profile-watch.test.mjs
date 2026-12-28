import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createProfileWatch, loadFixture, ProfileWatchStore } from './profile-watch.mjs';
import { startProfileWatchServer } from './server.mjs';
import { BinanceUsdMFuturesPublicClient } from '../../../../../dist-test/trading-core/services/trading-core/src/market-data/binance/BinanceUsdMFuturesPublicClient.js';

const fixturePath = fileURLToPath(new URL('./fixture.json', import.meta.url));
const closeAt = (fixture, index) => Date.parse(fixture.cycles[index].closeAt);

async function workspace(callback) {
  const root = await mkdtemp(join(tmpdir(), 'sentinel-profile-watch-'));
  try { return await callback(root); } finally { await rm(root, { recursive: true, force: true }); }
}

test('three distinct observations discover, watch, admit, and retain without duplicate votes', async () => workspace(async (root) => {
  const fixture = await loadFixture(fixturePath);
  const watch = createProfileWatch({ store: new ProfileWatchStore(root), fixture });
  await watch.runCycle('MANUAL', closeAt(fixture, 0));
  let state = await watch.getState(closeAt(fixture, 0));
  assert.deepEqual(state.newCandidates, ['PERSISTUSDT']);
  assert.equal(state.rows[0].state, 'WATCH');
  assert.equal(state.rows[0].confirmations, 1);
  await watch.runCycle('MANUAL', closeAt(fixture, 1));
  state = await watch.getState(closeAt(fixture, 1));
  assert.equal(state.rows[0].state, 'ELIGIBLE');
  assert.equal(state.rows[0].confirmations, 2);
  assert.ok(state.rows[0].reasons.includes('watch:two-of-three-confirmed'));
  assert.equal(state.rows[0].reasons.includes('rotation:awaiting-confirmations'), false);
  assert.equal(state.lastRound.status, 'SUCCESS_WITH_CANDIDATES');
  await watch.runCycle('MANUAL', closeAt(fixture, 2));
  state = await watch.getState(closeAt(fixture, 2));
  assert.equal(state.rows.find((row) => row.symbol === 'PERSISTUSDT').change, 'FICOU');
  assert.equal(state.rows.find((row) => row.symbol === 'NEWUSDT').state, 'WATCH');
  assert.equal(state.rows.find((row) => row.symbol === 'PERSISTUSDT').votes.length, 3);
  assert.equal(new Set(state.rows.flatMap((row) => row.votes.map((vote) => vote.id))).size,
    state.rows.flatMap((row) => row.votes).length);
  const raw = await readFile(join(root, 'profile-watch-state.json'), 'utf8');
  assert.match(raw, /M30:PERSISTUSDT:2026-12-03T12:00:00\.000Z/);
}));

test('two favorable votes across three distinct closes admit after one valid noncritical negative', async () => workspace(async (root) => {
  const original = await loadFixture(fixturePath);
  const fixture = { schemaVersion: 1, profileId: 'M30', cycles: original.cycles.slice(0, 3).map((cycle, index) => ({
    closeAt: cycle.closeAt, discover: ['PERSISTUSDT'], ...(index === 1 ? { spikeSymbol: 'PERSISTUSDT' } : {}),
  })) };
  const watch = createProfileWatch({ store: new ProfileWatchStore(root), fixture });
  for (let index = 0; index < 3; index++) await watch.runCycle('MANUAL', closeAt(fixture, index));
  const pair = (await watch.getState(closeAt(fixture, 2))).rows[0];
  assert.equal(pair.state, 'ELIGIBLE');
  assert.equal(pair.confirmations, 2);
  assert.deepEqual(pair.votes.map((vote) => vote.pass), [true, false, true]);
  assert.equal(new Set(pair.votes.map((vote) => vote.id)).size, 3);
}));

test('a favorable label on an older closed candle cannot create a vote for the current close', async () => workspace(async (root) => {
  const original = await loadFixture(fixturePath);
  const fixture = { schemaVersion: 1, profileId: 'M30', cycles: [
    { closeAt: original.cycles[0].closeAt, discover: ['PERSISTUSDT'] },
  ] };
  const close = closeAt(fixture, 0);
  const watch = createProfileWatch({ store: new ProfileWatchStore(root), fixture,
    evaluate: async () => ({ parameterRevision: 'pilot-m30-offline-fixture-v2', history: [{
      candleCutoffAt: fixture.cycles[0].closeAt, status: 'SUCCESS_WITH_CANDIDATES',
      coverage: { evaluatedCount: 1 }, rows: [{ symbol: 'PERSISTUSDT',
        closedCandleCloseTime: close - 1_800_001,
        reasons: ['liquidity:passed-before-volatility-ranking', 'volatility:persistent-closed-30m'] }],
    }] }) });
  await watch.runCycle('MANUAL', close);
  const row = (await watch.getState(close)).rows[0];
  assert.equal(row.state, 'STALE');
  assert.deepEqual(row.votes, []);
  assert.equal(row.reasons.includes('candles:noncanonical-close'), true);
}));

test('restart preserves votes; gap is not a negative vote; critical failure suspends immediately', async () => workspace(async (root) => {
  const fixture = await loadFixture(fixturePath);
  const store = new ProfileWatchStore(root);
  let watch = createProfileWatch({ store, fixture });
  for (let index = 0; index < 3; index++) await watch.runCycle('MANUAL', closeAt(fixture, index));
  watch = createProfileWatch({ store: new ProfileWatchStore(root), fixture });
  await watch.runCycle('MANUAL', closeAt(fixture, 3));
  let state = await watch.getState(closeAt(fixture, 3));
  const persist = state.rows.find((row) => row.symbol === 'PERSISTUSDT');
  assert.equal(persist.state, 'STALE');
  assert.equal(persist.confirmations, 3);
  assert.equal(persist.votes.some((vote) => vote.closeAt === fixture.cycles[3].closeAt), false);
  assert.equal(state.rows.find((row) => row.symbol === 'NEWUSDT').state, 'ELIGIBLE');
  await watch.runCycle('MANUAL', closeAt(fixture, 4));
  state = await watch.getState(closeAt(fixture, 4));
  const suspended = state.rows.find((row) => row.symbol === 'NEWUSDT');
  assert.equal(suspended.state, 'SUSPENDED');
  assert.equal(suspended.change, 'SUSPENSO');
  assert.equal(suspended.confirmations, 0);
  await watch.runCycle('MANUAL', closeAt(fixture, 5));
  state = await watch.getState(closeAt(fixture, 5));
  assert.equal(state.rows.find((row) => row.symbol === 'NEWUSDT').state, 'WATCH');
  assert.equal(state.rows.find((row) => row.symbol === 'NEWUSDT').confirmations, 1);
  assert.equal(state.rows.find((row) => row.symbol === 'PERSISTUSDT').change, 'FICOU_CONDICIONAL');
  await watch.runCycle('MANUAL', closeAt(fixture, 6));
  state = await watch.getState(closeAt(fixture, 6));
  assert.equal(state.rows.find((row) => row.symbol === 'NEWUSDT').state, 'ELIGIBLE');
  assert.equal(state.rows.find((row) => row.symbol === 'PERSISTUSDT').change, 'SAIU');
  await watch.runCycle('MANUAL', closeAt(fixture, 7));
  state = await watch.getState(closeAt(fixture, 7));
  assert.equal(state.health, 'COLLECTION_FAILURE');
  assert.equal(state.lastRound.status, 'COLLECTION_FAILURE');
  assert.equal(state.rows.every((row) => row.state === 'STALE'), true);
}));

test('concurrent manual and scheduled cycles use one lock and one closed observation', async () => workspace(async (root) => {
  const fixture = await loadFixture(fixturePath);
  const store = new ProfileWatchStore(root);
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  let started;
  const entered = new Promise((resolve) => { started = resolve; });
  const original = (await import('../../scripts/asset-selection-offline.mjs')).runOfflineSelection;
  const watch = createProfileWatch({ store, fixture, evaluate: async (options) => {
    started(); await wait; return original(options);
  } });
  const first = watch.runCycle('MANUAL', closeAt(fixture, 0));
  await entered;
  await assert.rejects(watch.tick(closeAt(fixture, 0)), /CYCLE_ALREADY_RUNNING_OR_UNRECOVERED/);
  release(); await first;
  assert.equal((await watch.getState()).cursor, 1);
  assert.equal((await watch.getState()).rows[0].confirmations, 1);
}));

test('scheduler uses the same cycle and respects the due time', async () => workspace(async (root) => {
  const fixture = await loadFixture(fixturePath);
  const watch = createProfileWatch({ store: new ProfileWatchStore(root), fixture });
  assert.equal((await watch.tick(closeAt(fixture, 0) - 1)).status, 'NOT_DUE');
  assert.equal((await watch.getState()).cursor, 0);
  assert.equal((await watch.tick(closeAt(fixture, 0))).changed, true);
  assert.equal((await watch.tick(closeAt(fixture, 0))).status, 'NOT_DUE');
  assert.equal((await watch.getState()).lastRound.trigger, 'SCHEDULE');
}));

test('duplicate closed-candle fixture is rejected and state files stay private', async () => workspace(async (root) => {
  const fixture = await loadFixture(fixturePath);
  const repeated = { schemaVersion: 1, profileId: 'M30', cycles: [fixture.cycles[0], fixture.cycles[0]] };
  assert.throws(() => createProfileWatch({ store: new ProfileWatchStore(root), fixture: repeated }),
    /OFFLINE_FIXTURE_CLOSE_INVALID/);
  const watch = createProfileWatch({ store: new ProfileWatchStore(root), fixture });
  await watch.runCycle('MANUAL', closeAt(fixture, 0));
  assert.equal((await stat(root)).mode & 0o777, 0o700);
  assert.equal((await stat(join(root, 'profile-watch-state.json'))).mode & 0o777, 0o600);
}));

test('state storage budget fails closed without publishing an oversized round', async () => workspace(async (root) => {
  const store = new ProfileWatchStore(root);
  await assert.rejects(store.cycle(async (state) => {
    state.profiles.M30.oversized = 'x'.repeat(2_000_001);
    return { changed: true, state };
  }), /STATE_BUDGET_EXCEEDED/);
  assert.equal((await store.read()).cursor, 0);
}));

test('empty valid universe and partial coverage have distinct outcomes', async () => workspace(async (root) => {
  const original = await loadFixture(fixturePath);
  const empty = { schemaVersion: 1, profileId: 'M30', cycles: [{ closeAt: original.cycles[0].closeAt, discover: [] }] };
  const emptyWatch = createProfileWatch({ store: new ProfileWatchStore(join(root, 'empty')), fixture: empty });
  await emptyWatch.runCycle('MANUAL', closeAt(empty, 0));
  const emptyState = await emptyWatch.getState();
  assert.equal(emptyState.lastRound.status, 'SUCCESS_NO_ELIGIBLE_CANDIDATES');
  assert.deepEqual(emptyState.rows, []);
  const partial = { schemaVersion: 1, profileId: 'M30', cycles: [
    { closeAt: original.cycles[0].closeAt, discover: ['PERSISTUSDT'], missingCandlesSymbol: 'PERSISTUSDT' } ] };
  const partialWatch = createProfileWatch({ store: new ProfileWatchStore(join(root, 'partial')), fixture: partial });
  await partialWatch.runCycle('MANUAL', closeAt(partial, 0));
  const partialState = await partialWatch.getState();
  assert.equal(partialState.lastRound.status, 'INSUFFICIENT_OR_STALE_DATA');
  assert.equal(partialState.rows[0].state, 'STALE');
}));

test('new candidates exclude first-observation liquidity failures and missing data', async () => workspace(async (root) => {
  const original = await loadFixture(fixturePath);
  const fixture = { schemaVersion: 1, profileId: 'M30', cycles: [{ closeAt: original.cycles[0].closeAt,
    discover: ['GOODUSDT', 'ILLIQUIDUSDT', 'MISSUSDT'], missingCandlesSymbol: 'MISSUSDT' }] };
  const watch = createProfileWatch({ store: new ProfileWatchStore(root), fixture });
  await watch.runCycle('MANUAL', closeAt(fixture, 0));
  const state = await watch.getState(closeAt(fixture, 0));
  assert.deepEqual(state.newCandidates, ['GOODUSDT']);
  assert.equal(state.rows.find((row) => row.symbol === 'ILLIQUIDUSDT').state, 'EXCLUDED');
  assert.equal(state.rows.find((row) => row.symbol === 'MISSUSDT').state, 'STALE');
  assert.equal(state.lastRound.coverage.excluded.some((item) => item.symbol === 'ILLIQUIDUSDT'), true);
  assert.equal(state.lastRound.coverage.unavailable.some((item) => item.symbol === 'MISSUSDT'), true);
  assert.equal(state.lastRound.status, 'INSUFFICIENT_OR_STALE_DATA');
}));

test('an aged historical candidate is not published as currently eligible', async () => workspace(async (root) => {
  const fixture = await loadFixture(fixturePath);
  const watch = createProfileWatch({ store: new ProfileWatchStore(root), fixture });
  for (let index = 0; index < 2; index++) await watch.runCycle('MANUAL', closeAt(fixture, index));
  const asOf = closeAt(fixture, 1) + 1_800_001;
  const state = await watch.getState(asOf);
  assert.equal(state.rows[0].historicalState, 'ELIGIBLE');
  assert.equal(state.rows[0].state, 'STALE');
  assert.equal(state.health, 'HISTORICAL_OBSERVATION_EXPIRED');
  assert.equal(state.operationallyActionable, false);
  assert.equal((await new ProfileWatchStore(root).read()).profiles.M30.pairs.PERSISTUSDT.state, 'ELIGIBLE');
}));

test('longitudinal source boundary reuses scanner and M30 with a mocked public REST transport', async () => workspace(async (root) => {
  const original = await loadFixture(fixturePath);
  const fixture = { schemaVersion: 1, profileId: 'M30', cycles: original.cycles.slice(0, 2).map((cycle) => ({
    closeAt: cycle.closeAt, discover: ['MOCKUSDT'] })) };
  const calls = [];
  let sourceCount = 0;
  const sourceFactory = ({ cutoff, symbols }) => {
    sourceCount += 1;
    assert.deepEqual(symbols, ['MOCKUSDT']);
    const response = (body) => ({ status: 200, json: async () => body, text: async () => JSON.stringify(body),
      headers: { get: () => null } });
    const client = new BinanceUsdMFuturesPublicClient({ transport: { async get(path, query) {
      calls.push({ path, query });
      if (path.endsWith('/exchangeInfo')) return response({ symbols: [{ symbol: 'MOCKUSDT', baseAsset: 'MOCK',
        quoteAsset: 'USDT', status: 'TRADING', contractType: 'PERPETUAL', filters: [] }] });
      if (path.endsWith('/ticker/24hr')) return response([{ symbol: 'MOCKUSDT', quoteVolume: '50000', count: 1000,
        lastPrice: '100', highPrice: '105', lowPrice: '95' }]);
      if (path.endsWith('/ticker/bookTicker')) return response([{ symbol: 'MOCKUSDT', bidPrice: '99.98', askPrice: '100.02',
        bidQty: '20', askQty: '20', time: cutoff - 1000 }]);
      if (path.endsWith('/depth')) return response({ lastUpdateId: 1, E: cutoff - 1000,
        bids: [['99.98', '20']], asks: [['100.02', '20']] });
      if (path.endsWith('/premiumIndex')) return response({ symbol: 'MOCKUSDT', lastFundingRate: '0.0001' });
      if (path.endsWith('/klines')) {
        const duration = query.interval === '30m' ? 1_800_000 : 60_000;
        return response(Array.from({ length: Number(query.limit) }, (_, index) => {
          const open = cutoff - (Number(query.limit) - index) * duration;
          return [open, '100', '111', '99', String(100 + index * 0.8), '10', open + duration - 1];
        }));
      }
      throw new Error(`UNEXPECTED_MOCK_PATH:${path}`);
    } } });
    return { symbols, source: { observationTime: (depth) => depth.E,
      getExchangeInfo: () => client.getExchangeInfo(), get24hTickers: () => client.get24hTickers(),
      getBookTickers: () => client.getBookTickers(), getDepth: (symbol, limit) => client.getDepth(symbol, limit),
      getFundingInfo: (symbol) => client.getFundingInfo(symbol),
      getKlines: (symbol, interval, limit) => client.getKlines(symbol, interval, limit) } };
  };
  const watch = createProfileWatch({ store: new ProfileWatchStore(root), fixture, sourceFactory });
  await watch.runCycle('MANUAL', closeAt(fixture, 0));
  await watch.runCycle('MANUAL', closeAt(fixture, 1));
  const state = await watch.getState(closeAt(fixture, 1));
  assert.equal(sourceCount, 2);
  assert.equal(state.rows[0].symbol, 'MOCKUSDT');
  assert.equal(state.rows[0].state, 'ELIGIBLE');
  assert.equal(state.rows[0].confirmations, 2);
  assert.ok(calls.length > 0);
  assert.ok(calls.every((call) => ['/fapi/v1/exchangeInfo', '/fapi/v1/ticker/24hr',
    '/fapi/v1/ticker/bookTicker', '/fapi/v1/depth', '/fapi/v1/klines', '/fapi/v1/premiumIndex'].includes(call.path)));
}));

test('fixture identity and profile isolation survive restart; corrupted state fails closed', async () => workspace(async (root) => {
  const fixture = await loadFixture(fixturePath);
  const store = new ProfileWatchStore(root);
  const watch = createProfileWatch({ store, fixture });
  await watch.runCycle('MANUAL', closeAt(fixture, 0));
  await store.cycle(async (state) => {
    state.profiles.FUTURE = { pairs: { TEST: { state: 'WATCH' } } };
    return { changed: true, state };
  });
  const restarted = createProfileWatch({ store: new ProfileWatchStore(root), fixture });
  await restarted.runCycle('MANUAL', closeAt(fixture, 1));
  assert.equal((await store.read()).profiles.FUTURE.pairs.TEST.state, 'WATCH');
  const altered = structuredClone(fixture);
  altered.identity = 'different-fixture';
  await assert.rejects(createProfileWatch({ store, fixture: altered }).getState(), /FIXTURE_IDENTITY_MISMATCH/);
  const path = join(root, 'profile-watch-state.json');
  await writeFile(path, '{invalid', { mode: 0o600 });
  await assert.rejects(restarted.getState(), /SyntaxError|Unexpected token|JSON/);
}));

test('local UI endpoint drives the same pipeline and displays required controls', async () => workspace(async (root) => {
  const fixture = await loadFixture(fixturePath);
  let now = closeAt(fixture, 0);
  const app = await startProfileWatchServer({ stateDirectory: root, fixturePath, port: 0, clock: () => now });
  try {
    const html = await (await fetch(app.address)).text();
    assert.match(html, /<html lang="en">/);
    for (const label of ['Eligible', 'Watching', 'New candidates', 'Refresh now', 'Source and data health',
      'Last round', 'Next observation', 'Age', 'No pairs in this list.', 'Observation expired']) assert.ok(html.includes(label));
    const post = async () => {
      const response = await fetch(`${app.address}/api/refresh?profile=M30`, { method: 'POST',
        headers: { origin: app.address } });
      assert.equal(response.status, 200);
      return response.json();
    };
    const first = await post();
    assert.equal(first.state.rows[0].state, 'WATCH');
    assert.equal(first.state.lastRound.trigger, 'MANUAL');
    now = closeAt(fixture, 1);
    const second = await post();
    assert.equal(second.state.rows[0].state, 'ELIGIBLE');
    now = closeAt(fixture, 2);
    const third = await post();
    assert.equal(third.state.rows.find((row) => row.symbol === 'NEWUSDT').state, 'WATCH');
    const stateResponse = await fetch(`${app.address}/api/state?profile=M30`);
    assert.equal(stateResponse.status, 200);
    assert.equal((await stateResponse.json()).cursor, 3);
    const invalid = await fetch(`${app.address}/api/refresh?profile=OTHER`, { method: 'POST',
      headers: { origin: app.address } });
    assert.equal(invalid.status, 400);
    const foreign = await fetch(`${app.address}/api/refresh?profile=M30`, { method: 'POST',
      headers: { origin: 'https://not-the-local-ui.invalid' } });
    assert.equal(foreign.status, 403);
    assert.equal((await app.watch.getState()).cursor, 3);
  } finally { await app.close(); }
}));
