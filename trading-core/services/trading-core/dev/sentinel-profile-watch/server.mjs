import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { createProfileWatch, loadFixture, ProfileWatchStore } from './profile-watch.mjs';

const here = dirname(fileURLToPath(import.meta.url));

export async function startProfileWatchServer({ stateDirectory, fixturePath = join(here, 'fixture.json'),
  port = 4177, clock = Date.now, scheduleIntervalMs = null } = {}) {
  if (scheduleIntervalMs !== null && (!Number.isSafeInteger(scheduleIntervalMs) || scheduleIntervalMs < 100)) {
    throw new Error('SCHEDULE_INTERVAL_INVALID');
  }
  const fixture = await loadFixture(fixturePath);
  const store = new ProfileWatchStore(stateDirectory);
  await store.initialize();
  const watch = createProfileWatch({ store, fixture, clock });
  const html = await readFile(join(here, 'index.html'));
  let scheduleFailure = null;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const send = (code, value) => {
      response.writeHead(code, { 'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      response.end(`${JSON.stringify(value)}\n`);
    };
    try {
      if (request.method === 'GET' && url.pathname === '/') {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'" });
        response.end(html);
      } else if (request.method === 'GET' && url.pathname === '/api/state') {
        if (url.searchParams.get('profile') !== 'M30') return send(400, { error: 'PROFILE_NOT_AVAILABLE' });
        send(200, { ...await watch.getState(), scheduleFailure });
      } else if (request.method === 'POST' && url.pathname === '/api/refresh') {
        if (url.searchParams.get('profile') !== 'M30') return send(400, { error: 'PROFILE_NOT_AVAILABLE' });
        if (request.headers.origin !== `http://127.0.0.1:${server.address().port}`) {
          return send(403, { error: 'ORIGIN_NOT_ALLOWED' });
        }
        const result = await watch.runCycle('MANUAL');
        send(200, { cycle: result.status, state: { ...await watch.getState(), scheduleFailure } });
      } else send(404, { error: 'NOT_FOUND' });
    } catch (error) {
      const message = String(error?.message ?? error);
      send(message === 'CYCLE_ALREADY_RUNNING_OR_UNRECOVERED' ? 409 : 422, { error: message });
    }
  });
  await new Promise((ready, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', ready);
  });
  let timer = null;
  if (scheduleIntervalMs !== null) {
    timer = setInterval(() => {
      watch.tick(clock()).catch((error) => {
        scheduleFailure = String(error?.message ?? error);
        process.stderr.write(`SENTINEL_PROFILE_WATCH_SCHEDULE_FAILED ${scheduleFailure}\n`);
        clearInterval(timer);
        timer = null;
      });
    }, scheduleIntervalMs);
  }
  return { server, watch, fixture, address: `http://127.0.0.1:${server.address().port}`,
    close: async () => { if (timer) clearInterval(timer); await new Promise((done) => server.close(done)); } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const value = (flag) => { const index = args.indexOf(flag); return index < 0 ? undefined : args[index + 1]; };
  const stateDirectory = value('--state-dir');
  const fixturePath = value('--fixture') ?? join(here, 'fixture.json');
  const port = value('--port') === undefined ? 4177 : Number(value('--port'));
  const interval = value('--schedule-interval-ms');
  if (!stateDirectory || !stateDirectory.startsWith('/') || !Number.isInteger(port) || port < 0 || port > 65535
    || args.some((arg, index) => arg.startsWith('--') && !['--state-dir', '--fixture', '--port', '--schedule-interval-ms'].includes(arg)
      || index % 2 === 1 && arg.startsWith('--'))) {
    process.stderr.write('usage: node server.mjs --state-dir /private/dev-state [--fixture /offline/fixture.json] [--port 4177] [--schedule-interval-ms 1000]\n');
    process.exitCode = 2;
  } else {
    const app = await startProfileWatchServer({ stateDirectory, fixturePath, port,
      scheduleIntervalMs: interval === undefined ? null : Number(interval) });
    process.stdout.write(`SENTINEL_PROFILE_WATCH_DEV_READY ${app.address} source=FIXED_SYNTHETIC profile=M30\n`);
    const stop = async () => { await app.close(); process.exit(0); };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  }
}
