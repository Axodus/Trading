import { spawn } from 'node:child_process';
import { open, lstat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { prepareSession, loadSession, readJson, heartbeat, finishSession, recoverSession, recoverByIdentity } from './session.mjs';
import { armPhysicalHardStop } from './physical-hard-stop.mjs';
import { DockerSessionAdapter } from './docker-adapter.mjs';

export async function superviseOffline({ root, authorization, image, adapter = new DockerSessionAdapter(image), launchWatchdog, now = Date.now, hardStopOptions = {} }) {
  const session = await prepareSession({ root, authorization, now: now(), environmentVariableNames: Object.keys(process.env) });
  const guard = armPhysicalHardStop(session, adapter, { ...hardStopOptions, now, role: 'supervisor',
    finalize: () => finishSession(session, adapter, 'HARD_STOP', now()) });
  let timer, child, childExit, interrupted = false;
  const interrupt = () => { interrupted = true; void heartbeat(session, 'INTERRUPTED').catch(() => {}); };
  process.once('SIGTERM', interrupt); process.once('SIGINT', interrupt);
  try {
    if (launchWatchdog) ({ child, childExit } = await launchWatchdog(session));
    else {
      const fd = await open(join(session.directory, 'control', 'watchdog.log'), 'ax', 0o600);
      try {
        child = spawn(process.execPath, [new URL('./watchdog.mjs', import.meta.url).pathname, root, authorization.authorizationId, authorization.runId, image],
          { detached: true, stdio: ['ignore', fd.fd, fd.fd], env: { PATH: process.env.PATH, NODE_ENV: 'production' } });
        childExit = new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', (code) => resolve(code)); });
        child.unref();
      } finally { await fd.close(); }
    }
    // Attach rejection immediately while start is in progress.
    let watchdogFailed = false, startupComplete = false;
    childExit.then(() => { watchdogFailed = true; if (!startupComplete) interrupt(); }, () => { watchdogFailed = true; interrupt(); });
    await heartbeat(session, 'STARTING', now());
    timer = setInterval(() => { void heartbeat(session, interrupted ? 'INTERRUPTED' : 'STARTING').catch(() => { interrupted = true; }); }, 500);
    await Promise.race([adapter.start(session), guard.done.then(() => { throw new Error('PHYSICAL_STOP_DURING_START'); })]);
    try { await lstat(join(session.directory, 'control', 'outcome.json')); throw new Error('SESSION_ALREADY_TERMINATED_DURING_START'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (watchdogFailed || interrupted || now() >= session.plannedDeadline) throw new Error('SESSION_START_ABORTED');
    startupComplete = true;
    clearInterval(timer);
    await heartbeat(session, 'RUNNING', now());
    timer = setInterval(() => { void heartbeat(session, interrupted ? 'INTERRUPTED' : 'RUNNING').catch(() => { interrupted = true; }); }, 500);
    await Promise.race([childExit, guard.done]);
    if (guard.fired) return await guard.done;
    try { return await readJson(join(session.directory, 'control', 'outcome.json')); }
    catch { return await finishSession(session, adapter, 'WATCHDOG_INTERRUPTED', now()); }
  } catch (error) {
    if (guard.fired) return await guard.done;
    return await finishSession(session, adapter, 'SUPERVISOR_FAILURE', now());
  } finally {
    guard.cancel(); clearInterval(timer); process.removeListener('SIGTERM', interrupt); process.removeListener('SIGINT', interrupt);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, root, fileOrAuthorization, runIdOrImage, recoveryImage] = process.argv.slice(2);
  try {
    let result;
    if (mode === '--offline-session' && process.argv.length === 6) {
      if (process.getuid() === 0) throw new Error('NON_ROOT_HOST_OPERATOR_REQUIRED');
      const authorization = await readJson(fileOrAuthorization);
      result = await superviseOffline({ root, authorization, image: runIdOrImage });
    } else if (mode === '--recover' && process.argv.length === 7) {
      result = await recoverByIdentity(root, fileOrAuthorization, runIdOrImage, new DockerSessionAdapter(recoveryImage));
    } else throw new Error('SUPERVISOR_ARGUMENTS_DENIED');
    process.stdout.write(JSON.stringify(result) + '\n'); process.exitCode = result.result === 'COMPLETED' ? 0 : 1;
  } catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1; }
}
