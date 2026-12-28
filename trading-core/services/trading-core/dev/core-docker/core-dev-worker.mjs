import { compassEntryGate, compareCandidates } from './compass-paper-gate.mjs';
import { createDashboardRoutes } from '../dashboard/routes.mjs';
import {readPositionSnapshots,openPreviewPositionReader} from '../dashboard/positions.mjs';
import { createServer } from 'node:http';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';

if (process.env.AXODUS_CORE_DEV_MODE !== 'simulation_only' || process.env.TRADING_ENV !== 'local') {
  throw new Error('CORE_DEV_SIMULATION_ONLY_REQUIRED');
}
for (const key of Object.keys(process.env)) {
  if (/BINANCE|API_KEY|API_SECRET|PRIVATE_KEY|WALLET/i.test(key)) throw new Error('CORE_DEV_EXCHANGE_ENV_FORBIDDEN');
}

const compassPilot = process.env.AXODUS_CORE_COMPASS_PAPER === '1';
// DEV read-only qualification; independent of paper execution and position state.
const qualificationModule = new URL('./qualified-candidates.mjs', import.meta.url);
const { createQualifiedCandidateReader } = await import(existsSync(qualificationModule)
  ? qualificationModule.href : new URL('../white-rabbit/qualified-candidates.mjs', import.meta.url).href);
const m15Module = new URL('./qualified-m15.mjs', import.meta.url);
const {createM15CandidateReader} = await import(existsSync(m15Module)
  ? m15Module.href : new URL('../white-rabbit/qualified-m15.mjs', import.meta.url).href);
const qualificationEnabled = process.env.AXODUS_WR_QUALIFICATION_READS === '1';
const qualificationProfile = process.env.AXODUS_WR_QUALIFICATION_PROFILE ?? 'M15';
if (!['M15','M30'].includes(qualificationProfile)) throw Error('QUALIFICATION_PROFILE_INVALID');
const qualification = qualificationProfile === 'M15' ? createM15CandidateReader({enabled:qualificationEnabled}) :
  createQualifiedCandidateReader({
  enabled: qualificationEnabled,
  readerPath: process.env.AXODUS_WR_READ_ONCE_PATH,
});
let qualificationTimer;
const qualificationView = `<!doctype html><html lang="en"><meta charset="utf-8">
<title>Trading Dashboard · White Rabbit</title>
<style>body{font:15px system-ui;margin:2rem}table{border-collapse:collapse}td,th{padding:.4rem;border-bottom:1px solid #bbb;text-align:left}pre{white-space:pre-wrap}</style>
<h1>White Rabbit qualification</h1><p>Read only · Entry disabled</p>
<p id="status">Loading</p><pre id="times"></pre>
<table><thead><tr><th>Symbol</th><th>Side</th><th>M15</th><th>M5</th><th>Evidence</th></tr></thead><tbody id="rows"></tbody></table>
<script>
async function refresh(){
  const status=document.getElementById('status'), times=document.getElementById('times'), rows=document.getElementById('rows');
  try{
    const response=await fetch('/qualification',{cache:'no-store'});
    const data=await response.json();
    if(!response.ok) throw Error(data.status||'UNAVAILABLE');
    status.textContent=data.status+' · Entry disabled';
    times.textContent=JSON.stringify({sentinel:data.sentinel,compass:data.compass,receivedAt:data.receivedAt},null,2);
    rows.replaceChildren();
    for(const row of data.rows||[]){const tr=document.createElement('tr');
      for(const value of [row.symbol,row.side,row.directionM15,row.temperatureM5,row.evidenceStatus]){
        const td=document.createElement('td');td.textContent=value??'UNKNOWN';tr.append(td);
      }rows.append(tr);
    }
  }catch(error){status.textContent=error.message+' · Entry disabled';times.textContent='';rows.replaceChildren();}
}
refresh();setInterval(refresh,5000);
</script></html>`;

