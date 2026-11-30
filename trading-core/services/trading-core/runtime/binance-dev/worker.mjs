import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { unixTransports } from './unix-transport.mjs';
import { serveGateway } from './gateway.mjs';
import { BinancePilotArtifactSink, BinancePublicMarketDataPilot, BinanceUsdMFuturesPublicClient, BinanceUsdMFuturesPublicWebSocketTransport, binanceDevArtifactSinkOptions, assertBinanceDevSessionAuthorization, assertBinanceDevRuntimeNetworkAdmission } from './compiled.mjs';

export async function collectFixture(session, socketPath, artifactRoot, { transports = unixTransports(socketPath) } = {}) {
  if (session.mode !== 'OFFLINE_FIXTURE') assertBinanceDevRuntimeNetworkAdmission();
  assertBinanceDevSessionAuthorization(session.authorization, 'DEV', Date.parse(session.consumedAt), Object.keys(process.env));
  const remaining = session.plannedDeadline - Date.now();
  if (remaining <= 0) throw new Error('SESSION_DEADLINE_EXPIRED');
  const rawSink = await BinancePilotArtifactSink.create(binanceDevArtifactSinkOptions(artifactRoot, session.authorization.runId));
  const sink = {
    append: (...args) => rawSink.append(...args),
    finalize: (receipt) => rawSink.finalize({ ...receipt, source: { ...receipt.source, environment: 'SYNTHETIC_OFFLINE' }, synthetic: true, qualificationScope: 'DEVELOPMENT_ONLY', authorityMode: 'DEV_LOCAL' }),
  };
  const pilot = new BinancePublicMarketDataPilot({ runId: session.authorization.runId, sink, includeBookTicker: false, stopAfterMs: remaining,
    client: new BinanceUsdMFuturesPublicClient({ transport: transports.rest }),
    transport: new BinanceUsdMFuturesPublicWebSocketTransport(transports.sockets, undefined, false),
  });
  const interrupt = () => { void pilot.stop(Date.now() >= session.plannedDeadline ? 'DURATION_LIMIT' : 'SUPERVISOR_INTERRUPTION'); };
  process.once('SIGTERM', interrupt); process.once('SIGINT', interrupt);
  try { await pilot.start(); return await pilot.waitForStop(); }
  finally { process.removeListener('SIGTERM', interrupt); process.removeListener('SIGINT', interrupt); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [role, file] = process.argv.slice(2);
  if (!['gateway', 'collector'].includes(role) || file !== '/control/session.json') throw new Error('WORKER_ARGUMENTS_DENIED');
  const session = JSON.parse(await readFile(file, 'utf8'));
  if (session.mode !== 'OFFLINE_FIXTURE') assertBinanceDevRuntimeNetworkAdmission();
  assertBinanceDevSessionAuthorization(session.authorization, 'DEV', Date.parse(session.consumedAt), Object.keys(process.env));
  if (role === 'gateway') {
    const gateway = await serveGateway('/gateway/feed.sock', session.mode);
    const close = () => { void gateway.close().then(() => { process.exitCode = 0; }); };
    process.once('SIGTERM', close); process.once('SIGINT', close);
  } else {
    try { await collectFixture(session, '/gateway/feed.sock', '/artifacts'); }
    catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
  }
}
