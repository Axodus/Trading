import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
const root=process.env.TEST_RUNTIME??'payload';
const mod = await import(pathToFileURL(join(process.cwd(),root,'trading-core/services/trading-core/dev/sentinel-profile-watch/profile-watch.mjs')));
const at=Date.parse('2026-12-08T09:30:00Z');
test('retains existing DEV history and persists a full-universe scheduled round', async ()=>{
 const dir=await mkdtemp(join(tmpdir(),'sentinel-store-transition-'));
 try {
  const store=new mod.ProfileWatchStore(dir), initial=await store.read();
  const profile=initial.profiles.M30;
  const symbols=Array.from({length:517},(_,i)=>'CASE'+i+'USDT');
  const prev=new Date(at-1800000).toISOString();
  initial.fixtureIdentity='SENTINEL_MANUAL_M30_R1M';
  initial.source='SIMULATED_PUBLIC_REST';
  initial.cursor=8;
  initial.watchdog.enabled=true;
  initial.watchdog.status='ARMED';
  profile.softPolicyRevision=mod.M30_DEV_SOFT_POLICY;
  profile.softWickCeiling=mod.M30_DEV_WICK_CEILING;
  for(const symbol of symbols.slice(0,19)) profile.pairs[symbol]={symbol,profileId:'M30',state:'WATCH',votes:[],lastCycleAt:prev};
  const coverage={skipped:Array.from({length:500},(_,i)=>({symbol:'HIST'+i+'USDT',reason:'BUDGET_NOT_REEVALUATED'})),
    baseExcluded:Array.from({length:439},(_,i)=>({symbol:'OUTSIDE'+i+'USDT',reason:'BASE_MARKET_FILTER'}))};
  for(let i=8;i>=1;i--)profile.history.push({closeAt:new Date(at-i*1800000).toISOString(),status:'SUCCESS_NO_ELIGIBLE_CANDIDATES',coverage:structuredClone(coverage),changes:[]});
  profile.lastRound=profile.history.at(-1);
  const before=()=>JSON.stringify(initial,null,2)+'\n';
  const extra=1921239-Buffer.byteLength(before());
  assert.ok(extra>0);
  profile.history[0].changes.push({symbol:'LEGACYUSDT',state:'WATCH',change:'LEGACY_FIXTURE_PADDING',reasons:['']});
  profile.history[0].changes[0].reasons[0]='x'.repeat(1921239-Buffer.byteLength(before()));
  assert.equal(Buffer.byteLength(before()),1921239);
  await writeFile(store.statePath,before(),{mode:0o600});
  const cutoff=new Date(at).toISOString();
  const result={parameterRevision:'M30_VOLUME_UNIVERSE_DEV_V2',discoveredSymbols:symbols,
    allocation:{selected:symbols,skipped:[],policyRevision:'M30_VOLUME_UNIVERSE_DEV_V2'},
    history:[{status:'SUCCESS_WITH_CANDIDATES',candleCutoffAt:cutoff,coverage:{evaluatedCount:symbols.length},rows:symbols.map(symbol=>({
      symbol,state:'ELIGIBLE',direction:'LONG',closedCandleCloseTime:at-1,hardFilters:'PASS',
      wideChecks:{PERSISTENT_MOVEMENT:true,CANDLE_QUALITY:true,TREND_ALIGNMENT:true},reasons:['watch:awaiting-confirmation']
    }))}]};
  const watch=mod.createProfileWatch({store,collectCycle:async()=>result,clock:()=>at+116000,
    fixture:{schemaVersion:1,profileId:'M30',identity:initial.fixtureIdentity,cycles:[]},
    sourceMode:initial.source,softPolicyRevision:mod.M30_DEV_SOFT_POLICY});
  if(process.env.EXPECT_LEGACY_FAILURE){
   await assert.rejects(watch.runCycle('SCHEDULE'),{message:'STATE_BUDGET_EXCEEDED'});
   assert.equal(Buffer.byteLength(await readFile(store.statePath)),1921239);
  }else{
   await watch.runCycle('SCHEDULE');
   const saved=await store.read();
   assert.equal(saved.cursor,9);
   assert.equal(saved.profiles.M30.history.length,9);
   assert.equal(Object.keys(saved.profiles.M30.pairs).length,517);
   assert.equal(saved.profiles.M30.lastRound.evaluatedCount,517);
   assert.equal(saved.watchdog.enabled,true);
  }
 } finally { await rm(dir,{recursive:true,force:true}); }
});
