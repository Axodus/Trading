// Pure/offline: fake daemon adapter and injected clock/timer. No Docker/network.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { armPhysicalHardStop, physicalStopPlan, requirePhysicalLaunchWindow, PHYSICAL_STOP_BUDGET_MS, DOCKER_COMMAND_TIMEOUT_MS } from '../../../trading-core/services/trading-core/runtime/binance-dev/physical-hard-stop.mjs';
import { DockerSessionAdapter } from '../../../trading-core/services/trading-core/runtime/binance-dev/docker-adapter.mjs';
import { prepareSession, watchSession, recoverSession, readJson, deadlines } from '../../../trading-core/services/trading-core/runtime/binance-dev/session.mjs';
import { superviseOffline } from '../../../trading-core/services/trading-core/runtime/binance-dev/supervisor.mjs';
const image = 'sha256:'+'a'.repeat(64), id = 'b'.repeat(64), project = 'axodus-md-unit';
const time = Date.parse('2026-11-30T12:00:00Z');
const auth = (extra = {}) => ({schemaVersion:'1',authorizationId:'fix09',runId:'case09',environment:'DEV',profile:'DEV_PUBLIC_DATA',authorityMode:'DEV_LOCAL',qualificationScope:'DEVELOPMENT_ONLY',issuedAt:new Date(time-1000).toISOString(),expiresAt:new Date(time+90000).toISOString(),durationMs:10000,...extra});
const flush = () => new Promise(resolve => setImmediate(resolve));
function timer() {
  let callback, delay;
  return { set(fn, ms) { callback=fn;delay=ms;return 1; }, clear() {}, fire() { return callback(); }, get delay() { return delay; } };
}
async function fixture(fn) { const root=await mkdtemp(join(tmpdir(),'axodus-fix09-'));try {return await fn(root);} finally {await rm(root,{recursive:true,force:true});} }
class FakeAdapter {
  forceCalls=0; starts=0; cleanupCalls=0;
  async start() { this.starts++; }
  async inspect() { return new Promise(()=>{}); } // unresponsive observation
  async stopCollector() { return new Promise(()=>{}); }
  async cleanup() { this.cleanupCalls++; }
  async forceStop() { this.forceCalls++; }
}
function daemon({foreign=false, latency=0, failure=false, gone=false, late=false}={}) {
  let clock=time, calls=[];
  const run=async args => {
    calls.push(args);clock+=latency;
    if (args[0]==='ps' && args[1]==='-aq') return {stdout:gone ? '' : id};
    if (args[0]==='ps' && args.includes('--format')) return {stdout:gone ? '' : JSON.stringify({ID:id,Labels:`axodus.session=${foreign?'foreign':project},com.docker.compose.project=${project}`})};
    if (args[0]==='inspect') return {stdout:JSON.stringify([{Id:id,Image:image,Config:{Labels:{'axodus.session':foreign?'foreign':project,'com.docker.compose.project':project,'com.docker.compose.service':'collector'}}}])};
    if (args[0]==='rm') { if(failure) throw Error('DAEMON_REMOVE_FAILED'); gone=true;return {stdout:id}; }
    throw Error('UNCLASSIFIED_COMMAND');
  };
  const adapter=new DockerSessionAdapter(image,run,()=>clock,{sleep:async ms=>{clock+=ms;},monotonic:()=>clock});
  return {adapter,calls,get clock(){return clock;},set clock(v){clock=v;}};
}

