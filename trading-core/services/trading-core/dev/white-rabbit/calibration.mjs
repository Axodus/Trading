import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {atr14} from './risk-policy.mjs';

// Scale check only. First seven UTC days. No eligibility, arrivals or signals inferred.
export function calibrate(){
  const bytes=readFileSync('/input.json');
  assert.equal(createHash('sha256').update(bytes).digest('hex'),
    'aedfcd39137c10f66b79100c7d13fa7f2f586d1d2cb5de71d43c7702ebfeae5a');
  const start=Date.parse('2026-06-23T00:00:00Z');
  const rows=JSON.parse(bytes.toString()).slice(0,7*1440);
  assert.equal(rows.length,10080);
  const bars=[], ratios=[];
  for(let i=0;i<rows.length;i+=5){
    const group=rows.slice(i,i+5);
    group.forEach((r,j)=>{
      assert.equal(r[0],start+(i+j)*60000);
      assert.equal(r[6],r[0]+59999);
    });
    const end=group.at(-1)[6]+1;
    const bar={symbol:'BTCUSDT',end,high:Math.max(...group.map(r=>+r[2])),
      low:Math.min(...group.map(r=>+r[3])),close:+group.at(-1)[4]};
    if(bars.length>=15){
      const prev=bars.at(-1);
      const atr=atr14(bars.slice(-15),{symbol:bar.symbol,m5CloseAt:new Date(prev.end).toISOString()},null);
      ratios.push(Math.abs(bar.close-prev.close)/atr);
    }
    bars.push(bar);
  }
  ratios.sort((a,b)=>a-b);
  const median=ratios[Math.floor(ratios.length/2)];
  return {sample:ratios.length,median,bufferATR:Math.max(0.25,Math.round(median*4)/4)};
}