async function qualificationRoute(request,response,send) {
    if (request.method === 'GET' && request.url === '/qualification') {
      response.setHeader('cache-control','no-store');
      try {
        if (qualificationProfile === 'M15') {
          await qualification.getCandidates();
          send(200, await qualification.refresh());
          return true;
        }
        const symbols = await qualification.getCandidates();
        send(200, { status: qualification.status(), symbols, entryAllowed: false });
        return true;
      } catch {
        send(503, { status: qualification.status(), entryAllowed: false });
        return true;
      }
    }
    if (request.method === 'GET' && request.url === '/qualification/view') {
      response.writeHead(200, {'content-type':'text/html; charset=utf-8','cache-control':'no-store',
        'content-security-policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'"});
      response.end(qualificationView);
      return true;
    }
  return false;
}

// Temporary loopback-only validation of the same dashboard routes. No DB or
// execution initialization. The caller owns the process and its lifetime.
if (process.argv.includes('--qualification-preview')) {
  const positionReader=await openPreviewPositionReader();
  const dashboardRoute=createDashboardRoutes({qualification,getPositions:positionReader?.read});
  const preview=createServer(async (request,response)=>{
    const send=(code,payload)=>{response.writeHead(code,{'content-type':'application/json'});
      response.end(JSON.stringify(payload)+'\n');};
    if (await dashboardRoute(request,response)) return;
    if (!await qualificationRoute(request,response,send)) send(404,{error:'NOT_FOUND'});
  });
  await new Promise(resolve=>preview.listen(Number(process.env.AXODUS_DASHBOARD_PORT ?? 0),'127.0.0.1',resolve));
  console.log(JSON.stringify({qualificationPort:preview.address().port}));
  await new Promise(resolve=>{process.once('SIGTERM',resolve);process.once('SIGINT',resolve);});
  await new Promise(resolve=>preview.close(resolve));
  await positionReader?.close();
  process.exit();
}

// Read-only entry uses the same reader as GET /qualification, without starting
// database, execution or market-data components.
if (process.argv.includes('--qualification-readonly')) {
  try {
    const symbols = await qualification.getCandidates();
    console.log(JSON.stringify({status:qualification.status(),symbols,entryAllowed:false}));
  } catch {
    console.log(JSON.stringify({status:qualification.status(),entryAllowed:false}));
    process.exitCode = 1;
  }
  process.exit();
}
const {
  DatabaseConnectionManager, DatabaseHealthService, MigrationRunner,
  PostgresBootstrapService, PostgresTradingEventRepository,
  SimulationProvider, RiskGateway, HummingbotHttpMarketDataProvider,
  ExecutionProviderRegistry, PaperTradingSessionService, PaperRiskDecisionService, RuntimeLifecycleService,
} = await import('../../../../dist/services/trading-core/trading-core/services/trading-core/src/index.js');
const {createLocalTradingDatabaseConfig} = await import('../../../../dist/services/trading-core/trading-core/services/trading-core/src/config/TradingDatabaseConfig.js');
const {createNodePostgresEnvConfig} = await import('../../../../dist/services/trading-core/trading-core/services/trading-core/src/config/PostgresEnvConfig.js');
const {NodePostgresClient} = await import('../../../../dist/services/trading-core/trading-core/services/trading-core/src/repositories/postgres/NodePostgresClient.js');
const m1RuntimeModule=new URL('./wr-hummingbot-runtime.mjs',import.meta.url);
const {createCandleClient,createHummingbotM1Lifecycle}=await import(existsSync(m1RuntimeModule)
  ? m1RuntimeModule.href : new URL('../white-rabbit/wr-hummingbot-runtime.mjs',import.meta.url).href);
const authorityModule=new URL('./federated-market-data-authority.mjs',import.meta.url);
const {createFederatedMarketDataAuthority}=await import(existsSync(authorityModule)
  ? authorityModule.href : new URL('../white-rabbit/federated-market-data-authority.mjs',import.meta.url).href);
const federatedMarketDataAuthority=createFederatedMarketDataAuthority();

const migrations = readdirSync('migrations').filter(x => x.endsWith('.sql')).sort()
  .map(id => ({ id, sql: readFileSync(join('migrations', id), 'utf8') }));
const runtime = createLocalTradingDatabaseConfig(process.env, migrations);
const client = await NodePostgresClient.create(createNodePostgresEnvConfig(process.env));
const dashboardRoute=createDashboardRoutes({qualification,getPositions:()=>readPositionSnapshots(client)});
const connection = new DatabaseConnectionManager({ client, database: runtime.database });
const migrationRunner = new MigrationRunner(client);
const health = new DatabaseHealthService(connection, migrationRunner);
const bootstrap = new PostgresBootstrapService(connection, migrationRunner, health);
const provider = new SimulationProvider({ deterministicPrice: '100' });
const risk = new RiskGateway(false);
const repository = new PostgresTradingEventRepository(client);
const lifecycle = new RuntimeLifecycleService();
const paperRisk = new PaperRiskDecisionService();
const strategyPins = new Map([
  ['trend.microtrend.scalper', { revision: 'microtrend-v3', sourceHash: 'dc6e398865a942500c55393d099a61f5ed5b1eee0ad3bfbe4c515edb92e5a034' }],
  ['trend.ema.9x21.pullback.scalper.dev', { revision: 'ema-9x21-dev-v1', sourceHash: '27b1f6e79019bec1f5c3ca592a1cd02216ae8f83c03ad93502b6f25bd4690768' }],
]);
const providerRegistry = new ExecutionProviderRegistry();
providerRegistry.register(provider);
const paperSessions = new PaperTradingSessionService({ registry: providerRegistry });
const hummingbotMarketData = new HummingbotHttpMarketDataProvider({
  client:createCandleClient({authority:federatedMarketDataAuthority}),
  dependencyBaseline:{condorRevision:'d89e74f2e3e273bea102c64e4977118e6a88084f',
    apiClientRevision:'dae015a3c513879ed06a55cf2b2c10e5772c0962',apiClientVersion:'v1.5.9',
    apiServerRevision:'d171a714a709da44f5d0780f72bb323bf1b00617',
    hummingbotCoreRevision:'3a28e762b8a39cb5d57432e5eed9f50ec30b7425'},
});
const m1Lifecycle = createHummingbotM1Lifecycle({
  provider:hummingbotMarketData,
  getPositions:async()=>{
    const rows=await readPositionSnapshots(client);
    return [...new Set(rows.map(row=>row.market.replaceAll('-','')))];
  },
  getCandidates:async()=>qualification.getCandidates(),
  authority:federatedMarketDataAuthority,
  onObservation:async rows=>{ latestM1=rows; },
});
let latestM1=[];
let server;
try {
  const initial = await bootstrap.bootstrap();
  if (initial.health.status === 'unhealthy') throw new Error('CORE_DEV_BOOTSTRAP_UNHEALTHY');
  const smoke = spawnSync(process.execPath, ['--experimental-strip-types', 'scripts/smoke-local-postgres.ts'],
    { encoding: 'utf8', timeout: 30_000, env: process.env });
  if (smoke.status !== 0 || JSON.parse(smoke.stdout).ok !== true) throw new Error('CORE_DEV_DATABASE_SMOKE_FAILED');
  await provider.connect();
  server = createServer(async (request, response) => {
    const send = (code, payload) => { response.writeHead(code, { 'content-type': 'application/json' }); response.end(`${JSON.stringify(payload)}\n`); };
    if (process.env.AXODUS_RUNTIME_READONLY === '1' && request.method !== 'GET')
      return send(405,{error:'READ_ONLY',entryAllowed:false});
    if (await dashboardRoute(request,response)) return;
    if (await qualificationRoute(request,response,send)) return;
    if (request.method === 'GET' && request.url === '/market-data/m1/status') {
      response.setHeader('cache-control','no-store');
      return send(200,{status:m1Lifecycle.status(),provider:hummingbotMarketData.id,
        observations:latestM1,transportEnabled:false,entryAllowed:false});
    }
    if (request.method === 'GET' && request.url === '/ready') {
      try {
        await connection.connect();
        const state = await health.check(runtime.database);
        const status = await provider.getStatus();
        const safe = state.status !== 'unhealthy' && status.connected && status.type === 'simulation';
        return send(safe ? 200 : 503, { ready: safe, database: state.status, provider: status.type,
          realOrderGate: 'CLOSED' });
      } catch { return send(503, { ready: false, realOrderGate: 'CLOSED' }); }
    }
    if (request.method === 'POST' && request.url === '/smoke') {
      try {
        const id = `core-dev-${Date.now()}`;
        const requestOrder = { requestId: id, providerId: 'simulation', market: 'SYNTH-USDT',
          side: 'buy', orderType: 'market', quantity: '0.1' };
        const gate = await risk.check({ request: requestOrder });
        if (gate.status !== 'rejected') throw new Error('REAL_ORDER_GATE_NOT_CLOSED');
        const result = await provider.executeOrder(requestOrder);
        await provider.cancelOrder({ requestId: `${id}-cancel`, providerId: 'simulation',
          providerOrderId: result.providerOrderId, reason: 'dev-smoke' });
        await repository.append({ id, type: 'EXECUTION_REQUESTED', occurredAt: new Date().toISOString(),
          correlationId: id, source: 'core', userId: 'dev-sim-user', strategyId: 'dev-simulation',
          strategyProductId: 'dev-simulation', runtimeInstanceId: 'dev-core-worker',
          payload: { providerId: 'simulation', mock: true, simulationOnly: true, tenantId: 'dev-sim' } });
        const replay = await repository.replayByCorrelationId(id);
        return send(replay.length === 1 ? 200 : 503, { ok: replay.length === 1,
          provider: 'simulation', syntheticFillCount: result.fills?.length ?? 0,
          syntheticCancel: true, durableReplayCount: replay.length, realOrderGate: 'CLOSED' });
      } catch { return send(503, { ok: false, realOrderGate: 'CLOSED' }); }
    }
    if (request.method === 'POST' && request.url === '/strategy-paper') {
      let operationStage = 'request';
      let operationRuntimeId;
      try {
        let raw = '';
        for await (const chunk of request) {
          raw += chunk;
          if (raw.length > 2_000_000) throw new Error('DEV_STRATEGY_PAYLOAD_TOO_LARGE');
        }
        const bundle = JSON.parse(raw);
        const envelope = compassPilot ? bundle.compass : null;
        if (compassPilot && envelope?.purpose === 'LOCAL_READ_ONLY') {
          return send(200, { ok: true, purpose: envelope.purpose, comparison: compareCandidates(envelope),
            provider: 'simulation', realOrderGate: 'CLOSED',
            simulatedFills: 0 });
        }
        if (compassPilot && (envelope?.purpose !== 'FIXTURE_REPLAY' || envelope.symbol !== 'BTCUSDT'
            || typeof envelope.seriesId !== 'string' || !/^[a-f0-9]{32}$/.test(envelope.seriesId)
            || bundle.strategyId !== 'trend.microtrend.scalper')) {
          return send(400, { ok: false, code: 'DEV_COMPASS_FIXTURE_BINDING_INVALID' });
        }
        const pin = strategyPins.get(bundle.strategyId);
        if (!pin || bundle.revision !== pin.revision || bundle.sourceHash !== pin.sourceHash
          || !Array.isArray(bundle.candles) || !Array.isArray(bundle.decisions)
          || bundle.candles.length !== bundle.decisions.length || !bundle.configHash) {
          return send(400, { ok: false, code: 'DEV_STRATEGY_IDENTITY_OR_BUNDLE_INVALID' });
        }
        if (bundle.candles.some((candle, index) => candle.closed !== true || candle.timeframe !== '1m'
          || candle.closedAt !== bundle.decisions[index].closedAt)
          || bundle.decisions.some((item) => !['NO_ACTION', 'ENTER', 'EXIT'].includes(item.action))) {
          return send(400, { ok: false, code: 'DEV_CLOSED_CANDLE_CONTRACT_INVALID' });
        }
        const runtimeId = `dev-paper:${bundle.strategyId}:${bundle.revision}`
          + (envelope ? `:${envelope.symbol}:${envelope.seriesId}` : '');
        const context = { executionDomain: 'user', userId: 'dev-paper', strategyProductId: bundle.revision,
          runtimeInstanceId: runtimeId, providerId: 'simulation', strategyId: bundle.strategyId };
        const runTable = `CREATE TABLE IF NOT EXISTS core_dev_strategy_paper_runs (
          runtime_id text PRIMARY KEY, strategy_id text NOT NULL, revision text NOT NULL,
          source_hash text NOT NULL, config_hash text NOT NULL, status text NOT NULL,
          position_qty numeric NOT NULL DEFAULT 0)`;
        const eventTable = `CREATE TABLE IF NOT EXISTS core_dev_strategy_paper_events (
          runtime_id text NOT NULL, seq integer NOT NULL, candle_hash text NOT NULL,
          decision_hash text NOT NULL, action text NOT NULL, jev_result text, status text NOT NULL,
          PRIMARY KEY(runtime_id, seq))`;
        await client.query(runTable);
        await client.query(eventTable);
        operationStage = 'load';
        await client.query(`INSERT INTO core_dev_strategy_paper_runs
          (runtime_id,strategy_id,revision,source_hash,config_hash,status) VALUES($1,$2,$3,$4,$5,'PAUSED')
          ON CONFLICT (runtime_id) DO NOTHING`, [runtimeId, bundle.strategyId, bundle.revision, bundle.sourceHash, bundle.configHash]);
        const run = (await client.query('SELECT * FROM core_dev_strategy_paper_runs WHERE runtime_id=$1', [runtimeId])).rows[0];
        if (run.strategy_id !== bundle.strategyId || run.revision !== bundle.revision
          || run.source_hash !== bundle.sourceHash || run.config_hash !== bundle.configHash || run.status !== 'PAUSED') {
          return send(409, { ok: false, code: 'DEV_STRATEGY_RUNTIME_BINDING_OR_STATE_MISMATCH' });
        }
        const oldRows = (await client.query('SELECT * FROM core_dev_strategy_paper_events WHERE runtime_id=$1 ORDER BY seq', [runtimeId])).rows;
        const start = await client.query(`UPDATE core_dev_strategy_paper_runs SET status='ACTIVE'
          WHERE runtime_id=$1 AND status='PAUSED'`, [runtimeId]);
        if (start.rowCount !== 1) return send(409, { ok: false, code: 'DEV_STRATEGY_NOT_PAUSED' });
        operationRuntimeId = runtimeId;
        lifecycle.register({ id: runtimeId, userId: 'dev-paper', strategyProductId: bundle.revision,
          providerId: 'simulation', executionDomain: 'user', status: 'active', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
        operationStage = 'start';
        const session = await paperSessions.requestSession({ id: `${runtimeId}:session`, correlationId: `${runtimeId}:session`,
          tenantId: 'dev-paper', requestedBy: 'offline-dev', context,
          connectorConfig: { providerId: 'simulation', providerType: 'simulation', mode: 'paper',
            connectorName: 'simulation-paper', market: 'BTC-USDT' } });
        if (session.status !== 'active') throw new Error('DEV_PAPER_SESSION_START_FAILED');
        const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
        let position = 0, evaluated = 0, replayed = 0, fills = 0, exits = 0, jev = 0;
        const entryGates = [];
        for (let index = 0; index < bundle.candles.length; index += 1) {
          operationStage = `evaluate-${index}`;
          const candle = bundle.candles[index], decision = bundle.decisions[index];
          const candleHash = digest(candle), decisionHash = digest(decision);
          if (index < oldRows.length) {
            const prior = oldRows[index];
            if (prior.seq !== index || prior.candle_hash !== candleHash || prior.decision_hash !== decisionHash
              || prior.status !== 'COMMITTED') throw new Error('DEV_DUPLICATE_REPLAY_MISMATCH');
            if (prior.action === 'ENTER') position = Number(decision.quantity) * (envelope && decision.side === 'SELL' ? -1 : 1);
            if (prior.action === 'EXIT') position = 0;
            replayed += 1;
            continue;
          }
          if (index !== oldRows.length + evaluated) throw new Error('DEV_CANDLE_GAP');
          await client.query('BEGIN');
          try {
            await client.query(`INSERT INTO core_dev_strategy_paper_events
              (runtime_id,seq,candle_hash,decision_hash,action,jev_result,status)
              VALUES($1,$2,$3,$4,$5,$6,'RESERVED')`, [runtimeId,index,candleHash,decisionHash,decision.action,decision.jevResult ?? null]);
            await client.query('COMMIT');
          } catch (error) { await client.query('ROLLBACK'); throw error; }
          if (decision.action === 'ENTER' || envelope && decision.action === 'EXIT' && position !== 0) {
            const entering = decision.action === 'ENTER';
            operationStage = 'risk-and-simulate';
            const entrySide = { BUY: 'LONG', SELL: 'SHORT' }[decision.side];
            const gate = envelope && entering && position === 0
              ? compassEntryGate(envelope, envelope.symbol, entrySide) : null;
            if (gate) entryGates.push(gate);
            if (entering && (position !== 0 || gate && !gate.allowed)) {
              await client.query(`UPDATE core_dev_strategy_paper_events SET action='NO_ACTION'
                WHERE runtime_id=$1 AND seq=$2 AND status='RESERVED'`, [runtimeId,index]);
              await client.query(`UPDATE core_dev_strategy_paper_events SET status='COMMITTED'
                WHERE runtime_id=$1 AND seq=$2 AND status='RESERVED'`,[runtimeId,index]);
              evaluated += 1;
              continue;
            }
            if (envelope && (!entrySide || !(Number(decision.quantity) > 0 && Number.isFinite(Number(decision.quantity)))
                || !entering && (decision.side !== (position > 0 ? 'SELL' : 'BUY')
                  || Number(decision.quantity) !== Math.abs(position)))) {
              throw new Error('DEV_POSITION_ACK_MISMATCH');
            }
            const requestOrder = { requestId: `${runtimeId}:${index}`, clientOrderId: decision.id,
              providerId: 'simulation', market: 'BTC-USDT', side: decision.side.toLowerCase(),
              orderType: 'market', quantity: decision.quantity };
            if (envelope && (await risk.check({ request: requestOrder })).status !== 'rejected') {
              throw new Error('DEV_REAL_EXECUTION_AUTHORIZED');
            }
            // Recheck after the asynchronous risk boundary, immediately before paper ingestion.
            if (gate && !compassEntryGate(envelope, envelope.symbol, entrySide).allowed) {
              entryGates[entryGates.length - 1] = { allowed: false, reason: 'GATE_CLOSED_BEFORE_INGESTION' };
              await client.query(`UPDATE core_dev_strategy_paper_events SET action='NO_ACTION',status='COMMITTED'
                WHERE runtime_id=$1 AND seq=$2 AND status='RESERVED'`, [runtimeId,index]);
              evaluated += 1;
              continue;
            }
            const result = await paperSessions.ingestOrder(session.id, requestOrder);
            if (result.fills?.length !== 1) throw new Error('DEV_SIMULATION_FILL_MISSING');
            const riskResult = await paperRisk.evaluate({ correlationId: `${runtimeId}:${index}`, tenantId: 'dev-paper',
              executionDomain: 'user', userId: 'dev-paper', providerId: 'simulation', strategyId: bundle.strategyId,
              expectedPrice: result.fills[0].price, runtimeHealth: {state:'healthy'}, providerHealth: {state:'healthy'},
              strategyHealth: {state:'healthy'}, telemetryIngestionQuality: {state:'healthy'},
              fills: result.fills.map((fill) => ({ price:fill.price,quantity:fill.quantity,filledAt:fill.filledAt })) });
            if (riskResult.some((item) => item.authorizedExecution)) throw new Error('DEV_REAL_EXECUTION_AUTHORIZED');
            if (entering) {
              fills += 1;
              position = Number(decision.quantity) * (envelope && decision.side === 'SELL' ? -1 : 1);
            } else {
              exits += 1;
              position = 0;
            }
            await client.query('UPDATE core_dev_strategy_paper_runs SET position_qty=$2 WHERE runtime_id=$1',[runtimeId,position]);
          } else if (envelope && decision.action === 'EXIT') {
            await client.query(`UPDATE core_dev_strategy_paper_events SET action='NO_ACTION'
              WHERE runtime_id=$1 AND seq=$2 AND status='RESERVED'`, [runtimeId,index]);
          } else if (decision.action !== 'NO_ACTION') throw new Error('DEV_STRATEGY_EXIT_REQUIRES_POSITION_RECONCILIATION');
          await client.query(`UPDATE core_dev_strategy_paper_events SET status='COMMITTED'
            WHERE runtime_id=$1 AND seq=$2 AND status='RESERVED'`,[runtimeId,index]);
          if (decision.jevResult) jev += 1;
          evaluated += 1;
        }
        await paperSessions.pause(session.id, 'operator pause after DEV evaluation');
        operationStage = 'pause';
        lifecycle.pause(runtimeId);
        await client.query(`UPDATE core_dev_strategy_paper_runs SET status='PAUSED'
          WHERE runtime_id=$1 AND status='ACTIVE'`,[runtimeId]);
        return send(200,{ok:true,strategyId:bundle.strategyId,revision:bundle.revision,loaded:true,
          started:session.status,evaluated,replayed,simulatedFills:fills,jevObserved:jev,positionQty:String(position),
          ...(envelope ? { entryGates, simulatedExits: exits } : {}),
          paused:lifecycle.get(runtimeId).runtime.status,persistedStatus:'PAUSED',provider:'simulation',realOrderGate:'CLOSED'});
      } catch (error) {
        const safeReasons = new Set(['DEV_POSITION_ACK_MISMATCH','DEV_DUPLICATE_REPLAY_MISMATCH','DEV_CANDLE_GAP',
          'DEV_DUPLICATE_POSITION_ENTRY','DEV_STRATEGY_EXIT_REQUIRES_POSITION_RECONCILIATION',
          'DEV_SIMULATION_FILL_MISSING','DEV_REAL_EXECUTION_AUTHORIZED']);
        const reason = safeReasons.has(error?.message) ? error.message : (error?.code ?? error?.name ?? 'UNKNOWN');
        process.stderr.write(`CORE_DEV_STRATEGY_PAPER_FAILED stage=${operationStage} reason=${reason}\n`);
        if (operationRuntimeId) await client.query(`UPDATE core_dev_strategy_paper_runs SET status='FAILED'
          WHERE runtime_id=$1 AND status='ACTIVE'`, [operationRuntimeId]).catch(() => {});
        return send(503,{ok:false,code:`DEV_STRATEGY_${operationStage.toUpperCase()}_FAILED`,realOrderGate:'CLOSED'});
      }
    }
    return send(404, { error: 'NOT_FOUND' });
  });
  server.listen(4319, '127.0.0.1');
  if (qualificationEnabled && qualificationProfile === 'M15') {
    const refresh = () => { void qualification.getCandidates().catch(() => {}); };
    refresh();
    qualificationTimer = setInterval(refresh, 5000);
    qualificationTimer.unref();
  }
  m1Lifecycle.start();
  process.stdout.write('CORE_DEV_WORKER_READY simulation-only\n');
} catch (error) {
  await provider.disconnect().catch(() => {});
  await bootstrap.shutdown().catch(() => {});
  throw error;
}
const shutdown = async () => { clearInterval(qualificationTimer); await m1Lifecycle.stop(); server.close(); await provider.disconnect(); await bootstrap.shutdown(); };
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
