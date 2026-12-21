import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createFederatedMarketDataAuthority} from './federated-market-data-authority.mjs';

const apiRevision='a'.repeat(40), corePatch='b'.repeat(64);
const policyFor=(now=Date.now())=>({
  schemaVersion:1,policyId:'fixture-policy',authorityRef:'AXODUS-EXEC-MANDATE-FEDERATED-MARKET-DATA-01',
  issuedAt:new Date(now-1000).toISOString(),expiresAt:new Date(now+60000).toISOString(),
  instanceCount:1,instanceId:'fixture-api-one',
  expectedApiBaseRevision:'d171a714a709da44f5d0780f72bb323bf1b00617',expectedApiRevision:apiRevision,
  expectedCoreBaseRevision:'3a28e762b8a39cb5d57432e5eed9f50ec30b7425',
  expectedCoreRevision:'c'.repeat(40),expectedCorePatchSha256:corePatch,
  rest:{windowSeconds:60,weightPer60s:600,p0WeightPer60s:300,p1WeightPer60s:200,p2WeightPer60s:100},
  websocket:{maxConnections:10,maxSubscriptions:10,controlMessagesPerSecond:10,
    p0ControlMessagesPerSecond:4,p1ControlMessagesPerSecond:3,p2ControlMessagesPerSecond:3,
    reconnectBaseMs:250,reconnectMaxMs:8000,reconnectMaxAttemptsPer5m:20},
  demand:{p0:3,p1:5,p2:2,uniqueSymbols:10,historyCandles:50},
});

function withFixture(policy, fn) {
  const keys=['AXODUS_FED_M1_TRANSPORT_ENABLED','AXODUS_HUMMINGBOT_API_REVISION','AXODUS_HUMMINGBOT_API_BASE_REVISION',
    'AXODUS_HUMMINGBOT_CORE_REVISION','AXODUS_HUMMINGBOT_CORE_BASE_REVISION','AXODUS_HUMMINGBOT_CORE_PATCH_SHA256'];
  const before=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
  process.env.AXODUS_FED_M1_TRANSPORT_ENABLED='1';
  process.env.AXODUS_HUMMINGBOT_API_REVISION=apiRevision;
  process.env.AXODUS_HUMMINGBOT_API_BASE_REVISION='d171a714a709da44f5d0780f72bb323bf1b00617';
  process.env.AXODUS_HUMMINGBOT_CORE_REVISION='c'.repeat(40);
  process.env.AXODUS_HUMMINGBOT_CORE_BASE_REVISION='3a28e762b8a39cb5d57432e5eed9f50ec30b7425';
  process.env.AXODUS_HUMMINGBOT_CORE_PATCH_SHA256=corePatch;
  const directory=mkdtempSync(join(tmpdir(),'fed-policy-'));
  const path=join(directory,'policy.json'), bytes=Buffer.from(JSON.stringify(policy));
  writeFileSync(path,bytes,{mode:0o600});
  const authority=createFederatedMarketDataAuthority({policyPath:path,
    expectedSha256:createHash('sha256').update(bytes).digest('hex'),clock:()=>Date.now()});
  try { return fn(authority,path); }
  finally {
    rmSync(directory,{recursive:true,force:true});
    for(const key of keys) { if(before[key]===undefined) delete process.env[key]; else process.env[key]=before[key]; }
  }
}

test('hash-pinned current policy authorizes bounded M1 feed only',()=>{
  withFixture(policyFor(),authority=>{
    const permit=authority.authorizeFeed({symbol:'BTCUSDT',priority:'P0'});
    assert.equal(permit.policyId,'fixture-policy');
    assert.equal(permit.priority,'P0');
    assert.equal(permit.instanceId,'fixture-api-one');
    assert.throws(()=>authority.authorizeFeed({symbol:'BTCUSDT',priority:'P3'}),/FED_PRIORITY_INVALID/);
    assert.throws(()=>authority.authorizeFeed({symbol:'BTC-USDT',priority:'P1'}),/FED_SYMBOL_INVALID/);
  });
});

test('missing explicit M1 gate keeps a valid policy non-authorizing',()=>{
  const policy=policyFor();
  withFixture(policy,authority=>{
    delete process.env.AXODUS_FED_M1_TRANSPORT_ENABLED;
    assert.equal(authority.isCurrent(),false);
    assert.throws(()=>authority.policy(),/FED_M1_TRANSPORT_DISABLED/);
  });
});

test('changed policy bytes and stale or overallocated policy fail closed',()=>{
  const good=policyFor();
  withFixture(good,(authority,path)=>{
    writeFileSync(path,JSON.stringify({...good,policyId:'tampered'}));
    assert.equal(authority.isCurrent(),false);
    assert.throws(()=>authority.policy(),/FED_POLICY_DIGEST_MISMATCH/);
  });
  const expired=policyFor(Date.now()-120000);
  withFixture(expired,authority=>assert.throws(()=>authority.policy(),/FED_POLICY_EXPIRED_OR_FUTURE/));
  const overloaded=policyFor(); overloaded.rest.p2WeightPer60s=101;
  withFixture(overloaded,authority=>assert.throws(()=>authority.policy(),/FED_REST_ALLOCATION_INVALID/));
  const wsOverloaded=policyFor(); wsOverloaded.websocket.p2ControlMessagesPerSecond=4;
  withFixture(wsOverloaded,authority=>assert.throws(()=>authority.policy(),/FED_WEBSOCKET_ALLOCATION_INVALID/));
});

test('runtime source revision mismatch blocks transport authority',()=>{
  const policy=policyFor();
  withFixture(policy,authority=>{
    process.env.AXODUS_HUMMINGBOT_CORE_REVISION='0'.repeat(40);
    assert.equal(authority.isCurrent(),false);
    assert.throws(()=>authority.policy(),/FED_RUNTIME_REVISION_UNVERIFIED/);
  });
});
