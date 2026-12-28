import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson } from './session.mjs';
const exec = promisify(execFile);
const composeFile = new URL('./compose.offline.yml', import.meta.url).pathname;
export async function assertLaunchWindow(session, now = Date.now()) {
  const active = await readJson(join(session.root, 'active.json'));
  const beat = await readJson(join(session.directory, 'control', 'heartbeat.json'));
  if (active.token !== session.token || active.project !== session.project || beat.token !== session.token || beat.phase !== 'STARTING'
    || now >= session.plannedDeadline || now - beat.at > 2500) throw new Error('DOCKER_LAUNCH_WINDOW_CLOSED');
  try { await lstat(join(session.directory, 'control', 'outcome.json')); throw new Error('DOCKER_LAUNCH_ALREADY_TERMINATED'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
export class DockerSessionAdapter {
  constructor(image, run = (args) => exec('docker', args, { timeout: 15000, maxBuffer: 1024 * 1024, env: { PATH: process.env.PATH } })) {
    if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw new Error('LOCAL_IMAGE_DIGEST_REQUIRED');
    this.image = image; this.run = run;
  }
  compose(session, command) {
    return ['compose', '-f', composeFile, '-p', session.project, ...command];
  }
  async start(session) {
    if (process.getuid() === 0) throw new Error('NON_ROOT_HOST_OPERATOR_REQUIRED');
    const vars = { PATH: process.env.PATH, AXODUS_DEV_RUNTIME_IMAGE: this.image, AXODUS_DEV_SESSION_DIR: session.directory, AXODUS_DEV_SESSION_LABEL: session.project,
      AXODUS_DEV_UID: String(process.getuid()), AXODUS_DEV_GID: String(process.getgid()) };
    // No inherited credential values and no shell interpolation. Pull is prohibited.
    const invoke = (args) => exec('docker', args, { env: vars, timeout: 15000, maxBuffer: 1024 * 1024 });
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
  async cleanup(session) {
    for (const record of await this.containers(session)) {
      try { await this.run(['rm', '-f', record.id]); }
      catch (error) { if (!String(error.stderr).includes('No such')) throw error; }
    }
    if ((await this.containers(session)).length) throw new Error('DOCKER_CLEANUP_INCOMPLETE');
    // This composition has network_mode:none on BOTH services and bind mounts only.
    // No network/volume prune, compose down, global stop or host-service mutation.
  }
}
