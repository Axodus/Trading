import {frame} from './core-fixture.mjs';
export const base=1800000000000;
export function signal(i=0,symbol='TESTUSDT',side='LONG',range=2){
  const end=base+i*300000;
  const f=frame(side,symbol,end);
  const price=104; // Independent synthetic decision quote after touch availability.
  const bars=Array.from({length:15},(_,n)=>{
    const t=end-(14-n)*300000;
    return {symbol,end:t,received:t+50,high:104+range/2,low:104-range/2,close:104};
  });
  return {at:Date.parse(f.evaluatedAt),frame:f,price,bars};
}
