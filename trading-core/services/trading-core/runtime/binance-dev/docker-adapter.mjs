import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { readJson } from './session.mjs';
import { DOCKER_COMMAND_TIMEOUT_MS, PHYSICAL_STOP_BUDGET_MS, requirePhysicalLaunchWindow } from './physical-hard-stop.mjs';
const exec = promisify(execFile);
const composeFile = new URL('./compose.offline.yml', import.meta.url).pathname;
export async function assertLaunchWindow(session, now = Date.now()) {
  requirePhysicalLaunchWindow(session, now);
  const active = await readJson(join(session.root, 'active.json'));
  const beat = await readJson(join(session.directory, 'control', 'heartbeat.json'));
  if (active.token !== session.token || active.project !== session.project || beat.token !== session.token || beat.phase !== 'STARTING'
    || now >= session.plannedDeadline || now - beat.at > 2500) throw new Error('DOCKER_LAUNCH_WINDOW_CLOSED');
  try { await lstat(join(session.directory, 'control', 'outcome.json')); throw new Error('DOCKER_LAUNCH_ALREADY_TERMINATED'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
export class DockerSessionAdapter {
  constructor(image, run = (args, options) => exec('docker', args, { timeout: options?.timeout ?? DOCKER_COMMAND_TIMEOUT_MS, maxBuffer: 1024 * 1024, env: { PATH: process.env.PATH } }), now = Date.now, { sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), monotonic = () => performance.now() } = {}) {
    if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw new Error('LOCAL_IMAGE_DIGEST_REQUIRED');
    this.image = image; this.run = run; this.now = now; this.sleep = sleep; this.monotonic = monotonic;
  }
  compose(session, command) {
    return ['compose', '-f', composeFile, '-p', session.project, ...command];
  }
  async start(session) {
    if (process.getuid() === 0) throw new Error('NON_ROOT_HOST_OPERATOR_REQUIRED');
    const vars = { PATH: process.env.PATH, AXODUS_DEV_RUNTIME_IMAGE: this.image, AXODUS_DEV_SESSION_DIR: session.directory, AXODUS_DEV_SESSION_LABEL: session.project,
      AXODUS_DEV_UID: String(process.getuid()), AXODUS_DEV_GID: String(process.getgid()) };
    // No inherited credential values and no shell interpolation. Pull is prohibited.
    const invoke = (args) => exec('docker', args, { env: vars, timeout: DOCKER_COMMAND_TIMEOUT_MS, maxBuffer: 1024 * 1024 });
    await assertLaunchWindow(session);
    await invoke(this.compose(session, ['up', '-d', '--no-build', '--pull', 'never', 'gateway']));
    await assertLaunchWindow(session);
    let ready = false;
    for (let attempt = 0; attempt < 40; attempt++) {
      try { if ((await lstat(join(session.directory, 'gateway', 'feed.sock'))).isSocket()) { ready = true; break; } } catch {}
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!ready) throw new Error('GATEWAY_STARTUP_TIMEOUT');
    await assertLaunchWindow(session);
    await invoke(this.compose(session, ['up', '-d', '--no-build', '--pull', 'never', 'collector']));
  }
  async containers(session) {
    const { stdout } = await this.run(['ps', '-aq', '--filter', `label=axodus.session=${session.project}`]);
    const ids = stdout.trim().split(/\s+/).filter(Boolean);
    const records = [];
    for (const id of ids) {
      if (!/^[a-f0-9]{12,64}$/.test(id)) throw new Error('DOCKER_CONTAINER_ID_INVALID');
      let record;
      try { record = JSON.parse((await this.run(['inspect', id])).stdout)[0]; }
      catch (error) { if (String(error.stderr).includes('No such')) continue; throw error; }
      const labels = record.Config.Labels;
      if (labels['axodus.session'] !== session.project || labels['com.docker.compose.project'] !== session.project || !['collector', 'gateway'].includes(labels['com.docker.compose.service'])) throw new Error('DOCKER_OWNERSHIP_MISMATCH');
      records.push({ id, service: labels['com.docker.compose.service'], state: record.State.Status, exitCode: record.State.ExitCode });
    }
    return records;
  }
  async inspect(session) {
    const records = await this.containers(session);
    if (records.filter((r) => r.service === 'collector').length > 1 || records.filter((r) => r.service === 'gateway').length > 1) throw new Error('DOCKER_DUPLICATE_SERVICE');
    const collector = records.find((r) => r.service === 'collector'), gateway = records.find((r) => r.service === 'gateway');
    return { collector: collector?.state ?? 'absent', gateway: gateway?.state ?? 'absent', exitCode: collector?.exitCode };
  }
  async stopCollector(session) {
    for (const record of await this.containers(session)) if (record.service === 'collector' && record.state === 'running') {
      try { await this.run(['stop', '--time', '5', record.id]); }
      catch (error) { if (!String(error.stderr).includes('No such')) throw error; }
    }
  }
  async forceStop(session, trace, { recovery = false } = {}) {
    const startedAt = Math.max(this.now(), trace.triggerAt ?? -Infinity);
    const monoStart = this.monotonic();
    const clock = () => Math.max(this.now(), startedAt + this.monotonic() - monoStart);
    const deadline = Math.min(startedAt + PHYSICAL_STOP_BUDGET_MS,
      recovery ? Infinity : session.hardDeadline ?? Infinity);
    trace.deadline = deadline;
    const invoke = async (args, phaseDeadline = deadline) => {
      const timeout = Math.floor(Math.min(DOCKER_COMMAND_TIMEOUT_MS, phaseDeadline - clock()));
      if (timeout <= 0) throw new Error('CLEANUP_BUDGET_EXHAUSTED');
      const entry = { args, issuedAt: clock(), timeoutMs: timeout }; trace.commands.push(entry);
      try {
        const result = await this.run(args, { timeout });
        entry.returnedAt = clock(); entry.status = 'OK';
        if (entry.returnedAt > phaseDeadline) throw new Error('CLEANUP_COMMAND_AFTER_BUDGET');
        return result;
      } catch (error) {
        entry.returnedAt = clock(); entry.status = 'ERROR'; entry.error = error.message;
        entry.stderr = error.stderr ?? null; entry.stdout = error.stdout ?? null;
        entry.code = error.code ?? null; entry.signal = error.signal ?? null;
        throw error;
      }
    };
    const ids = (await invoke(['ps', '-aq', '--no-trunc', '--filter', `label=axodus.session=${session.project}`])).stdout.trim().split(/\s+/).filter(Boolean);
    if (ids.length > 2 || new Set(ids).size !== ids.length || ids.some((id) => !/^[a-f0-9]{64}$/.test(id))) throw new Error('HARD_STOP_CONTAINER_SET_INVALID');
    let verifiedOwnership = false;
    if (ids.length) {
      let records;
      try { records = JSON.parse((await invoke(['inspect', ...ids])).stdout); }
      catch (error) { trace.inspectionError = error.message; }
      if (records) {
        const services = new Set();
        if (!Array.isArray(records) || records.length !== ids.length) throw new Error('HARD_STOP_INSPECT_INCOMPLETE');
        for (const record of records) {
          const labels = record.Config?.Labels ?? {}, service = labels['com.docker.compose.service'];
          if (!ids.includes(record.Id) || record.Image !== this.image || labels['axodus.session'] !== session.project
            || labels['com.docker.compose.project'] !== session.project || !['collector', 'gateway'].includes(service)
            || services.has(service)) throw new Error('HARD_STOP_OWNERSHIP_MISMATCH');
          services.add(service);
        }
        verifiedOwnership = true;
        try { await invoke(['rm', '-f', ...ids]); }
        catch (error) { trace.removalError = error.message; }
      }
    }
    // One bounded reconciliation phase, shared by every poll and CLI timeout.
    // A global structured inventory independently tracks the original IDs even
    // if their labels diverge, and detects replacement IDs claiming the session.
    const reconciliationDeadline = Math.min(deadline, clock() + DOCKER_COMMAND_TIMEOUT_MS);
    while (true) {
      let remaining;
      try {
        const response = await invoke(['ps', '-a', '--no-trunc', '--format', '{{json .}}'], reconciliationDeadline);
        const rows = response.stdout.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line));
        if (rows.some((row) => !row || !/^[a-f0-9]{64}$/.test(row.ID) || typeof row.Labels !== 'string')
          || new Set(rows.map((row) => row.ID)).size !== rows.length) throw new Error('CLEANUP_INVENTORY_INVALID');
        const owned = rows.filter((row) => row.Labels.split(',').includes(`axodus.session=${session.project}`));
        if (owned.some((row) => !ids.includes(row.ID))) throw new Error('CLEANUP_RESOURCE_IDENTITY_CHANGED');
        remaining = rows.filter((row) => ids.includes(row.ID));
        trace.remainingIds = remaining.map((row) => row.ID);
        if (!remaining.length && !owned.length) {
          trace.resourcesAbsent = true; return;
        }
        // A concurrent rm may have taken ownership after inspect. Retry only the
        // IDs whose full identity and ownership were already validated above.
        if (remaining.length && verifiedOwnership) {
          try { await invoke(['rm', '-f', ...remaining.map((row) => row.ID)], reconciliationDeadline); }
          catch (error) { trace.reconciliationRemovalErrors ??= []; trace.reconciliationRemovalErrors.push(error.message); }
        }
      } catch (error) {
        trace.reconciliationErrors ??= []; trace.reconciliationErrors.push(error.message);
        if (clock() >= reconciliationDeadline) throw new Error('CLEANUP_RESOURCES_REMAIN_AT_BUDGET', { cause: error });
      }
      const delay = Math.min(100, reconciliationDeadline - clock());
      if (delay <= 0) throw new Error('CLEANUP_RESOURCES_REMAIN_AT_BUDGET');
      await this.sleep(delay);
    }
  }
  async cleanup(session, options = {}) {
    const trace = { purpose: options.recovery ? 'RECOVERY' : 'CLEANUP', commands: [], status: 'STARTED' };
    session.cleanupEvidence ??= []; session.cleanupEvidence.push(trace);
    try { await this.forceStop(session, trace, options); trace.status = 'VERIFIED_ABSENT'; }
    catch (error) { trace.status = 'FAILED'; trace.error = error.message; throw error; }
    finally { trace.finishedAt = this.now(); }
    // Bind mounts and network_mode:none need no volume/network/global cleanup.
  }
}
