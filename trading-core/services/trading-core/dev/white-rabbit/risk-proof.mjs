import {calibrate} from "./calibration.mjs";

import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {session} from './risk-lifecycle.mjs';
import {signal} from './scenario.mjs';
import {experiment as p} from './risk-policy.mjs';
const calibration=calibrate();
assert.equal(calibration.bufferATR,p.bufferATR);
if(!process.argv[2]) console.log({calibration});
const db='/tmp/proof.db', first=signal();
if(process.argv[2]==='open'){
  const r=session(db,p,'A1');
  r.start();
  assert.equal((await r.step(first)).reason,'OPEN');
  r.close();
  process.exit(0);
}
execFileSync(process.execPath,['risk-proof.mjs','open']);
const r=session(db,p,'A1');
r.start();
assert.equal(r.read().open.length,1);
assert.equal((await r.step(first)).reason,'DUPLICATE_M5');
const mark=(event,price,offset=1000)=>({at:event.at+offset,symbol:event.frame.symbol,price});
assert.equal((await r.step(signal(0,'TESTUSDT','SHORT'))).reason,'DUPLICATE_M5');
r.pause();
assert.equal((await r.step({...mark(first,103),temperature:'COLD',alert:true})).reason,'PROTECTED');
assert.equal((await r.step(mark(first,100,2000))).reason,'STOP');
assert.equal(r.read().closed[0].r,-1);
await assert.rejects(r.step(signal(1)),{code:'PRODUCT_GATE_BLOCKED'});
r.start();
assert.equal((await r.step(signal(1))).reason,'OPEN');
assert.equal((await r.step(signal(1,'ALTUSDT','SHORT'))).reason,'OPEN');
assert.equal(r.read().open.length,2);
assert.equal((await r.step(signal(2))).reasons[0],'NO_PYRAMIDING');
assert.equal((await r.step(mark(signal(2,'ALTUSDT'),80))).reason,'TARGET');
assert.equal(r.close().status,'stopped');
assert.throws(()=>session(db,p,'B1'),/RUN_BINDING/);
const vetoes=[];
for(const [field,value,code] of [
  ['trade',9,'TRADE_RISK'],['portfolio',15,'PORTFOLIO_RISK'],['notional',400,'NOTIONAL'],
  ['cluster',400,'CORRELATION'],['positions',1,'CONCURRENT'],['maxLeverage',1,'MARGIN']
]){
  const test=session(':memory:',{...p,[field]:value},'A1');
  test.start();
  if(!['trade','maxLeverage'].includes(field)) assert.equal((await test.step(first)).reason,'OPEN');
  const denied=await test.step(signal(0,'ALTUSDT'));
  assert.equal(denied.risk,'RISK_REJECTED');
  assert.deepEqual(denied.reasons,[code]);
  assert.ok(!test.read().open.some(o=>o.symbol==='ALTUSDT'));
  vetoes.push(code);
  test.close();
}
const test=session(':memory:',p,'A1');
test.start();
const bad=signal();
bad.bars[14].received=first.at+1;
await assert.rejects(test.step(bad),/ATR_EVIDENCE/);
const stale=signal();
stale.frame.compass=null;
assert.equal((await test.step(stale)).reason,'COMPASS_ENVELOPE_INVALID');
assert.equal(test.read().open.length,0);
assert.equal((await test.step(first)).risk,'RISK_CHECK_APPROVED');
const locked=test.read().open[0];
assert.equal(locked.atr,2);
assert.equal(locked.stop,100);
assert.ok(locked.initialR<=p.budget);
assert.equal((await test.step(mark(first,locked.target))).reason,'TARGET');
assert.equal(test.read().closed[0].initialR,locked.initialR);
test.close();
console.log({mode:'SYNTHETIC_DEV',restart:'DUPLICATE_M5',reentry:true,multiAsset:true,vetoes});
const {compare}=await import('./compare.mjs');
const report=await compare();
const stress=await compare({...p,slipBps:6});
assert.equal(report.length,7);
for(const row of report){
  assert.equal(row.isolated.trades,12);
  assert.equal(row.portfolio.trades,8);
  assert.equal(row.portfolio.denied,4);
  if(row.variant.startsWith('B')) assert.ok(row.foregone>0 && row.avoided>0);
  console.log(JSON.stringify({...row,stressNet:stress.find(x=>x.variant===row.variant).portfolio.net},
    (_,v)=>typeof v==='number'?Number(v.toFixed(4)):v));
}
