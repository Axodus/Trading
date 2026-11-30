// Synthetic local IPC qualification. Never creates a public upstream.
import { mkdtemp, chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareSession, heartbeat, finishSession, verifyArtifacts } from './session.mjs';
import { serveGateway } from './gateway.mjs';
import { collectFixture } from './worker.mjs';
const root = await mkdtemp(join(tmpdir(), 'axodus-ipc03-'));
await chmod(root, 0o700);
let gateway;
try {
  const now = Date.now();
  const authorization = { schemaVersion: '1', authorizationId: 'ipc-fixture', runId: 'ipc-fixture', environment: 'DEV', profile: 'DEV_PUBLIC_DATA', authorityMode: 'DEV_LOCAL', qualificationScope: 'DEVELOPMENT_ONLY', issuedAt: new Date(now - 1000).toISOString(), expiresAt: new Date(now + 60000).toISOString(), durationMs: 800 };
  const session = await prepareSession({ root, authorization, now });
  const socket = join(session.directory, 'gateway', 'feed.sock');
  gateway = await serveGateway(socket);
  await heartbeat(session, 'RUNNING');
  await collectFixture(session, socket, join(session.directory, 'artifacts'));
  const integrity = await verifyArtifacts(session);
  if (!integrity.valid || !integrity.booksLive || !integrity.hasTrades) throw new Error('IPC_INTEGRITY_FAILED:' + JSON.stringify(integrity));
  const outcome = await finishSession(session, { async cleanup() { await gateway.close(); gateway = undefined; } }, 'NORMAL_EXIT');
  if (outcome.result !== 'COMPLETED') throw new Error('IPC_TERMINAL_FAILED:' + JSON.stringify(outcome));
  process.stdout.write(JSON.stringify({ scope: 'OFFLINE_FIXTURE', network: 'UNIX_SOCKET_ONLY', outcome }) + '\n');
} catch (error) { process.stderr.write(JSON.stringify({ scope: 'OFFLINE_FIXTURE', code: error.code, error: error.message }) + '\n'); process.exitCode = 1; }
finally { if (gateway) await gateway.close(); await rm(root, { recursive: true, force: true }); }
