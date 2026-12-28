import test from 'node:test';
import assert from 'node:assert/strict';
import {experiment,plan,violations} from './risk-policy.mjs';
import {signal} from './scenario.mjs';
import {createTrace} from './core-trace.mjs';
const p={...experiment,mode:'WR_LOCAL_A1',sizeMode:'MINIMUM_DEV',leverage:10,maxLeverage:10};
const {frame,bars,price}=signal();
const candidate=createTrace()(frame);
const size=policy=>plan(policy,'A1',frame,candidate,bars,price);
test('minimum step at 10x retains structural stop and unit costs',()=>{
  const o=size(p),prior=size(experiment);
  assert.equal(o.stop,prior.stop);
  assert.equal(o.target,prior.target);
  assert.ok(o.notional>=5 && (o.quantity-p.step)*price<5);
  assert.equal(o.margin,o.notional/10);
  assert.ok(o.initialR<=p.trade);
  assert.deepEqual(violations({...p,cluster:4},o,[],p.equity),['CORRELATION']);
});
test('minimum never overrides budget or leverage veto',()=>{
  assert.throws(()=>size({...p,budget:0.001}),/MINIMUM_OVER_BUDGET/);
  assert.throws(()=>size({...p,maxLeverage:3}),/MINIMUM_SCOPE/);
  assert.throws(()=>size({...p,mode:'other'}),/MINIMUM_SCOPE/);
});
