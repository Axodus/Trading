import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {normalizeCompass} from './compass-adapter.mjs';
import {qualifyM15,createM15CandidateReader} from './qualified-m15.mjs';

const sha=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const source=JSON.parse(readFileSync(new URL('./fixtures/compass-m15-synthetic.json',import.meta.url)));
const now=Date.parse(source.asOfAt);
// Rebind the producer's synthetic example to a valid synthetic Sentinel identity.
function pair(side='LONG',hot=false) {
  const compass=structuredClone(source), row=compass.rows[0], e=row.evidence;
  const evidenceSha256='1'.repeat(64), snapshotId=sha(['M15','SCHEDULE',evidenceSha256]);
  const closeAt=compass.snapshotCutoffs.m15CloseAt, availableAt=compass.sentinelAvailableAt;
  const state={schemaVersion:1,profileId:'M15',trigger:'SCHEDULE',terminalState:'COMPLETED',
    freshness:'CURRENT',operationallyActionable:false,evidenceSha256,snapshotId,closeAt,availableAt,
    validUntil:new Date(Date.parse(closeAt)+900000).toISOString(),coverage:{supported:1,evaluated:1,missing:0},
    rows:[{symbol:row.symbol,profile:'M15',state:'ELIGIBLE',direction:side,skipped:false}]};
  compass.sentinelSnapshotId=snapshotId;e.sentinelSnapshotId=snapshotId;
  row.side=side;
  if(side==='SHORT') e.closeM15=e.ema9M15-1;
  if(hot){row.admission='ADMITTED';row.temperatureM5='HOT';row.recovery=2;row.reason='M5_INITIAL_TWO_CLOSES';}
  row.observationSha256=sha([compass.profile,compass.contractVersion,row.symbol,row.side,row.candleCloseAt,
    row.eligibility,row.admission,row.directionM15,row.temperatureM5,row.recovery,row.reason,
    [e.sentinelCloseAt,e.sentinelSnapshotId,e.sentinelAvailableAt,e.m15CloseAt,e.m15AvailableAt,
      e.m5AvailableAt,e.validUntil,e.ref,e.m5InputSha256]]);
  compass.snapshotSha256=sha([compass.profile,compass.contractVersion,closeAt,
    compass.snapshotCutoffs.m5CloseAt,snapshotId,[row.observationSha256]]);
  return {state,compass};
}
test('producer synthetic 1.1.0 and bound LONG/SHORT through reader',async()=>{
  assert.equal(normalizeCompass(source,now)[0].contractVersion,'1.1.0');
  for(const side of ['LONG','SHORT']){
    const {state,compass}=pair(side,true);
    const calls=[];
    const reader=createM15CandidateReader({enabled:true,clock:()=>now,fetchImpl:async url=>{
      calls.push(url);return {ok:true,json:async()=>url.includes('/api/state')?state:compass};
    }});
    assert.deepEqual(await reader.getCandidates(),['BTCUSDT']);
    assert.equal((await reader.refresh()).entryAllowed,false);
    assert.equal(calls.length,2);
  }
});
test('pending, stale, mismatched and unavailable remain distinct',async()=>{
  const {state,compass}=pair();
  assert.equal(qualifyM15(state,compass,now).status,'EMPTY');
  assert.throws(()=>qualifyM15({...state,trigger:'MANUAL'},compass,now),/SENTINEL_M15_INVALID/);
  assert.throws(()=>qualifyM15(state,{...compass,sentinelSnapshotId:'0'.repeat(64)},now),/SNAPSHOT_MISMATCH/);
  assert.throws(()=>qualifyM15(state,compass,now+900000),/SENTINEL_M15_INVALID/);
  const wrong=structuredClone(state);wrong.rows[0].direction='SHORT';
  assert.throws(()=>qualifyM15(wrong,compass,now),/SIDE_MISMATCH/);
  const reader=createM15CandidateReader({enabled:true,clock:()=>now,fetchImpl:async()=>({ok:false})});
  await assert.rejects(()=>reader.getCandidates(),/SOURCE_UNAVAILABLE/);
  assert.equal(reader.status(),'UNAVAILABLE');
  const empty=pair();
  empty.state.rows[0].state='EXCLUDED';empty.state.rows[0].direction=null;
  empty.compass.rows=[];
  empty.compass.snapshotSha256=sha([empty.compass.profile,'1.1.0',empty.state.closeAt,
    empty.compass.snapshotCutoffs.m5CloseAt,empty.state.snapshotId,[]]);
  assert.equal(qualifyM15(empty.state,empty.compass,now).status,'EMPTY');
});
test('worker entry consumes the producer contract without starting execution',()=>{
  const {state,compass}=pair('LONG',true);
  const preload=`Date.now=()=>${now};const s=${JSON.stringify(state)},c=${JSON.stringify(compass)};
    globalThis.fetch=async url=>{
      if(url==='http://127.0.0.1:4177/api/state?profile=M15') return {ok:true,json:async()=>s};
      if(url==='http://127.0.0.1:4177/api/compass?profile=M15&strategy=MICROTREND_SCALPER_V1_0')
        return {ok:true,json:async()=>c};
      throw Error('unexpected URL');
    };`;
  const worker=fileURLToPath(new URL('../core-docker/core-dev-worker.mjs',import.meta.url));
  const result=spawnSync(process.execPath,['--import','data:text/javascript;base64,'+Buffer.from(preload).toString('base64'),
    worker,'--qualification-readonly'],{encoding:'utf8',env:{PATH:process.env.PATH,
      AXODUS_CORE_DEV_MODE:'simulation_only',TRADING_ENV:'local',AXODUS_WR_QUALIFICATION_READS:'1',
      AXODUS_WR_QUALIFICATION_PROFILE:'M15'}});
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout),{status:'QUALIFIED',symbols:['BTCUSDT'],entryAllowed:false});
});
test('refresh follows qualification changes and clears an unavailable source',async()=>{
  let at=now, data=pair('LONG',true), offline=false;
  const reader=createM15CandidateReader({enabled:true,clock:()=>at,fetchImpl:async url=>{
    if(offline) return {ok:false};
    return {ok:true,json:async()=>url.includes('/api/state')?data.state:data.compass};
  }});
  assert.deepEqual(await reader.getCandidates(),['BTCUSDT']);
  at+=5001;data=pair('LONG',false);
  assert.deepEqual(await reader.getCandidates(),[]);
  assert.equal(reader.status(),'EMPTY');
  at+=5001;offline=true;
  await assert.rejects(()=>reader.getCandidates(),/SOURCE_UNAVAILABLE/);
  assert.equal(reader.status(),'UNAVAILABLE');
});
test('installed Sentinel v3 scheduled wire binds the same M15 identity',()=>{
  const {state,compass}=pair('LONG',true);
  const wire={snapshotVersion:3,mode:'LIVE_DEV_PUBLIC',source:'BINANCE_USDM_PUBLIC_REST',
    health:'VALID_DATA',trigger:'SCHEDULE',dashboardResultSource:'AUTOMATIC',
    operationallyActionable:false,profileId:'M15',snapshotId:state.snapshotId,
    coverage:state.coverage,rows:state.rows,lastRound:{closeAt:state.closeAt,
      collectedAt:state.availableAt,finishedAt:state.availableAt,terminalState:'COMPLETED',
      status:'SUCCESS_WITH_CANDIDATES',evaluatedCount:1,universeCount:1}};
  assert.deepEqual(qualifyM15(wire,compass,now).symbols,['BTCUSDT']);
  assert.throws(()=>qualifyM15({...wire,trigger:'MANUAL'},compass,now),/SENTINEL_M15_INVALID/);
  assert.throws(()=>qualifyM15({...wire,snapshotId:'0'.repeat(64)},compass,now),/SNAPSHOT_MISMATCH/);
});
