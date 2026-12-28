import test from 'node:test';
import assert from 'node:assert/strict';
import {historyBars} from './local-evidence.mjs';
import {atr14} from './risk-policy.mjs';
import {createTrace} from './core-trace.mjs';
import {frame} from './core-fixture.mjs';

const cutoff=1800000000000;
const iso=t=>new Date(t).toISOString();
function windowAt(end) {
  const bars=Array.from({length:50},(_,i)=>{
    const t=end-(49-i)*60000;
    return {symbol:'TESTUSDT',openAt:iso(t-60000),closeAt:iso(t),receivedAt:iso(t+100),
      open:'100',close:'100',high:'101',low:'99'};
  });
  return {capturedAt:iso(end+500),snapshot:{source:'BINANCE_USDM_PUBLIC_REST',interval:'1m',
    schemaVersion:1,closeAt:iso(end),validUntil:iso(end+60000),publishedAt:iso(end+300),
    rows:[{symbol:'TESTUSDT',status:'AVAILABLE',bars}]}};
}
test('ATR uses 75 contiguous closed minutes, agreeing overlaps and recorder time',()=>{
  const early=windowAt(cutoff-30*60000), latest=windowAt(cutoff);
  const build=(a,t=cutoff+1000)=>historyBars(a,'TESTUSDT',cutoff,t);
  const bars=build([early,latest]);
  assert.equal(atr14(bars,{symbol:'TESTUSDT',m5CloseAt:iso(cutoff)},cutoff+1000),2);
  assert.throws(()=>build([latest]),/ATR_WINDOW/);
  assert.throws(()=>build([early,latest],cutoff+499),/ATR_WINDOW/);
  assert.throws(()=>build([windowAt(cutoff-51*60000),latest]),/ATR_WINDOW/);
  latest.snapshot.rows[0].bars[0].low='98';
  assert.throws(()=>build([early,latest]),/ATR_CONFLICT/);
});
test('legacy and observed source paths are disjoint',()=>{
  const f=frame();
  assert.equal(createTrace({localObservation:true})(f).reason,'SENTINEL_INVALID_OR_STALE');
  f.sentinel.source='BINANCE_USDM_PUBLIC_REST';
  assert.equal(createTrace()(f).reason,'SENTINEL_INVALID_OR_STALE');
});