test('force finishes inside immutable budget with maximum simulated daemon latency',async()=>{
  const d=daemon({latency:DOCKER_COMMAND_TIMEOUT_MS});
  const s={project,hardDeadline:time+90000}; const t=timer();
  const g=armPhysicalHardStop(s,d.adapter,{now:()=>d.clock,setTimer:t.set,clearTimer:t.clear,finalize:trace=>trace});
  assert.equal(t.delay,90000-PHYSICAL_STOP_BUDGET_MS);
  d.clock=g.plan.forceAt; t.fire(); const trace=await g.done;
  assert.equal(trace.status,'STOP_COMMANDS_COMPLETED');assert.ok(d.clock<s.hardDeadline);
  assert.equal(d.calls.length,4);assert.equal(s.hardDeadline,time+90000);
});
test('force removes nonresponsive collector without graceful stop or collector RPC',async()=>{
  const d=daemon();await d.adapter.forceStop({project},{commands:[]});
  assert.deepEqual(d.calls[2],['rm','-f',id]);assert.ok(!d.calls.some(args=>args.includes('stop')));
});
test('ownership mismatch blocks destructive commands',async()=>{
  const d=daemon({foreign:true});await assert.rejects(()=>d.adapter.forceStop({project},{commands:[]}),/OWNERSHIP/);
  assert.ok(!d.calls.some(args=>args[0]==='rm'));
});
test('daemon failure and unavailable final inventory never certify absence',async()=>{
  const d=daemon({failure:true}),trace={commands:[]};await assert.rejects(()=>d.adapter.forceStop({project},trace),/CLEANUP_RESOURCES_REMAIN_AT_BUDGET/);
  assert.match(trace.removalError,/DAEMON_REMOVE_FAILED/);assert.equal(trace.resourcesAbsent,undefined);
  const a=new DockerSessionAdapter(image,async()=>{throw Error('DAEMON_UNREACHABLE');});
  await assert.rejects(()=>a.forceStop({project},{commands:[]}),/DAEMON_UNREACHABLE/);
});
test('expiry shortens canonical deadline; insufficient command budget denies admission before consumption',async()=>fixture(async root=>{
  const d=deadlines(new Date(time).toISOString(),auth());
  assert.equal(d.hardDeadline,time+90000);assert.equal(physicalStopPlan(d).forceAt,time+29900);
  await assert.rejects(()=>prepareSession({root,authorization:auth({expiresAt:new Date(time+18000).toISOString()}),now:time}),/BUDGET_UNAVAILABLE/);
  await assert.rejects(()=>readFile(join(root,'active.json')),/ENOENT/);
  assert.throws(()=>requirePhysicalLaunchWindow(d,physicalStopPlan(d).launchBefore),/BUDGET_UNAVAILABLE/);
}));
test('slow persistence cannot postpone physical enforcement',async()=>{
  const s={hardDeadline:time+90000},t=timer();let clock=time, killed=false,release;
  const persistence=new Promise(resolve=>{release=resolve;});
  const g=armPhysicalHardStop(s,{forceStop:async()=>{killed=true;}},{now:()=>clock,setTimer:t.set,clearTimer:t.clear,finalize:async()=>{await persistence;return s.hardStopEnforcement;}});
  clock=g.plan.forceAt;t.fire();await flush();assert.equal(killed,true);
  assert.equal(s.hardStopEnforcement.status,'STOP_COMMANDS_COMPLETED');release();await g.done;
});
test('enforcement completing after deadline is failure, no tolerance',async()=>{
  const s={hardDeadline:time+90000},t=timer();let clock=time;
  const g=armPhysicalHardStop(s,{forceStop:async()=>{clock=s.hardDeadline+1;}},{now:()=>clock,setTimer:t.set,clearTimer:t.clear,finalize:trace=>trace});
  clock=g.plan.forceAt;t.fire();const trace=await g.done;assert.equal(trace.status,'FAILED');assert.equal(trace.error,'ENFORCEMENT_COMMANDS_AFTER_DEADLINE');
});
test('watchdog independently enforces while supervisor and collector observation are unavailable',async()=>fixture(async root=>{
  const s=await prepareSession({root,authorization:auth(),now:time});const adapter=new FakeAdapter(),t=timer();let clock=time;
  const pending=watchSession(s,adapter,{now:()=>clock,monotonic:()=>0,setTimer:t.set,clearTimer:t.clear});
  await flush();clock=physicalStopPlan(s).forceAt;t.fire();const outcome=await pending;
  assert.equal(adapter.forceCalls,1);assert.equal(outcome.result,'HARD_STOP');assert.equal(outcome.enforcement.status,'STOP_COMMANDS_COMPLETED');
  assert.equal((await recoverSession(s,adapter,clock+1)).result,'HARD_STOP');
  assert.equal((await readJson(join(root,'ledger','terminal-fix09.json'))).result,'HARD_STOP');
}));
test('supervisor independently enforces when watchdog child never responds',async()=>fixture(async root=>{
  const adapter=new FakeAdapter(),t=timer();let clock=time, published, started;
  const ready=new Promise(resolve=>{started=resolve;});adapter.start=async()=>{adapter.starts++;started();};
  const pending=superviseOffline({root,authorization:auth(),image,adapter,now:()=>clock,hardStopOptions:{setTimer:t.set,clearTimer:t.clear},
    launchWatchdog:async s=>{published=s;return {child:{},childExit:new Promise(()=>{})};}});
  await ready;assert.equal(adapter.starts,1);
  clock=physicalStopPlan(published).forceAt;t.fire();const outcome=await pending;
  assert.equal(outcome.result,'HARD_STOP');assert.equal(outcome.enforcement.role,'supervisor');assert.equal(adapter.forceCalls,1);
}));
test('failed force stop remains failed after recovery and preserves prior independent physical FAIL',async()=>fixture(async root=>{
  const s=await prepareSession({root,authorization:auth(),now:time});const adapter=new FakeAdapter(),t=timer();let clock=time;
  adapter.forceStop=async()=>{throw Error('DAEMON_LATENCY_OR_FAILURE');};
  const path=join(root,'physical-fail.json');const historical='{"status":"FAIL","reason":"PROCESS_ALIVE_AFTER_DEADLINE"}\n';await writeFile(path,historical);
  const pending=watchSession(s,adapter,{now:()=>clock,monotonic:()=>0,setTimer:t.set,clearTimer:t.clear});
  clock=physicalStopPlan(s).forceAt;t.fire();const outcome=await pending;
  assert.equal(outcome.result,'CLEANUP_FAILED');assert.equal(outcome.reason,'HARD_STOP');assert.equal(outcome.enforcement.status,'FAILED');
  assert.deepEqual(await recoverSession(s,adapter,clock+1),outcome);assert.equal(await readFile(path,'utf8'),historical);
}));
test('backup remains armed during a blocked startup operation',async()=>fixture(async root=>{
  const adapter=new FakeAdapter(),t=timer();let clock=time,published,started;
  const ready=new Promise(resolve=>{started=resolve;});
  adapter.start=async()=>{started();return new Promise(()=>{});};
  const pending=superviseOffline({root,authorization:auth(),image,adapter,now:()=>clock,hardStopOptions:{setTimer:t.set,clearTimer:t.clear},
    launchWatchdog:async s=>{published=s;return {child:{},childExit:new Promise(()=>{})};}});
  await ready;clock=physicalStopPlan(published).forceAt;t.fire();
  assert.equal((await pending).result,'HARD_STOP');assert.equal(adapter.forceCalls,1);
}));
