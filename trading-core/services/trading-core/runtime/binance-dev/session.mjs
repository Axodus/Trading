import { constants, createReadStream } from 'node:fs';
import { mkdir, lstat, realpath, open, readFile, readdir, rename, unlink, link } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { armPhysicalHardStop, requirePhysicalLaunchWindow } from './physical-hard-stop.mjs';
import { BINANCE_DEV_RUNTIME_CONTRACT as contract, assertBinanceDevSessionAuthorization, BinanceDevSessionLedger } from './compiled.mjs';

export async function safeDirectory(path, create = false) {
  if (!path.startsWith('/') || resolve(path) !== path) throw new Error('SESSION_ROOT_NOT_CANONICAL');
  if (create) { try { await mkdir(path, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; } }
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o777) !== 0o700 || await realpath(path) !== path) throw new Error('SESSION_ROOT_UNSAFE');
}
export async function readJson(path) {
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { const stat = await fd.stat(); if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('SESSION_JSON_UNSAFE'); return JSON.parse(await fd.readFile('utf8')); }
  finally { await fd.close(); }
}
async function durableJson(path, value, exclusive = false) {
  const temp = `${path}.${randomUUID()}.tmp`;
  const fd = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await fd.writeFile(JSON.stringify(value) + '\n'); await fd.sync(); } finally { await fd.close(); }
  if (exclusive) { try { await link(temp, path); } finally { await unlink(temp); } }
  else await rename(temp, path);
  const parent = await open(resolve(path, '..'), constants.O_RDONLY | constants.O_DIRECTORY);
  try { await parent.sync(); } finally { await parent.close(); }
}

export function sessionProject(authorization) {
  return 'axodus-md-' + createHash('sha256').update(authorization.authorizationId + '\0' + authorization.runId).digest('hex').slice(0, 24);
}
export function deadlines(consumedAt, authorization) {
  const start = Date.parse(consumedAt);
  if (!Number.isFinite(start)) throw new Error('SESSION_CONSUMPTION_TIME_INVALID');
  return { consumedAt, plannedDeadline: start + authorization.durationMs,
    hardDeadline: Math.min(start + authorization.durationMs + 120000, start + contract.independentHardStopMs, Date.parse(authorization.expiresAt)) };
}

export async function prepareSession({ root, authorization, now = Date.now(), targetEnvironment = 'DEV', environmentVariableNames = [], mode = 'OFFLINE_FIXTURE' }) {
  assertBinanceDevSessionAuthorization(authorization, targetEnvironment, now, environmentVariableNames);
  if (mode !== 'OFFLINE_FIXTURE') throw new Error('SESSION_NETWORK_NOT_AUTHORIZED');
  requirePhysicalLaunchWindow(deadlines(new Date(now).toISOString(), authorization), now);
  authorization = { ...authorization };
  await safeDirectory(root); await safeDirectory(join(root, 'ledger'), true); await safeDirectory(join(root, 'sessions'), true);
  const project = sessionProject(authorization), token = randomUUID();
  const lock = { project, token, authorizationId: authorization.authorizationId, runId: authorization.runId };
  await durableJson(join(root, 'active.json'), lock, true); // Global workstation concurrency = 1.
  let consumed = false;
  try {
    const ledger = new BinanceDevSessionLedger(join(root, 'ledger'));
    await ledger.consume(authorization, targetEnvironment, now, environmentVariableNames); consumed = true;
    const consumedRecord = await readJson(join(root, 'ledger', `authorization-${authorization.authorizationId}.json`));
    const directory = join(root, 'sessions', project);
    await mkdir(directory, { mode: 0o700 }); // No replacement/reuse of a session directory.
    for (const name of ['control', 'gateway', 'artifacts']) await mkdir(join(directory, name), { mode: 0o700 });
    const session = { schemaVersion: '1', mode, authorization, project, token, directory, root, ...deadlines(consumedRecord.consumedAt, authorization) };
    await durableJson(join(directory, 'control', 'session.json'), session, true);
    await heartbeat(session, 'STARTING', now);
    return session;
  } catch (error) {
    // No worker has started. Consumption, if written, is intentionally never rolled back.
    if (consumed) { try { await new BinanceDevSessionLedger(join(root, 'ledger')).recordTerminal(authorization, 'FAILED', now); } catch {} }
    const active = await readJson(join(root, 'active.json'));
    if (active.token === token) await unlink(join(root, 'active.json'));
    throw error;
  }
}
export async function heartbeat(session, phase = 'RUNNING', now = Date.now()) {
  await durableJson(join(session.directory, 'control', 'heartbeat.json'), { token: session.token, phase, at: now });
}
export async function loadSession(root, authorizationId, runId) {
  for (const id of [authorizationId, runId]) if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) throw new Error('SESSION_ID_INVALID');
  await safeDirectory(root);
  const project = sessionProject({ authorizationId, runId }), directory = join(root, 'sessions', project);
  await safeDirectory(directory);
  const session = await readJson(join(directory, 'control', 'session.json'));
  const consumed = await readJson(join(root, 'ledger', `authorization-${authorizationId}.json`));
  const expected = deadlines(consumed.consumedAt, consumed);
  // Use the originally consumed timestamp, never a collector/watchdog restart timestamp.
  if (session.project !== project || session.directory !== directory || session.root !== root || session.mode !== 'OFFLINE_FIXTURE'
    || session.authorization.authorizationId !== authorizationId || session.authorization.runId !== runId
    || session.plannedDeadline !== expected.plannedDeadline || session.hardDeadline !== expected.hardDeadline
    || session.consumedAt !== consumed.consumedAt) throw new Error('SESSION_RECOVERY_IDENTITY_INVALID');
  assertBinanceDevSessionAuthorization(session.authorization, 'DEV', Date.parse(session.consumedAt));
  if (JSON.stringify(session.authorization) !== JSON.stringify(Object.fromEntries(Object.entries(consumed).filter(([key]) => key !== 'consumedAt')))) throw new Error('SESSION_RECOVERY_CONTRACT_MISMATCH');
  return session;
}

