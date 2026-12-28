import test from 'node:test';
import assert from 'node:assert/strict';
import {experiment,fixedTarget,violations} from './risk-policy.mjs';
import {fingerprint,protectionReady} from './protection.mjs';

test('targets use the fill and round inward on the instrument tick',()=>{
  assert.equal(fixedTarget(123.45,1,20,'0.01'),123.69);
  assert.equal(fixedTarget(123.45,-1,20,'0.01'),123.21);
  assert.throws(()=>fixedTarget(123.451,1,20,'0.01'),/FILL_OFF_TICK/);
  assert.throws(()=>fixedTarget(100,-1,20,undefined),/TARGET_PRECISION/);
  const p={...experiment,targetBps:20};
  const order={symbol:'TESTUSDT',group:'one',sign:1,price:100,target:100.1,cost:0.14,
    quantity:1,notional:100,initialR:1,margin:50,stop:99};
  assert.deepEqual(violations(p,order,[],1000),['REWARD_DOES_NOT_COVER_COST']);
  assert.deepEqual(violations(experiment,order,[],1000),[]);
});

test('admissions need current acknowledged capacity for positions and candidate',()=>{
  const at=Date.parse('2026-12-16T11:00:01Z'),runId='fixture-run';
  const snapshot={closeAt:'2026-12-16T11:00:00Z',validUntil:'2026-12-16T11:01:00Z',
    rows:[{symbol:'APTUSDT',kind:'CONTINUITY_ONLY',status:'AVAILABLE'},
      {symbol:'TESTUSDT',kind:'CANDIDATE',status:'AVAILABLE'}]};
  const priority={schemaVersion:1,runId,closeAt:snapshot.closeAt,expiresAt:snapshot.validUntil,
    snapshotSha256:fingerprint(snapshot),limit:10,reservedWeight:2,prioritySatisfied:true,
    protected:['APTUSDT','TESTUSDT']};
  const packet={at,runId,touch:{snapshot},priority};
  assert.equal(protectionReady(packet,['APTUSDT'],'TESTUSDT'),true);
  for(const patch of [{limit:11},{reservedWeight:11},{reservedWeight:1},{prioritySatisfied:false},
    {protected:['TESTUSDT']},{snapshotSha256:'wrong'},{runId:'other'}])
    assert.equal(protectionReady({...packet,priority:{...priority,...patch}},['APTUSDT'],'TESTUSDT'),false);
});
