import assert from 'node:assert/strict';
import { it, describe } from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtemp, chmod, readFile, writeFile, readdir, rm, truncate, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { admittedTarget, createGatewayHandler, createLiveUpstream, createFixtureUpstream, PublicFrameDecoder, serveGateway } from '../runtime/binance-dev/gateway.mjs';
import { unixTransports } from '../runtime/binance-dev/unix-transport.mjs';
import { collectFixture } from '../runtime/binance-dev/worker.mjs';
import { prepareSession, loadSession, heartbeat, finishSession, recoverSession, watchSession, deadlines, readJson, verifyArtifacts, recoverByIdentity, sessionProject } from '../runtime/binance-dev/session.mjs';
import { createHash } from 'node:crypto';
import { DockerSessionAdapter, assertLaunchWindow } from '../runtime/binance-dev/docker-adapter.mjs';
import { PHYSICAL_STOP_BUDGET_MS } from '../runtime/binance-dev/physical-hard-stop.mjs';
import { superviseOffline } from '../runtime/binance-dev/supervisor.mjs';
import { BinancePilotArtifactSink, BinanceDevSessionLedger } from '../runtime/binance-dev/compiled.mjs';
const time = Date.parse('2026-11-30T12:00:00.000Z');
const auth = (changes = {}) => ({ schemaVersion: '1', authorizationId: 'a1', runId: 'r1', environment: 'DEV', profile: 'DEV_PUBLIC_DATA', authorityMode: 'DEV_LOCAL', qualificationScope: 'DEVELOPMENT_ONLY', issuedAt: '2026-11-30T11:59:00.000Z', expiresAt: '2026-11-30T13:00:00.000Z', durationMs: 1000, ...changes });
async function fixture(work) { const root = await mkdtemp(join(tmpdir(), 'axodus-md03-')); await chmod(root, 0o700); try { return await work(root); } finally { await rm(root, { recursive: true, force: true }); } }
class Adapter {
  state = { collector: 'running', gateway: 'running', exitCode: 0 }; cleanups = 0; stops = 0; starts = 0;
  async forceStop() { this.state.collector = 'absent'; this.state.gateway = 'absent'; }
  async start() { this.starts++; }
  async inspect() { return { ...this.state }; }
  async stopCollector() { this.stops++; this.state.collector = 'exited'; }
  async cleanup() { this.cleanups++; this.state.collector = 'absent'; this.state.gateway = 'absent'; }
}
async function sealed(session, changes = {}) {
  const sink = await BinancePilotArtifactSink.create({ artifactRoot: join(session.directory, 'artifacts'), runId: session.authorization.runId, maxTotalBytes: 100000, maxFileBytes: 50000, maxRecordBytes: 10000 });
  await sink.append('raw', 'BTCUSDT', 'depth', { fixture: true });
  return sink.finalize({ schemaVersion: '1', runId: session.authorization.runId, synthetic: true, terminationReason: 'DURATION_LIMIT', source: { environment: 'SYNTHETIC_OFFLINE' }, counts: { 'raw:aggtrade': 1 }, symbolValidity: { BTCUSDT: 'LIVE', ETHUSDT: 'LIVE' }, integrity: 'COMPLETE', ...changes });
}
class Response extends EventEmitter {
  writes = []; status = 0; backpressure = false;
  writeHead(status) { this.status = status; }
  end(text) { if (text) this.writes.push(text); this.emit('close'); }
  write(text) { this.writes.push(text); return !this.backpressure; }
  destroy() { this.emit('close'); }
}