export async function artifactUsage(root) {
  let total = 0, entries = 0;
  async function walk(directory) {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      if (++entries > 10000) throw new Error('ARTIFACT_ENTRY_LIMIT');
      const path = join(directory, item.name), info = await lstat(path);
      if (info.isSymbolicLink()) throw new Error('ARTIFACT_SYMLINK');
      if (info.isDirectory()) await walk(path);
      else if (info.isFile()) { total += info.size; if (total >= contract.collector.artifactBytes) return; }
      else throw new Error('ARTIFACT_TYPE_INVALID');
    }
  }
  await walk(root); return total;
}
async function digestFile(path) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('ARTIFACT_FILE_UNSAFE');
  const hash = createHash('sha256'); let bytes = 0, records = 0, lastByte;
  for await (const chunk of createReadStream(path, { highWaterMark: 65536, flags: constants.O_RDONLY | constants.O_NOFOLLOW })) {
    bytes += chunk.length; hash.update(chunk); lastByte = chunk.at(-1);
    for (const byte of chunk) if (byte === 10) records++;
  }
  if (info.size !== bytes) throw new Error('ARTIFACT_CHANGED');
  return { bytes, records, sha256: hash.digest('hex'), lastByte };
}
export async function verifyArtifacts(session) {
  const directory = join(session.directory, 'artifacts', session.authorization.runId);
  try {
    await safeDirectory(directory);
    const receiptPath = join(directory, 'session-receipt.json'), receipt = await readJson(receiptPath);
    if (receipt.runId !== session.authorization.runId || receipt.synthetic !== true || receipt.source.environment !== 'SYNTHETIC_OFFLINE' || !Array.isArray(receipt.artifacts)) throw new Error('RECEIPT_IDENTITY_INVALID');
    const names = new Set(['session-receipt.json']);
    for (const artifact of receipt.artifacts) {
      if (!/^(raw|normalized)-(BTCUSDT|ETHUSDT)-[a-z0-9-]+-\d{4}\.ndjson$/.test(artifact.relativePath) || names.has(artifact.relativePath)) throw new Error('ARTIFACT_PATH_INVALID');
      names.add(artifact.relativePath);
      const observed = await digestFile(join(directory, artifact.relativePath));
      if (observed.bytes !== artifact.bytes || observed.sha256 !== artifact.sha256 || observed.records !== artifact.records || observed.lastByte !== 10) throw new Error('ARTIFACT_DIGEST_MISMATCH');
    }
    const actual = await readdir(directory);
    if (actual.length !== names.size || actual.some((name) => !names.has(name))) throw new Error('ARTIFACT_UNLISTED');
    const digest = await digestFile(receiptPath);
    return { valid: true, integrity: receipt.integrity, receiptSha256: digest.sha256,
      booksLive: ['BTCUSDT', 'ETHUSDT'].every((symbol) => receipt.symbolValidity?.[symbol] === 'LIVE'),
      normalTermination: receipt.terminationReason === 'DURATION_LIMIT', hasTrades: (receipt.counts['raw:aggtrade'] ?? 0) > 0, artifactCount: receipt.artifacts.length };
  } catch (error) { return { valid: false, integrity: 'PARTIAL', reason: error.code ?? error.message }; }
}

