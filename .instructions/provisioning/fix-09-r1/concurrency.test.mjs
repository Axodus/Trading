import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DockerSessionAdapter } from '../../../trading-core/services/trading-core/runtime/binance-dev/docker-adapter.mjs';
import { physicalStopPlan, requirePhysicalLaunchWindow } from '../../../trading-core/services/trading-core/runtime/binance-dev/physical-hard-stop.mjs';
const image = 'sha256:' + 'a'.repeat(64);
const id = 'b'.repeat(64);
const project = 'axodus-md-r1';

test('two controllers may remove the same owned container and verify absence', async () => {
  let exists = true;
  let inspected = 0;
  let release;
  const barrier = new Promise(resolve => { release = resolve; });
  const run = async args => {
    if (args[0] === 'ps') return { stdout: exists ? id : '' };
    if (args[0] === 'inspect') {
      inspected++;
      if (inspected === 2) release();
      await barrier;
      return { stdout: JSON.stringify([{ Id: id, Image: image, Config: { Labels: {
        'axodus.session': project, 'com.docker.compose.project': project,
        'com.docker.compose.service': 'collector'
      } } }]) };
    }
    if (args[0] === 'rm') {
      if (!exists) throw Error('already removed by other controller');
      exists = false;
      return { stdout: id };
    }
    throw Error('unexpected command');
  };
  const traces = [{ commands: [] }, { commands: [] }];
  await Promise.all(traces.map(trace => new DockerSessionAdapter(image, run).forceStop({ project }, trace)));
  assert.equal(exists, false);
  assert.ok(traces.every(trace => trace.resourcesAbsent));
});

test('rejects a window whose enforcement would precede planned end', () => {
  const session = { hardDeadline: 90000, plannedDeadline: 30000 };
  assert.throws(() => requirePhysicalLaunchWindow(session, 0), /PLANNED_DURATION_UNAVAILABLE/);
  assert.equal(physicalStopPlan(session).forceAt, 29900);
  assert.ok(physicalStopPlan(session).forceAt < session.plannedDeadline);
});
