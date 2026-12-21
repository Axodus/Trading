// Offline evidence audit for c186ff3. No signal generation or holdout scoring.
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {normalizeCompass} from '../../trading-core/services/trading-core/dev/white-rabbit/compass-adapter.mjs';

const dir=new URL('../../ema_strategy_dev/data/',import.meta.url);
const minute=60000, seen=new Set(), totals=[0,0,0,0];
const iso=t=>new Date(t).toISOString();
function cli(name,frame,reason){
  const file=new URL('../../trading-core/services/trading-core/dev/white-rabbit/'+name+'.mjs',import.meta.url);
  const out=spawnSync(process.execPath,[fileURLToPath(file)],{
    encoding:'utf8',input:JSON.stringify({schemaVersion:1,frames:[frame]})});
  assert.equal(out.status,0,out.stderr);
  const result=JSON.parse(out.stdout).results[0];
  assert.equal(result.reason,reason);
  assert.equal(result.entryAllowed,false);
  console.log(name,reason);
}
for(const file of readdirSync(dir).filter(f=>f.includes('_1m')&&f.endsWith('.json')).sort()){
  const bytes=readFileSync(new URL(file,dir));
  const sha=createHash('sha256').update(bytes).digest('hex');
  if(seen.has(sha)){console.log('duplicate',file);continue;}
  seen.add(sha);
  const rows=JSON.parse(bytes);
  const start=rows[0][0], end=rows.at(-1)[6]+1;
  assert.equal(start%minute,0);
  rows.forEach((row,i)=>{
    assert.equal(row.length,12);
    assert.equal(row[0],start+i*minute);
    assert.equal(row[6]+1,row[0]+minute);
  });
  const counts=[1,5,15,30].map(n=>Math.floor(end/(minute*n))-Math.ceil(start/(minute*n)));
  counts.forEach((n,i)=>totals[i]+=n);
  console.log(file,sha.slice(0,12),iso(start),iso(end),counts);
}
console.log('unique symbol windows M1/M5/M15/M30',totals);
const genericCloses=new Set(), paperCloses=new Set();
for(const path of process.argv.slice(2)){
  const lines=readFileSync(path,'utf8').trim().split('\n');
  const rows=lines.map(s=>JSON.parse(s));
  const has=field=>lines.filter(l=>l.includes('"'+field+'"')).length;
  console.log('journal',rows.length,{capturedAt:has('capturedAt'),bars:has('bars'),
    receivedAt:has('receivedAt'),specific:has('MICROTREND_SCALPER_V1_0')});
  const generic=rows.filter(r=>r.type==='M5_CLOSE' && r.modelVersion==='COMPASS_M5_TREND_V0_3_PULLBACK_HOT');
  if(generic.length){
    for(const row of generic) genericCloses.add(row.observedM5CloseAt);
    console.log('generic samples',generic.length,generic[0].sampledAt,generic.at(-1).sampledAt);
    assert.throws(()=>normalizeCompass(generic[0],Date.parse(generic[0].sampledAt)),/COMPASS_ENVELOPE_INVALID/);
    continue;
  }
  const polls=rows.filter(r=>r.status==='POLL'&&r.close&&r.published&&r.at);
  if(!polls.length)continue;
  const closes=new Set(polls.map(r=>r.close));
  for(const t of closes) paperCloses.add(iso(Math.floor(Date.parse(t)/300000)*300000));
  const late=new Set([...closes].filter(t=>polls.filter(r=>r.close===t).every(r=>Date.parse(r.published)>Date.parse(t))));
  console.log('M1 distinct closes, publication after close',closes.size,late.size,polls[0].close,polls.at(-1).close);
  const sample=polls.find(r=>r.newBars>0);
  // Probe rejection only. Never substitute poll time for snapshot capture time.
  const incomplete={evaluatedAt:sample.at,paperM1:{touch:sample}};
  cli('core-trace',{...incomplete,side:'LONG'},'SENTINEL_INVALID_OR_STALE');
  cli('touch-replay',incomplete,'INVALID_UTC');
}
console.log('distinct generic M5 / coincident paper buckets only',
  genericCloses.size,[...genericCloses].filter(t=>paperCloses.has(t)).length);
