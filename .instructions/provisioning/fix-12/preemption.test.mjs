// Real runtime lifecycle, injected clock/timer/daemon. No Docker, network or signals.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareSession, heartbeat, watchSession, recoverSession } from '../../../trading-core/services/trading-core/runtime/binance-dev/session.mjs';
import { physicalStopPlan } from '../../../trading-core/services/trading-core/runtime/binance-dev/physical-hard-stop.mjs';

async function scenario(expiry) {
  const root = await mkdtemp(join(tmpdir(), 'axodus-fix12-'));
  try {
    const begin = Date.parse('2026-11-30T12:00:00Z');
    const authorization = { schemaVersion: '1', authorizationId: 'fix12', runId: 'hard-fixture',
      environment: 'DEV', profile: 'DEV_PUBLIC_DATA', authorityMode: 'DEV_LOCAL',
      qualificationScope: 'DEVELOPMENT_ONLY', issuedAt: new Date(begin - 1000).toISOString(),
      expiresAt: new Date(begin + expiry).toISOString(), durationMs: 30000 };
    const session = await prepareSession({ root, authorization, now: begin });
    let clock = session.plannedDeadline;
    let forceCalls = 0;
    let stopCalls = 0;
    let timer;
    let releaseStop;
    const state = { collector: 'running', gateway: 'running', exitCode: 137 };
    const adapter = {
      async inspect() { return { ...state }; },
      async stopCollector() {
        stopCalls++;
        if (physicalStopPlan(session).forceAt < session.plannedDeadline + 5000) {
          await new Promise(resolve => { releaseStop = resolve; });
        } else {
          clock += 5000;
          state.collector = 'exited';
        }
      },
      async forceStop() { forceCalls++; state.collector = 'absent'; state.gateway = 'absent'; },
      async cleanup() { state.collector = 'absent'; state.gateway = 'absent'; }
    };
    await heartbeat(session, 'RUNNING', clock);
    const run = watchSession(session, adapter, { now: () => clock, monotonic: () => 0,
      heartbeatTimeoutMs: 100000, sleep: async () => {},
      setTimer: callback => { timer = callback; return 1; }, clearTimer() {} });
    if (expiry === 92100) {
      while (!releaseStop) await new Promise(resolve => setImmediate(resolve));
      assert.equal(stopCalls, 1); // Ordinary protection remains active and in flight.
      clock = physicalStopPlan(session).forceAt;
      timer();
    }
    const result = await run;
    if (releaseStop) releaseStop();
    const recovered = await recoverSession(session, adapter, clock + 1);
    assert.deepEqual(recovered, result);
    assert.equal(session.hardDeadline, begin + expiry);
    return { result, forceCalls, stopCalls, planned: session.plannedDeadline, forceAt: physicalStopPlan(session).forceAt };
  } finally { await rm(root, { recursive: true, force: true }); }
}

test('historical hard fixture is preempted by ordinary stop and correctly classified', async () => {
  const s = await scenario(120000);
  assert.equal(s.result.result, 'FAILED');
  assert.equal(s.result.reason, 'COLLECTOR_INTERRUPTED');
  assert.equal(s.forceCalls, 0);
  assert.equal(s.stopCalls, 1);
});

test('corrected fixture reaches FIX09 while ordinary stop remains in flight', async () => {
  const s = await scenario(92100);
  assert.equal(s.result.result, 'HARD_STOP');
  assert.equal(s.result.reason, 'HARD_STOP');
  assert.equal(s.forceCalls, 1);
  assert.equal(s.stopCalls, 1);
  assert.equal(s.forceAt - s.planned, 2000);
  assert.equal(s.result.enforcement.status, 'STOP_COMMANDS_COMPLETED');
});
