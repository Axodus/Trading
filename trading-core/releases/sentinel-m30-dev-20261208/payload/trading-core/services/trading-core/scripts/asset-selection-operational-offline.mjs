import { pathToFileURL } from 'node:url';

const evaluatedAt = Date.parse('2026-12-03T12:00:00.000Z');
const scenarios = new Set(['nominal', 'neutral-coverage', 'no-authorization', 'repeat', 'request-31', 'rate-limit', 'timeout', 'hanging', 'stale', 'empty', 'admission-contract']);

function response(body, status = 200) {
  return { status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) };
}

export async function runSimulatedScenario(scenario, ledgerDirectory, options = {}) {
  if (!scenarios.has(scenario)) throw new Error('SCENARIO_NOT_ADMITTED');
  globalThis.fetch = () => { throw new Error('EXTERNAL_NETWORK_FORBIDDEN'); };
  if (scenario === 'admission-contract') {
    const { runAdmissionContract } = await import('./asset-selection-m30-admission-offline.mjs');
    return runAdmissionContract(ledgerDirectory);
  }
  const { createBoundedPublicRound } = await import('./asset-selection-public-adapter.mjs');
  const { createAuthorizationLedger } = await import('./asset-selection-authorization-ledger.mjs');
  const ledger = createAuthorizationLedger(ledgerDirectory, () => clock);
  const symbols = Array.from({ length: scenario === 'neutral-coverage' ? 7 : 6 }, (_, index) => `ASSET${index + 1}USDT`);
  const calls = [];
  let active = 0;
  let maximumActive = 0;
  let clock = evaluatedAt;
  let consumed = 0;
  const transport = {
    async get(path, query, timeoutMs, signal) {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      calls.push({ path, query, timeoutMs });
      try {
        await Promise.resolve();
        if (scenario === 'hanging') {
          await new Promise((resolve, reject) => {
            if (signal.aborted) { reject(signal.reason); return; }
            signal.addEventListener('abort', () => { reject(signal.reason); }, { once: true });
          });
        }
        if (scenario === 'timeout' && calls.length === 2) clock += 600_001;
        if (scenario === 'rate-limit' && calls.length === 4) return response({ code: -1003 }, 429);
        if (path.endsWith('/exchangeInfo')) return response({ symbols: (scenario === 'empty' ? [] : symbols).map((symbol) => ({
          symbol, baseAsset: symbol.slice(0, -4), quoteAsset: 'USDT', status: 'TRADING', contractType: 'PERPETUAL', filters: [],
        })) });
        if (path.endsWith('/ticker/24hr')) return response(symbols
          .filter((symbol) => scenario !== 'neutral-coverage' || symbol !== 'ASSET2USDT')
          .map((symbol, index) => ({
            symbol, quoteVolume: scenario === 'neutral-coverage' && symbol === 'ASSET1USDT'
              ? '-1' : String((index + 1) * 10000), count: 1000, lastPrice: '100', highPrice: '105', lowPrice: '95',
          })));
        if (path.endsWith('/ticker/bookTicker')) return response(symbols.map((symbol) => ({
          symbol, bidPrice: '99.98', askPrice: '100.02', bidQty: '20', askQty: '20', time: evaluatedAt - 1000,
        })));
        if (path.endsWith('/depth')) return response({ lastUpdateId: 1,
          E: scenario === 'stale' ? evaluatedAt - 120_000 : evaluatedAt - 1000,
          bids: [['99.98', '20']], asks: [['100.02', '20']] });
        if (path.endsWith('/premiumIndex')) return response({ symbol: query.symbol, lastFundingRate: '0.0001' });
        if (path.endsWith('/klines')) {
          const duration = query.interval === '30m' ? 1_800_000 : 60_000;
          const count = Number(query.limit);
          const rows = Array.from({ length: count }, (_, index) => {
            const openTime = evaluatedAt - (count - index) * duration;
            return [openTime, '100', '101', '99', String(100 + index * 0.2),
              scenario === 'neutral-coverage' && query.symbol === 'ASSET7USDT' ? '0.1' : '10', openTime + duration - 1];
          });
          if (query.interval === '30m') rows.push([evaluatedAt, '100', '101', '99', '100', '10', evaluatedAt + duration - 1]);
          return response(rows);
        }
        throw new Error(`UNEXPECTED_SIMULATED_PATH:${path}`);
      } finally {
        active -= 1;
      }
    },
  };
  const round = createBoundedPublicRound({ transport, now: () => clock,
    recordStage: options.recordStage, sourceLabel: 'SYNTHETIC_PUBLIC_REST',
    scheduleTimeout: scenario === 'hanging' ? (callback) => setTimeout(() => { clock += 600_000; callback(); }, 10) : setTimeout,
    consumeAuthorization: async (id) => { const receipt = await ledger.consume(id); consumed += 1; return receipt; } });
  if (scenario === 'no-authorization') {
    let rejection;
    try { await round.run({ evaluatedAt }); } catch (error) { rejection = String(error); }
    return { scenario, rejection, requests: calls.length, consumed, externalNetwork: 'BLOCKED', audit: await ledger.audit() };
  }
  let result;
  try { result = await round.run({ authorizationId: options.authorizationId ?? `simulated-${scenario}`, evaluatedAt, m30RequestLimit: 51 }); }
  catch (error) { return { scenario, rejection: String(error), requests: calls.length, consumed,
    externalNetwork: 'BLOCKED', audit: await ledger.audit().catch(() => 'UNAVAILABLE') }; }
  let rejection;
  if (scenario === 'repeat') {
    try { await round.run({ authorizationId: options.authorizationId ?? `simulated-${scenario}`, evaluatedAt }); } catch (error) { rejection = String(error); }
  }
  if (scenario === 'request-31') {
    try { await round.verify31stBlocked(); } catch (error) { rejection = String(error); }
  }
  return { scenario, mode: 'OFFLINE_SIMULATED_ONLY', externalNetwork: 'BLOCKED', consumed,
    audit: await ledger.audit(), aborted: scenario === 'hanging' && active === 0,
    startedAt: new Date(result.startedAt).toISOString(), endedAt: new Date(result.endedAt).toISOString(),
    deadlineAt: new Date(result.deadlineAt).toISOString(), requests: calls.length,
    maximumActive, maximumRequests: result.maximumRequests, durationLimitMs: result.durationLimitMs,
    shortlistLimit: result.shortlistLimit, m30CandleLimit: result.m30CandleLimit,
    maximumRequestedM30: Math.max(0, ...calls.filter((call) => call.path.endsWith('/klines') && call.query.interval === '30m').map((call) => Number(call.query.limit))),
    rejection, parameterRevision: result.parameterRevision, history: result.history, marketSnapshot: result.marketSnapshot };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, scenario, ledgerFlag, ledgerDirectory, format] = process.argv.slice(2);
  if (mode !== '--offline-simulated' || !scenarios.has(scenario) || ledgerFlag !== '--ledger-dir'
    || typeof ledgerDirectory !== 'string' || (format !== undefined && format !== '--table') || process.argv.length > 7) {
    process.stderr.write('usage: node asset-selection-operational-offline.mjs --offline-simulated SCENARIO --ledger-dir /absolute/private/directory [--table]\n');
    process.exitCode = 64;
  } else {
    const result = await runSimulatedScenario(scenario, ledgerDirectory);
    if (result.rejection && !['no-authorization', 'repeat', 'request-31'].includes(scenario)) process.exitCode = 2;
    if (format === '--table') {
      const observation = result.history?.[0];
      const sourceAge = observation?.rows?.length ? (scenario === 'stale' ? 120_000 : 1000) : 'UNAVAILABLE';
      process.stdout.write(`mode=${result.mode ?? 'OFFLINE_SIMULATED_ONLY'} network=${result.externalNetwork} scenario=${scenario} evaluatedAt=${observation?.evaluatedAt ?? 'UNAVAILABLE'} status=${observation?.status ?? 'REJECTED'} parameters=${result.parameterRevision ?? 'UNAVAILABLE'} source=${observation?.source ?? 'UNAVAILABLE'} requests=${result.requests} coverage=${observation?.coverage?.evaluatedCount ?? 0}/${observation?.coverage?.universeCount ?? 0} sourceAgeMs=${sourceAge} deadline=${result.deadlineAt ?? 'UNAVAILABLE'} error=${observation?.error ?? result.rejection ?? 'NONE'}\n`);
      console.table((observation?.rows ?? []).map((row) => ({ symbol: row.symbol, rank: row.rank ?? '', state: row.status,
        rotation: row.action, volume1hUSDT: row.quoteVolumeByWindow['1h'], volume4hUSDT: row.quoteVolumeByWindow['4h'],
        spreadBps: row.spreadBps, depthPerSideUSDT: row.depthNotional,
        volatilityM30: row.volatility30m ?? 'UNAVAILABLE', concentration: row.concentration ?? 'UNAVAILABLE',
        ema9Slope: row.ema9Slope ?? 'UNAVAILABLE', vwap: row.vwap ?? 'UNAVAILABLE',
        wickRatio: row.wickRatio ?? 'UNAVAILABLE', reasons: row.reasons.join(', ') })));
    } else {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    }
  }
}
