const LIMIT = 5;
const TRACKED_RESERVATION = 3;
const NEW_RESERVATION = 2;
const RECENT_MS = 1_800_000;
const MAX_TRACKED = 1_000;
const SYMBOL = /^[A-Z0-9]{2,20}USDT$/;

function rotate(items, offset) {
  if (!items.length) return [];
  const index = offset % items.length;
  return [...items.slice(index), ...items.slice(0, index)];
}

function checkSymbol(symbol) {
  if (typeof symbol !== 'string' || !SYMBOL.test(symbol)) throw new Error('BUDGET_SYMBOL_INVALID');
}

export function selectFivePairBudget({ tracked, discovered, at, roundIndex } = {}) {
  if (!Array.isArray(tracked) || !Array.isArray(discovered) || tracked.length > MAX_TRACKED
    || !Number.isSafeInteger(at) || !Number.isSafeInteger(roundIndex) || roundIndex < 0) {
    throw new Error('BUDGET_INPUT_INVALID');
  }
  const trackedBySymbol = new Map();
  for (const item of tracked) {
    checkSymbol(item?.symbol);
    if (trackedBySymbol.has(item.symbol)) throw new Error('BUDGET_DUPLICATE_TRACKED');
    trackedBySymbol.set(item.symbol, item);
  }
  const newSymbols = new Set();
  for (const symbol of discovered) {
    checkSymbol(symbol);
    if (newSymbols.has(symbol)) throw new Error('BUDGET_DUPLICATE_DISCOVERY');
    if (!trackedBySymbol.has(symbol)) newSymbols.add(symbol);
  }

  const sortedTracked = [...trackedBySymbol.keys()].sort();
  const sortedNew = [...newSymbols].sort();
  const recentEligible = tracked.filter((item) => {
    const observedAt = Date.parse(item.lastObservedAt ?? '');
    return item.state === 'ELIGIBLE' && Number.isFinite(observedAt)
      && at - observedAt >= 0 && at - observedAt <= RECENT_MS;
  }).sort((left, right) => Date.parse(right.lastObservedAt) - Date.parse(left.lastObservedAt)
    || left.symbol.localeCompare(right.symbol));

  // Keep one of the three tracked seats for bounded round-robin rechecks when the pool overflows.
  const prioritySeats = sortedTracked.length > TRACKED_RESERVATION ? TRACKED_RESERVATION - 1 : TRACKED_RESERVATION;
  const selectedTracked = recentEligible.slice(0, prioritySeats).map((item) => item.symbol);
  const trackedOrder = rotate(sortedTracked, roundIndex);
  const newOrder = rotate(sortedNew, roundIndex * NEW_RESERVATION);
  const selectedNew = [];
  const fill = (order, selected, target) => {
    for (const symbol of order) {
      if (selected.length >= target) break;
      if (!selected.includes(symbol)) selected.push(symbol);
    }
  };
  fill(trackedOrder, selectedTracked, TRACKED_RESERVATION);
  fill(newOrder, selectedNew, NEW_RESERVATION);
  // Unused reserved seats return to the other pool without changing the five-pair ceiling.
  if (selectedNew.length < NEW_RESERVATION) fill(trackedOrder, selectedTracked, LIMIT - selectedNew.length);
  if (selectedTracked.length < TRACKED_RESERVATION) fill(newOrder, selectedNew, LIMIT - selectedTracked.length);

  const selected = [...selectedTracked, ...selectedNew];
  const chosen = new Set(selected);
  const skipped = [...sortedTracked, ...sortedNew].filter((symbol) => !chosen.has(symbol)).map((symbol) => ({
    symbol, pool: trackedBySymbol.has(symbol) ? 'TRACKED' : 'NEW',
    reason: 'BUDGET_NOT_REEVALUATED', rechecked: false, voteRecorded: false,
    publishedState: 'STALE', lastObservedAt: trackedBySymbol.get(symbol)?.lastObservedAt ?? null,
  }));
  return { policyRevision: 'sentinel-dev-five-pair-3-tracked-2-new-v1', roundIndex,
    selected, selectedTracked, selectedNew, skipped,
    trackedStablePoolRecheckBoundRounds: sortedTracked.length || 0,
    limits: { total: LIMIT, trackedReservation: TRACKED_RESERVATION, newReservation: NEW_RESERVATION } };
}

export async function selectFromLongitudinalStore({ store, discovered, at } = {}) {
  if (!store || typeof store.read !== 'function') throw new Error('LONGITUDINAL_STORE_REQUIRED');
  const state = await store.read();
  if (!state.profiles?.M30?.pairs || !Number.isSafeInteger(state.cursor)) throw new Error('LONGITUDINAL_STATE_INVALID');
  return selectFivePairBudget({ tracked: Object.values(state.profiles.M30.pairs), discovered,
    at, roundIndex: state.cursor });
}
