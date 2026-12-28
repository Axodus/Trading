import test from 'node:test';
import assert from 'node:assert/strict';
import {qualifiedCandidates, createQualifiedCandidateReader} from './qualified-candidates.mjs';
import {frame} from './core-fixture.mjs';
const C=1800000000000, iso=n=>new Date(n).toISOString();
function sentinel(symbol='TESTUSDT',side='LONG') {
  return {snapshotVersion:3,readModelVersion:1,profileId:'M30',mode:'LIVE_DEV_PUBLIC',
    source:'BINANCE_USDM_PUBLIC_REST',health:'VALID_DATA',asOfAt:iso(C+100),
    availableAt:iso(C+100),validUntil:iso(C+1800000),
    lastRound:{trigger:'SCHEDULE',terminalState:'COMPLETED',status:'SUCCESS_WITH_CANDIDATES',
      closeAt:iso(C),collectedAt:iso(C+20),finishedAt:iso(C+100),universeCount:1,evaluatedCount:1},
    coverage:{supported:1,evaluated:1,missing:0},
    rows:[{symbol,side,direction:side,state:'ELIGIBLE',skipped:false,admissibility:null,lastObservedAt:iso(C)}]};
}
test('qualified reader uses exact profile, current scheduled round and matching side',async()=>{
  const s=sentinel(), c=frame('LONG','TESTUSDT',C).compass, now=C+120200;
  assert.deepEqual(qualifiedCandidates(s,c,now),['TESTUSDT']);
  assert.throws(()=>qualifiedCandidates({...s,lastRound:{...s.lastRound,trigger:'MANUAL'}},c,now),/INCOMPLETE/);
  assert.throws(()=>qualifiedCandidates(s,{...c,profile:'GENERIC'},now),/ENVELOPE_INVALID/);
  assert.throws(()=>qualifiedCandidates(s,frame('SHORT','TESTUSDT',C).compass,now),/CONTEXT_MISMATCH/);
  assert.deepEqual(qualifiedCandidates({...s,rows:[{...s.rows[0],state:'EXCLUDED'}]},c,now),[]);
  const reader=createQualifiedCandidateReader({enabled:true,clock:()=>now,
    fetchImpl:async()=>({ok:true,json:async()=>s}), readCompass:async()=>c});
  assert.deepEqual(await reader.getCandidates(),['TESTUSDT']);
  assert.equal(reader.status(),'QUALIFIED');
  const missing=createQualifiedCandidateReader({enabled:true,fetchImpl:async()=>({ok:false})});
  await assert.rejects(()=>missing.getCandidates());
  assert.equal(missing.status(),'UNAVAILABLE');
});
