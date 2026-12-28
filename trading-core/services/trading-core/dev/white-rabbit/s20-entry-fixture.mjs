import fs from 'node:fs';import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';import {fingerprint} from './protection.mjs';
const packets=fs.readFileSync('/fixture','utf8').trim().split('\n').slice(0,8).map(JSON.parse);
const start=packets[0].at,runId='fixture-wr-s20';
Object.assign(packets[0],{expiresAt:new Date(start+10800000).toISOString(),targetBps:20,ticks:{APTUSDT:'0.0001'}});
for(const [index,p] of packets.entries()){
 p.runId=runId;
 if(index>=3){
  p.state.rows=p.state.rows.map(r=>r.symbol==='APTUSDT'?{...r,state:'EXCLUDED'}:r);
  p.failure='COMPASS_UNAVAILABLE';delete p.compass;
 }
 const m=p.touch.snapshot;
 if(index>=3)m.rows=m.rows.map(r=>r.symbol==='APTUSDT'?{...r,kind:'CONTINUITY_ONLY'}:r);
 p.priority={schemaVersion:1,runId,snapshotSha256:fingerprint(m),closeAt:m.closeAt,expiresAt:m.validUntil,
  limit:10,reservedWeight:1,prioritySatisfied:true,protected:['APTUSDT']};
}
packets.push({at:start+7200000,runId},{at:start+10800000,runId});
const clock='let now='+start+';Date.now=()=>now;const parse=JSON.parse;JSON.parse=(x,...rest)=>{const d=parse(x,...rest);if(d?.runId==="fixture-wr-s20"&&Number.isSafeInteger(d.at))now=d.at;return d};process.argv[2]="--s20";await import("./pilot.mjs")';
const r=spawnSync(process.execPath,['--input-type=module','-e',clock],{encoding:'utf8',input:packets.map(x=>JSON.stringify(x)).join('\n')});
assert.equal(r.status,0,r.stderr);
const a=r.stdout.trim().split('\n').map(JSON.parse),end=a.at(-1);
assert(a.some(row=>row.phase==='MANAGEMENT'));
assert.equal(end.termination,'WINDOW_COMPLETE');
assert.equal(end.runtime,'stopped');
assert.equal(end.closed.length,1);
assert.equal(end.closed[0].reason,'TARGET');
assert.equal(end.closed[0].target,0.3168);
assert(a.some(row=>row.events?.some(e=>e.veto==='COMPASS_UNAVAILABLE')&&row.events.some(e=>e.protection)));
console.log('S20_ENTRY_PASS',{target:end.closed[0].target,net:end.closed[0].net,phases:a.filter(x=>x.phase).map(x=>x.phase),termination:end.termination});