export async function finishSession(session, adapter, reason, now = Date.now(), options = {}) {
  const terminalFile = join(session.directory, 'control', 'outcome.json');
  // Cleanup is scoped and idempotent even if two surviving controllers race.
  let cleanup = false, cleanupError;
  try { await adapter.cleanup(session, options); cleanup = true; } catch (error) { cleanupError = error.message; }
  if (options.recovery && !cleanup) throw new Error(`RECOVERY_CLEANUP_FAILED: ${cleanupError}`);
  await session.physicalStopCompletion;
  let outcome;
  try { outcome = await readJson(terminalFile); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!outcome) {
    const integrity = await verifyArtifacts(session);
    await session.physicalStopCompletion;
    const enforcement = session.hardStopEnforcement;
    if (enforcement) reason = 'HARD_STOP';
    const complete = cleanup && !enforcement && reason === 'NORMAL_EXIT' && now >= session.plannedDeadline && now < session.hardDeadline && integrity.normalTermination && integrity.valid && integrity.integrity === 'COMPLETE' && integrity.booksLive && integrity.hasTrades;
    const result = !cleanup || enforcement?.status === 'FAILED' ? 'CLEANUP_FAILED' : complete ? 'COMPLETED' : reason === 'HARD_STOP' ? 'HARD_STOP' : 'FAILED';
    outcome = { schemaVersion: '1', project: session.project, token: session.token, mode: 'OFFLINE_FIXTURE', reason, result, integrity, cleanup, cleanupError: cleanupError ?? null, stoppedAt: new Date(now).toISOString(), ...(enforcement ? { enforcement } : {}), ...(session.cleanupEvidence ? { cleanupEvidence: session.cleanupEvidence } : {}) };
    try { await durableJson(terminalFile, outcome, true); }
    catch (error) { if (error.code !== 'EEXIST') throw error; outcome = await readJson(terminalFile); }
  }
  if (outcome.project !== session.project || outcome.token !== session.token) throw new Error('SESSION_TERMINAL_IDENTITY_INVALID');
  const ledger = new BinanceDevSessionLedger(join(session.root, 'ledger'));
  try { await ledger.recordTerminal(session.authorization, outcome.result, Date.parse(outcome.stoppedAt)); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const recorded = await readJson(join(session.root, 'ledger', `terminal-${session.authorization.authorizationId}.json`));
    if (recorded.result !== outcome.result || recorded.runId !== session.authorization.runId) throw new Error('SESSION_TERMINAL_CONFLICT');
  }
  if (cleanup) {
    try { const active = await readJson(join(session.root, 'active.json'));
      if (active.project === session.project && active.token === session.token) await unlink(join(session.root, 'active.json'));
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return outcome;
}

export async function recoverSession(session, adapter, now = Date.now()) {
  // Return the original outcome for existing callers, with a separate receipt.
  const terminalFile = join(session.directory, 'control', 'outcome.json');
  let originalOutcome;
  try { originalOutcome = await readJson(terminalFile); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (originalOutcome && (originalOutcome.project !== session.project || originalOutcome.token !== session.token
    || !['COMPLETED', 'FAILED', 'HARD_STOP', 'CLEANUP_FAILED'].includes(originalOutcome.result))) throw new Error('RECOVERY_ORIGINAL_TERMINAL_INVALID');
  const protectedFiles = [join(session.directory, 'control', 'outcome.json'),
    join(session.root, 'ledger', `authorization-${session.authorization.authorizationId}.json`),
    join(session.root, 'ledger', `run-${session.authorization.runId}.json`),
    join(session.root, 'ledger', `terminal-${session.authorization.authorizationId}.json`)];
  const before = {};
  for (const path of protectedFiles) {
    try { before[path] = (await digestFile(path)).sha256; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const receipt = { schemaVersion: '1', project: session.project, token: session.token,
    recoveredAt: new Date(now).toISOString(), recoveryResult: 'FAILED', resourcesAbsent: false,
    originalSessionResult: originalOutcome?.result ?? null, originalIntegrity: originalOutcome?.integrity ?? null,
    terminalPreserved: false, protectedSha256: before };
  try {
    const outcome = await finishSession(session, adapter, 'SUPERVISOR_INTERRUPTED', now, { recovery: true });
    if (originalOutcome && JSON.stringify(outcome) !== JSON.stringify(originalOutcome)) throw new Error('RECOVERY_ORIGINAL_TERMINAL_CHANGED');
    for (const [path, digest] of Object.entries(before)) {
      if ((await digestFile(path)).sha256 !== digest) throw new Error('RECOVERY_TERMINAL_OR_LEDGER_CHANGED');
    }
    receipt.recoveryResult = 'PASS_RECOVERY'; receipt.resourcesAbsent = true; receipt.terminalPreserved = true;
    await durableJson(join(session.directory, 'control', `recovery-${randomUUID()}.json`), receipt, true);
    return outcome;
  } catch (error) {
    receipt.error = error.message;
    await durableJson(join(session.directory, 'control', `recovery-${randomUUID()}.json`), receipt, true);
    throw error;
  }
}

export async function watchSession(session, adapter, { now = Date.now, monotonic = () => performance.now(), sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), heartbeatTimeoutMs = 2500, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const wallStart = now(), monoStart = monotonic(); let stopping = false, ended = false;
  const clockNow = () => Math.max(now(), wallStart + monotonic() - monoStart);
  const guard = armPhysicalHardStop(session, adapter, { now: clockNow, setTimer, clearTimer,
    finalize: () => { ended = true; return finishSession(session, adapter, 'HARD_STOP', clockNow()); } });
  const hardStop = guard.done;
  const monitor = async () => {
  while (!ended) {
    const clock = Math.max(now(), wallStart + monotonic() - monoStart);
    if (clock >= guard.plan.forceAt) return guard.trigger();
    let usage, beat, state;
    try {
      usage = await artifactUsage(join(session.directory, 'artifacts'));
      if (usage >= contract.collector.artifactBytes) return finishSession(session, adapter, 'ARTIFACT_CEILING', clock);
      if (usage >= contract.collector.diskWatchdogBytes) return finishSession(session, adapter, 'DISK_WATCHDOG', clock);
      beat = await readJson(join(session.directory, 'control', 'heartbeat.json'));
      if (beat.token !== session.token || !Number.isFinite(beat.at) || clock - beat.at > heartbeatTimeoutMs || beat.at > clock + 1000) return finishSession(session, adapter, 'SUPERVISOR_HEARTBEAT_LOST', clock);
      if (!['STARTING', 'RUNNING'].includes(beat.phase)) return finishSession(session, adapter, 'SUPERVISOR_PHASE_INVALID', clock);
      state = await adapter.inspect(session);
      if (ended) return hardStop;
      if (beat.phase === 'STARTING') {
        if (clock - Date.parse(session.consumedAt) > 10000) return finishSession(session, adapter, 'STARTUP_TIMEOUT', clock);
      } else {
        if (state.collector === 'exited') {
          const reason = state.exitCode === 0 && clock >= session.plannedDeadline ? 'NORMAL_EXIT' : 'COLLECTOR_INTERRUPTED';
          return finishSession(session, adapter, reason, clock);
        }
        if (state.collector !== 'running' || state.gateway !== 'running') return finishSession(session, adapter, 'COMPONENT_FAILED', clock);
        if (!stopping && clock >= session.plannedDeadline) { stopping = true; await adapter.stopCollector(session); }
      }
    } catch { return finishSession(session, adapter, 'WATCHDOG_OBSERVATION_FAILED', clock); }
    await sleep(100);
  }
  return hardStop;
  };
  try { return await Promise.race([monitor(), hardStop]); }
  finally { ended = true; guard.cancel(); }
}

export async function recoverByIdentity(root, authorizationId, runId, adapter, now = Date.now()) {
  let recovered;
  try { recovered = await loadSession(root, authorizationId, runId); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (recovered) return recoverSession(recovered, adapter, now);
  // Crash window after reservation, before publishing the session manifest.
  for (const id of [authorizationId, runId]) if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) throw new Error('SESSION_ID_INVALID');
  await safeDirectory(root);
  const project = sessionProject({ authorizationId, runId });
  try { const incident = await readJson(join(root, `orphan-${project}.json`));
    if (incident.project !== project || incident.result !== 'FAILED') throw new Error('SESSION_ORPHAN_RECORD_INVALID');
    await adapter.cleanup({ project }); return incident;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const active = await readJson(join(root, 'active.json'));
  if (active.project !== project || active.authorizationId !== authorizationId || active.runId !== runId || typeof active.token !== 'string') throw new Error('SESSION_ORPHAN_OWNERSHIP_INVALID');
  await adapter.cleanup({ project });
  let recorded = false;
  try {
    const consumed = await readJson(join(root, 'ledger', `authorization-${authorizationId}.json`));
    await new BinanceDevSessionLedger(join(root, 'ledger')).recordTerminal(consumed, 'FAILED', now); recorded = true;
  } catch { /* Torn reservations remain consumed; quarantine is never a launch path. */ }
  const incident = { project, token: active.token, result: 'FAILED', reason: 'INTERRUPTED_RESERVATION', ledgerTerminalRecorded: recorded, cleanup: true, stoppedAt: new Date(now).toISOString() };
  try { await durableJson(join(root, `orphan-${project}.json`), incident, true); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  // Do not clear a newer owner's lock.
  const current = await readJson(join(root, 'active.json'));
  if (current.token === active.token && current.project === project) await unlink(join(root, 'active.json'));
  return incident;
}
