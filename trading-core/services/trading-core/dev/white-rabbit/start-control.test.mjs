import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fingerprint} from './protection.mjs';
import {publishStart,revokeStart,readStart,pendingProofMatches,reservationConfirmed,sessionConfirmed,validFirstPacket,SESSION_MS,WARMUP_MS} from './start-control.mjs';

test('START is atomic, exclusive, bounded and confirmed exactly',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wr-start-'));
  try{
    const t=1800000000000, id='fixture-run';
    assert.throws(()=>publishStart(dir,id,t,t+SESSION_MS-1),/START_SCOPE/);
    const s=publishStart(dir,id,t,t+SESSION_MS);
    assert.deepEqual(s,{schemaVersion:1,runId:id,startAt:t,expiresAt:t+SESSION_MS});
    const file=path.join(dir,'start.json');
    assert.equal(fs.statSync(file).mode&0o777,0o640);
    assert.deepEqual(JSON.parse(fs.readFileSync(file)),s);
    assert.throws(()=>publishStart(dir,id,t,t+SESSION_MS),{code:'EEXIST'});
    assert.deepEqual(fs.readdirSync(dir),['start.json']);
    const health={status:'READY',execution:'DISABLED',session:s,expiresAt:new Date(s.expiresAt).toISOString()};
    assert.equal(sessionConfirmed(health,s),true);
    for(const session of [null,{...s,runId:'other'},{...s,startAt:t+1},{...s,expiresAt:s.expiresAt+1}])
      assert.equal(sessionConfirmed({...health,session},s),false);
    assert.equal(sessionConfirmed({...health,expiresAt:'wrong'},s),false);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('warmup keeps T0, rejects stale observations and revokes only its own START',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wr-warmup-'));
  const t=1800000000000;
  try{
    const s=publishStart(dir,'fixture-run',t,t+SESSION_MS);
    const file=path.join(dir,'start.json');
    assert.equal(fs.statSync(file).nlink,1);
    assert.equal(validFirstPacket({startAt:t,at:t+45000},t+45001,t+44900),true);
    assert.equal(validFirstPacket({startAt:t,at:t+WARMUP_MS+1},t+WARMUP_MS+1,t),false);
    assert.equal(validFirstPacket({startAt:t,at:t+45000},t+50000,t),false);
    assert.equal(validFirstPacket({startAt:t,at:t-1},t,t),false);
    fs.renameSync(file,file+'.old');
    fs.writeFileSync(file,JSON.stringify(s));
    assert.equal(revokeStart(s),false);
    fs.unlinkSync(file);
    fs.renameSync(file+'.old',file);
    assert.equal(revokeStart(s),true);
    assert.equal(fs.existsSync(file),false);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('adopt existing control without reissuing; require a positive bound reservation',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wr-adopt-'));
  const t=1800000000000, now=t+90000;
  try{
    const s=publishStart(dir,'fixture-run',t,t+SESSION_MS);
    const before=fs.readFileSync(path.join(dir,'start.json'),'utf8');
    assert.deepEqual(readStart(dir,s.runId,t+SESSION_MS,now),s);
    assert.throws(()=>readStart(dir,'other-run',t+SESSION_MS,now));
    assert.equal(validFirstPacket({startAt:t,at:now,adoptedStart:true},now,now),true);
    assert.equal(validFirstPacket({startAt:t,at:now,adoptedStart:true},now+5000,now),false);
    assert.equal(validFirstPacket({startAt:t,at:t+7200000,adoptedStart:true},t+7200000,t),false);
    const snapshot={closeAt:new Date(now-1000).toISOString(),validUntil:new Date(now+30000).toISOString(),
      rows:[{symbol:'TESTUSDT',status:'AVAILABLE'}]};
    const priority={schemaVersion:1,runId:s.runId,snapshotSha256:fingerprint(snapshot),
      closeAt:snapshot.closeAt,expiresAt:snapshot.validUntil,limit:10,reservedWeight:1,
      prioritySatisfied:true,protected:['TESTUSDT']};
    const packet={runId:s.runId,at:now,touch:{snapshot},priority};
    const h={status:'READY',execution:'DISABLED',m1:'AVAILABLE',session:s,expiresAt:new Date(s.expiresAt).toISOString()};
    assert.equal(reservationConfirmed(h,s,packet,'TESTUSDT'),true);
    for(const patch of [{reservedWeight:0},{runId:'other'},{snapshotSha256:'wrong'},
      {expiresAt:new Date(now-1).toISOString()},{protected:[]}])
      assert.equal(reservationConfirmed(h,s,{...packet,priority:{...priority,...patch}},'TESTUSDT'),false);
    fs.writeFileSync(path.join(dir,'request.json'),JSON.stringify({schemaVersion:1,runId:s.runId,
      at:now,open:[],pending:['TESTUSDT']}),{mode:0o640});
    assert.equal(pendingProofMatches(dir,s.runId,'TESTUSDT',now+1000),true);
    assert.equal(pendingProofMatches(dir,'other','TESTUSDT',now),false);
    assert.equal(fs.readFileSync(path.join(dir,'start.json'),'utf8'),before);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