describe('DEV integration 03 — offline contracts and lifecycle', () => {
  it('denies absolute proxy URLs, CONNECT, headers, credential/query injection and route bypass', () => {
    assert.equal(admittedTarget('GET', '/fapi/v1/depth?symbol=BTCUSDT&limit=1000'), 'https://fapi.binance.com/fapi/v1/depth?symbol=BTCUSDT&limit=1000');
    for (const path of ['https://evil.test/', '//evil.test/', '/fapi/v1/order', '/public/stream?streams=btcusdt@bookTicker', '/fapi/v1/depth?symbol=BTCUSDT&limit=1000&url=https://evil.test/']) assert.throws(() => admittedTarget('GET', path));
    assert.throws(() => admittedTarget('CONNECT', '/public/stream?streams=btcusdt@depth@100ms'));
    for (const name of ['authorization', 'cookie', 'x-mbx-apikey', 'proxy-authorization', 'content-length', 'transfer-encoding']) assert.throws(() => admittedTarget('GET', '/fapi/v1/depth?symbol=BTCUSDT&limit=1000', { [name]: 'fixture' }));
    assert.throws(() => unixTransports('/tmp/fixture').sockets.connect('wss://evil.test/public/stream?streams=btcusdt@depth@100ms'));
  });
  it('enforces gateway snapshot/stream budgets and bounded backpressure', async () => {
    let calls = 0, closed = 0;
    const handler = createGatewayHandler({ async snapshot() { calls++; return '{}'; }, stream(_target, emit) { queueMicrotask(() => emit({ type: 'MESSAGE', data: '{}' })); return { close() { closed++; } }; } });
    for (let i = 0; i < 5; i++) { const res = new Response(); await handler({ method: 'GET', url: '/fapi/v1/depth?symbol=BTCUSDT&limit=1000', headers: {} }, res); assert.equal(res.status, i < 4 ? 200 : 429); }
    assert.equal(calls, 4);
    const responses = [];
    for (let i = 0; i < 3; i++) { const res = new Response(); responses.push(res); await handler({ method: 'GET', url: '/market/stream?streams=btcusdt@aggTrade', headers: {} }, res); assert.equal(res.status, i < 2 ? 200 : 429); }
    responses[0].backpressure = true;
    // A separate handler exercises immediate failure without accumulating buffers.
    const slow = new Response(); slow.backpressure = true;
    await createGatewayHandler({ stream(_target, emit) { queueMicrotask(() => emit({ type: 'OPEN' })); return { close() { closed++; } }; } })({ method: 'GET', url: '/market/stream?streams=btcusdt@aggTrade', headers: {} }, slow);
    assert.ok(closed >= 1); responses.forEach((res) => res.destroy());
  });
  it('refuses upstream redirects rather than following an allowed-host redirect to another destination', async () => {
    let calls = 0; const events = [];
    const request = (_target, options, callback) => {
      calls++; assert.equal(options.rejectUnauthorized, true); assert.equal(options.headers.Authorization, undefined);
      const req = new EventEmitter(); req.destroy = () => {}; req.end = () => {
        const res = new EventEmitter(); res.statusCode = 302; res.headers = { location: 'https://evil.test/' }; res.resume = () => {};
        if (callback) { callback(res); queueMicrotask(() => res.emit('end')); } else queueMicrotask(() => req.emit('response', res));
      }; return req;
    };
    const upstream = createLiveUpstream({ request });
    await assert.rejects(() => upstream.snapshot('https://fapi.binance.com/fapi/v1/depth?symbol=BTCUSDT&limit=1000'));
    upstream.stream('wss://fstream.binance.com/market/stream?streams=btcusdt@aggTrade', (event) => events.push(event));
    await Promise.resolve(); assert.equal(calls, 2); assert.equal(events[0].type, 'ERROR');
    assert.throws(() => upstream.snapshot('https://evil.test/')); assert.equal(calls, 2);
  });
  it('reassembles fragmented upstream text with ping and rejects masked, binary, oversized or invalid frames', () => {
    const text = [], controls = []; const decoder = new PublicFrameDecoder((s) => text.push(s), (op) => controls.push(op));
    decoder.push(Buffer.from([0x01, 2, 65, 66, 0x89, 0, 0x80, 1, 67]));
    assert.deepEqual(text, ['ABC']); assert.deepEqual(controls, [9]);
    for (const bytes of [[0x81, 0x80], [0x82, 0], [0x80, 0], [0x09, 0], [0x81, 127, 0, 0, 0, 0, 1, 0, 0, 0]]) assert.throws(() => new PublicFrameDecoder(() => {}, () => {}).push(Buffer.from(bytes)));
  });
  it('never enables a live gateway from the delivered offline API', async () => { await assert.rejects(() => serveGateway('/tmp/unused.sock', 'DEV_PUBLIC_DATA'), /BLOCKED_RUNTIME/); });
  it('preserves 1800s planned versus 1920s hard stop and never resets persisted deadlines', async () => fixture(async (root) => {
    const authorization = auth({ durationMs: 1800000 });
    const session = await prepareSession({ root, authorization, now: time });
    assert.equal(session.plannedDeadline - time, 1800000); assert.equal(session.hardDeadline - time, 1920000);
    const recovered = await loadSession(root, 'a1', 'r1'); assert.equal(recovered.hardDeadline, session.hardDeadline);
    assert.equal(deadlines(session.consumedAt, authorization).hardDeadline, session.hardDeadline);
  }));
  it('reserves once globally, rejects concurrent sessions and keeps consumed authority unavailable after cleanup', async () => fixture(async (root) => {
    const results = await Promise.allSettled([prepareSession({ root, authorization: auth(), now: time }), prepareSession({ root, authorization: auth(), now: time })]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    const session = results.find((r) => r.status === 'fulfilled').value;
    await assert.rejects(() => prepareSession({ root, authorization: auth({ authorizationId: 'a2', runId: 'r2' }), now: time }), /EEXIST/);
    await recoverSession(session, new Adapter(), time + 100);
    await assert.rejects(() => prepareSession({ root, authorization: auth(), now: time + 200 }), /EEXIST/);
  }));
  it('rejects PRE_PROD and live mode before ledger/worker side effects', async () => fixture(async (root) => {
    await assert.rejects(() => prepareSession({ root, authorization: auth(), now: time, targetEnvironment: 'PRE_PROD' }));
    await assert.rejects(() => prepareSession({ root, authorization: auth(), now: time, mode: 'LIVE' }));
    assert.deepEqual(await readdir(root), []);
  }));
  it('registers successful fixture completion only with verified artifacts and idempotent scoped cleanup', async () => fixture(async (root) => {
    const session = await prepareSession({ root, authorization: auth(), now: time }), adapter = new Adapter();
    await sealed(session); const outcome = await finishSession(session, adapter, 'NORMAL_EXIT', time + 1000);
    assert.equal(outcome.result, 'COMPLETED'); assert.equal(outcome.integrity.valid, true);
    const again = await recoverSession(session, adapter, time + 2000); assert.deepEqual(again, outcome);
    assert.equal(adapter.cleanups, 2); assert.equal(adapter.starts, 0);
  }));
  it('detects SHA-256 corruption and refuses success for partial artifacts', async () => fixture(async (root) => {
    const session = await prepareSession({ root, authorization: auth(), now: time }); await sealed(session);
    const path = join(session.directory, 'artifacts', 'r1', 'raw-BTCUSDT-depth-0000.ndjson'); await writeFile(path, '{}\n');
    assert.equal((await verifyArtifacts(session)).valid, false);
    assert.equal((await finishSession(session, new Adapter(), 'NORMAL_EXIT', time + 1000)).result, 'FAILED');
  }));
  it('classifies interruption as failure even if a complete receipt exists', async () => fixture(async (root) => {
    const session = await prepareSession({ root, authorization: auth(), now: time }); await sealed(session);
    assert.equal((await recoverSession(session, new Adapter(), time + 500)).result, 'FAILED');
    await assert.rejects(() => new BinanceDevSessionLedger(join(root, 'ledger')).consume(auth(), 'DEV', time));
  }));
  it('keeps the global lock when cleanup fails and never rewrites failure as success on retry', async () => fixture(async (root) => {
    const session = await prepareSession({ root, authorization: auth(), now: time }), adapter = new Adapter();
    adapter.cleanup = async () => { throw new Error('fixture-cleanup-failure'); };
    assert.equal((await finishSession(session, adapter, 'NORMAL_EXIT', time + 1000)).result, 'CLEANUP_FAILED');
    assert.equal((await readJson(join(root, 'active.json'))).token, session.token);
    const retry = await recoverSession(session, new Adapter(), time + 2000); assert.equal(retry.result, 'CLEANUP_FAILED');
    await assert.rejects(() => readFile(join(root, 'active.json')), /ENOENT/);
  }));
  it('recovers CLEANUP_FAILED resources while preserving the original terminal and writing a separate recovery receipt', async () => fixture(async (root) => {
    const session = await prepareSession({ root, authorization: auth(), now: time });
    const original = await finishSession(session, { async cleanup() { throw new Error('removal in progress'); } }, 'HARD_STOP', time + 100);
    assert.equal(original.result, 'CLEANUP_FAILED');
    const originalBytes = await readFile(join(session.directory, 'control', 'outcome.json'));
    await recoverSession(session, new Adapter(), time + 200);
    await recoverSession(session, new Adapter(), time + 300);
    assert.deepEqual(await readFile(join(session.directory, 'control', 'outcome.json')), originalBytes);
    const receipts = (await readdir(join(session.directory, 'control'))).filter((name) => name.startsWith('recovery-'));
    assert.equal(receipts.length, 2);
    for(const name of receipts){
      const receipt = await readJson(join(session.directory, 'control', name));
      assert.equal(receipt.originalSessionResult, 'CLEANUP_FAILED');
      assert.equal(receipt.recoveryResult, 'PASS_RECOVERY');
      assert.equal(receipt.resourcesAbsent, true);
      assert.equal(receipt.terminalPreserved, true);
    }
    assert.equal((await readJson(join(root, 'ledger', 'terminal-a1.json'))).result, 'CLEANUP_FAILED');
  }));
  it('terminates on supervisor heartbeat loss independently of the collector', async () => fixture(async (root) => {
    const session = await prepareSession({ root, authorization: auth({ durationMs: 10000 }), now: time });
    const outcome = await watchSession(session, new Adapter(), { now: () => time + 3000, monotonic: () => 0 });
    assert.equal(outcome.reason, 'SUPERVISOR_HEARTBEAT_LOST'); assert.equal(outcome.result, 'FAILED');
  }));
  it('applies hard stop from original deadline even when wall clock rolls backwards', async () => fixture(async (root) => {
    const session = await prepareSession({ root, authorization: auth(), now: time }); let tick = 0;
    const outcome = await watchSession(session, new Adapter(), { now: () => time, monotonic: () => tick++ ? session.hardDeadline - time - PHYSICAL_STOP_BUDGET_MS : 0 });
    assert.equal(outcome.result, 'HARD_STOP');
  }));
  it('fails closed on 1.75 GiB usage observed by the external watchdog', async () => fixture(async (root) => {
    const session = await prepareSession({ root, authorization: auth(), now: time });
    const path = join(session.directory, 'artifacts', 'sparse-fixture'); await writeFile(path, ''); await truncate(path, 1879048192);
    const outcome = await watchSession(session, new Adapter(), { now: () => time, monotonic: () => 0 }); assert.equal(outcome.reason, 'DISK_WATCHDOG'); assert.equal(outcome.result, 'FAILED');
  }));
  it('drains planned completion and records abnormal collector exit without success', async () => fixture(async (root) => {
    const session = await prepareSession({ root, authorization: auth(), now: time }), adapter = new Adapter(); await sealed(session);
    await heartbeat(session, 'RUNNING', time); let clock = time + 1000;
    const outcome = await watchSession(session, adapter, { now: () => clock, monotonic: () => 0, sleep: async () => { clock += 100; } });
    assert.equal(adapter.stops, 1); assert.equal(outcome.result, 'COMPLETED');
  }));
  it('recovers a durable outcome when the supervisor dies before committing ledger terminal', async () => fixture(async (root) => {
    const session = await prepareSession({ root, authorization: auth(), now: time });
    const outcome = { project: session.project, token: session.token, reason: 'COLLECTOR_INTERRUPTED', result: 'FAILED', stoppedAt: new Date(time + 100).toISOString(), cleanup: true };
    await writeFile(join(session.directory, 'control', 'outcome.json'), JSON.stringify(outcome));
    assert.deepEqual(await recoverSession(session, new Adapter(), time + 200), outcome);
    assert.equal((await readJson(join(root, 'ledger', 'terminal-a1.json'))).result, 'FAILED');
  }));
  it('integrates supervisor consumption/start/watchdog/terminal and refuses a reused session', async () => fixture(async (root) => {
    const adapter = new Adapter(); let session;
    const launchWatchdog = async (value) => {
      session = value;
      return { child: {}, childExit: new Promise((resolve) => { setTimeout(async () => { await finishSession(value, adapter, 'COLLECTOR_INTERRUPTED', time + 500); resolve(1); }, 30); }) };
    };
    const result = await superviseOffline({ root, authorization: auth(), image: 'fixture', adapter, launchWatchdog, now: () => time });
    assert.equal(result.result, 'FAILED'); assert.equal(adapter.starts, 1);
    await assert.rejects(() => superviseOffline({ root, authorization: auth(), image: 'fixture', adapter, launchWatchdog, now: () => time + 1000 }));
    assert.equal((await readJson(join(root, 'ledger', 'terminal-a1.json'))).result, 'FAILED');
  }));
  it('integrates the worker through its Unix transport and gateway using an in-memory HTTP boundary', async () => fixture(async (root) => {
    const start = Date.now();
    const authorization = auth({ issuedAt: new Date(start - 1000).toISOString(), expiresAt: new Date(start + 120000).toISOString(), durationMs: 350 });
    const session = await prepareSession({ root, authorization, now: start });
    const handler = createGatewayHandler(createFixtureUpstream()), requests = [];
    const request = (options, callback) => {
      assert.equal(options.socketPath, '/fixture/feed.sock'); assert.equal(options.hostname, undefined); requests.push(options.path);
      const req = new EventEmitter(), response = new EventEmitter(), server = new EventEmitter();
      response.setEncoding = () => {}; response.headers = {}; response.destroy = () => server.emit('close');
      server.writeHead = (code, headers = {}) => { response.statusCode = code; response.headers = headers; callback(response); };
      server.write = (text) => { response.emit('data', options.path.startsWith('/fapi/') ? Buffer.from(text) : text); return true; };
      server.end = (text) => { if (text) server.write(text); response.emit('end'); response.emit('close'); server.emit('close'); };
      server.destroy = () => { response.emit('close'); server.emit('close'); };
      req.end = () => { queueMicrotask(() => { void handler({ method: options.method, url: options.path, headers: options.headers ?? {} }, server); }); };
      req.destroy = () => server.destroy();
      return req;
    };
    const transports = unixTransports('/fixture/feed.sock', { request });
    await collectFixture(session, '/fixture/feed.sock', join(session.directory, 'artifacts'), { transports });
    assert.equal(requests.length, 4); // two streams, two REST snapshots, no fallback
    const integrity = await verifyArtifacts(session); assert.equal(integrity.valid, true); assert.equal(integrity.booksLive, true); assert.equal(integrity.hasTrades, true);
    assert.equal((await finishSession(session, new Adapter(), 'NORMAL_EXIT')).result, 'COMPLETED');
  }));
  it('recovers interruption between consumption and manifest publication without permitting replay', async () => fixture(async (root) => {
    await mkdir(join(root, 'ledger'), { mode: 0o700 }); await mkdir(join(root, 'sessions'), { mode: 0o700 });
    await new BinanceDevSessionLedger(join(root, 'ledger')).consume(auth(), 'DEV', time);
    const project = sessionProject(auth());
    await writeFile(join(root, 'active.json'), JSON.stringify({ project, token: 'orphan-fixture', authorizationId: 'a1', runId: 'r1' }));
    const adapter = new Adapter(), result = await recoverByIdentity(root, 'a1', 'r1', adapter, time + 100);
    assert.equal(result.result, 'FAILED'); assert.equal(result.ledgerTerminalRecorded, true);
    assert.deepEqual(await recoverByIdentity(root, 'a1', 'r1', adapter, time + 200), result);
    await assert.rejects(() => prepareSession({ root, authorization: auth(), now: time + 500 }), /EEXIST/);
  }));
  it('handles watchdog process loss after startup as failure and cleans the session', async () => fixture(async (root) => {
    const adapter = new Adapter();
    const result = await superviseOffline({ root, authorization: auth(), image: 'fixture', adapter, now: () => time,
      launchWatchdog: async () => ({ child: {}, childExit: new Promise((resolve) => setTimeout(() => resolve(137), 25)) }) });
    assert.equal(result.reason, 'WATCHDOG_INTERRUPTED'); assert.equal(result.result, 'FAILED'); assert.equal(adapter.cleanups, 1);
  }));
  it('publishes a single complete terminal atomically when finalizers race', async () => fixture(async (root) => {
    const session = await prepareSession({ root, authorization: auth(), now: time }); await sealed(session);
    const outcomes = await Promise.all([finishSession(session, new Adapter(), 'NORMAL_EXIT', time + 1000), finishSession(session, new Adapter(), 'NORMAL_EXIT', time + 1000)]);
    assert.deepEqual(outcomes[0], outcomes[1]); assert.equal(outcomes[0].result, 'COMPLETED');
  }));
  it('refuses success on abnormal exit, incomplete books, partial receipt and the 2 GiB ceiling', async () => {
    await fixture(async (root) => {
      const session = await prepareSession({ root, authorization: auth(), now: time }), adapter = new Adapter();
      await heartbeat(session, 'RUNNING', time); adapter.state.collector = 'exited'; adapter.state.exitCode = 137;
      assert.equal((await watchSession(session, adapter, { now: () => time, monotonic: () => 0 })).reason, 'COLLECTOR_INTERRUPTED');
    });
    await fixture(async (root) => {
      const session = await prepareSession({ root, authorization: auth(), now: time }); await sealed(session, { integrity: 'PARTIAL' });
      assert.equal((await finishSession(session, new Adapter(), 'NORMAL_EXIT', time + 1000)).result, 'FAILED');
    });
    await fixture(async (root) => {
      const session = await prepareSession({ root, authorization: auth(), now: time }); await sealed(session, { symbolValidity: { BTCUSDT: 'BOOTSTRAPPED', ETHUSDT: 'LIVE' } });
      assert.equal((await finishSession(session, new Adapter(), 'NORMAL_EXIT', time + 1000)).result, 'FAILED');
    });
    await fixture(async (root) => {
      const session = await prepareSession({ root, authorization: auth(), now: time });
      const path = join(session.directory, 'artifacts', 'sparse-fixture'); await writeFile(path, ''); await truncate(path, 2147483648);
      assert.equal((await watchSession(session, new Adapter(), { now: () => time, monotonic: () => 0 })).reason, 'ARTIFACT_CEILING');
    });
  });
  it('initiates hard stop even while a Docker observation promise never resolves', async () => fixture(async (root) => {
    const session = await prepareSession({ root, authorization: auth(), now: time }), adapter = new Adapter();
    adapter.inspect = () => new Promise(() => {});
    const outcome = await watchSession(session, adapter, { now: () => time, monotonic: () => 0, setTimer: (callback) => { queueMicrotask(callback); return 1; }, clearTimer: () => {} });
    assert.equal(outcome.result, 'HARD_STOP'); assert.equal(adapter.cleanups, 1);
  }));
  it('validates upstream WebSocket handshake and emits masked pongs without forwarding caller headers', async () => {
    let socket, options; const events = [], writes = [];
    const request = (_target, input) => {
      options = input; const req = new EventEmitter(); req.destroy = () => {}; req.setTimeout = () => {};
      req.end = () => queueMicrotask(() => {
        socket = new EventEmitter(); socket.setTimeout = () => {}; socket.destroy = () => {}; socket.write = (value) => writes.push(value);
        const accept = createHash('sha1').update(input.headers['Sec-WebSocket-Key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
        req.emit('upgrade', { statusCode: 101, headers: { upgrade: 'websocket', 'sec-websocket-accept': accept } }, socket, Buffer.from([0x81, 2, 123, 125]));
      }); return req;
    };
    const connection = createLiveUpstream({ request }).stream('wss://fstream.binance.com/market/stream?streams=btcusdt@aggTrade', (event) => events.push(event));
    await Promise.resolve(); assert.deepEqual(events.map((event) => event.type), ['OPEN', 'MESSAGE']); assert.equal(events[1].data, '{}');
    socket.emit('data', Buffer.from([0x89, 0])); assert.equal(writes[0][0], 0x8a); assert.equal(writes[0][1], 0x80);
    assert.equal(options.rejectUnauthorized, true); assert.equal(options.headers.Authorization, undefined); connection.close();
  });
  it('fences every Docker launch after terminal publication or expiration', async () => fixture(async (root) => {
    const session = await prepareSession({ root, authorization: auth(), now: time });
    await assertLaunchWindow(session, time);
    await assert.rejects(() => assertLaunchWindow(session, time + 1000), /LAUNCH_WINDOW_CLOSED/);
    await finishSession(session, new Adapter(), 'SUPERVISOR_INTERRUPTED', time + 100);
    await assert.rejects(() => assertLaunchWindow(session, time + 100));
  }));
  it('rejects cleanup of foreign containers before destructive Docker commands', async () => {
    const calls = [], id = 'a'.repeat(64), project = 'axodus-md-fixture';
    const adapter = new DockerSessionAdapter('sha256:' + '0'.repeat(64), async (args) => { calls.push(args); return { stdout: args[0] === 'ps' ? id : JSON.stringify([{ Config: { Labels: { 'axodus.session': 'foreign' } }, State: {} }]) }; });
    await assert.rejects(() => adapter.cleanup({ project }), /OWNERSHIP_MISMATCH/);
    assert.equal(calls.some((args) => args[0] === 'rm'), false);
  });
  it('reconciles a concurrent removal within the existing bounded cleanup window', async () => {
    let exists = true, removals = 0, polls = 0, clock = 0;
    const id = 'c'.repeat(64), project = 'axodus-md-race';
    const run = async (args) => {
      if (args[0] === 'ps' && args[1] === '-aq') return { stdout: exists ? id : '' };
      if (args[0] === 'inspect') return { stdout: JSON.stringify([{ Id: id, Image: 'sha256:' + 'a'.repeat(64), Config: { Labels: {
        'axodus.session': project, 'com.docker.compose.project': project, 'com.docker.compose.service': 'collector'
      } }, State: { Status: 'running', ExitCode: 0 } }]) };
      if (args[0] === 'rm') { removals++; if (removals === 1) throw Object.assign(new Error('removal in progress'), { stderr: 'removal in progress' }); exists = false; return { stdout: id }; }
      if (args[0] === 'ps' && args.includes('--format')) {
        polls++;
        return { stdout: exists ? JSON.stringify({ ID: id, Labels: `axodus.session=${project},com.docker.compose.project=${project}` }) : '' };
      }
      throw new Error(`unexpected ${args.join(' ')}`);
    };
    const trace = { commands: [] };
    const adapter = new DockerSessionAdapter('sha256:' + 'a'.repeat(64), run, () => clock,
      { monotonic: () => clock, sleep: async (ms) => { clock += ms; } });
    await adapter.forceStop({ project, hardDeadline: 10000 }, trace);
    assert.equal(trace.resourcesAbsent, true); assert.equal(trace.remainingIds.length, 0);
    assert.ok(polls >= 2); assert.equal(removals, 2);
  });
  it('accepts independently inventoried absence when a peer finishes before inspection', async () => {
    const id='d'.repeat(64), project='axodus-md-peer-finished'; let rmCalled=false;
    const adapter=new DockerSessionAdapter('sha256:'+'a'.repeat(64), async (args) => {
      if(args[0]==='ps' && args[1]==='-aq')return {stdout:id};
      if(args[0]==='inspect')throw Object.assign(new Error('No such container'),{stderr:'No such container'});
      if(args[0]==='ps' && args.includes('--format'))return {stdout:''};
      if(args[0]==='rm'){rmCalled=true;throw new Error('must not remove uninspected identity');}
      throw new Error('unexpected command');
    });
    const trace={commands:[]};
    await adapter.forceStop({project,hardDeadline:Date.now()+10000},trace);
    assert.equal(trace.resourcesAbsent,true);assert.equal(rmCalled,false);
  });
});
