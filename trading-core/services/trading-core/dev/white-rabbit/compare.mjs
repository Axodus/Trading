import {session} from './risk-lifecycle.mjs';
import {variants,experiment} from './risk-policy.mjs';
import {signal,base} from './scenario.mjs';
const sum=(items,f)=>items.reduce((s,x)=>s+f(x),0);
const iso=t=>new Date(t).toISOString();

// Fixed synthetic paths. All variants observe exactly the same timestamped marks.
function tape(){
  const events=[];
  for(let i=0;i<4;i++){
    const n=i*6, side=i%2?'SHORT':'LONG', sign=i%2?-1:1;
    const end=base+n*300000+900000;
    const m15={symbol:'TESTUSDT',closeAt:iso(end),availableAt:iso(end+1000),
      expiresAt:iso(end+900000),close:100-sign,ema9:100};
    events.push(signal(n,'TESTUSDT',side,i<2?2:4),signal(n,'ALTUSDT','LONG'),
      signal(n+1,'TESTUSDT',side,i<2?2:4),
      {at:end+1000,price:104-sign,symbol:'TESTUSDT',m15},
      {at:end+2000,price:104+sign*[24,-10,-9,14][i],symbol:'TESTUSDT'},
      {at:end+3000,price:104+sign*25,symbol:'TESTUSDT'},
      {at:end+4000,price:i%2?98:125,symbol:'ALTUSDT'});
  }
  return events;
}
async function run(events,p,variant){
  const r=session(':memory:',p,variant);
  r.start();
  try {
    for(const event of events) await r.step(event);
    const state=r.read();
    if(state.open.length) throw Error('UNMARKED_END');
    return state;
  } finally {r.close();}
}
function stats(runs){
  const trades=runs.flatMap(s=>s.closed);
  const loss=-sum(trades,t=>Math.min(0,t.net));
  let drawdown=0, exposure=0;
  for(const s of runs){
    let peak=experiment.equity;
    for(const a of s.audit){
      peak=Math.max(peak,a.marked);
      drawdown=Math.max(drawdown,peak-a.marked);
      exposure=Math.max(exposure,a.exposure);
    }
  }
  return {trades:trades.length,denied:sum(runs,s=>s.audit.filter(a=>a.risk==='RISK_REJECTED').length),
    net:sum(trades,t=>t.net),cost:sum(trades,t=>t.cost),meanR:sum(trades,t=>t.r)/trades.length,
    profitFactor:loss?sum(trades,t=>Math.max(0,t.net))/loss:null,
    stops:trades.filter(t=>t.reason==='STOP').length,meanSeconds:sum(trades,t=>t.at-t.opened)/1000/trades.length,
    drawdown,exposure,distributionR:trades.map(t=>t.r)};
}
export async function compare(p=experiment){
  const events=tape(), rows=[], matched=new Map();
  for(const variant of variants){
    const isolated=[];
    for(const entry of events.filter(e=>e.frame)){
      const marks=events.filter(e=>e.symbol===entry.frame.symbol && e.at>entry.at && e.at<entry.at+1800000);
      isolated.push(await run([entry,...marks],p,variant));
    }
    const trades=isolated.flatMap(s=>s.closed);
    if(trades.length!==isolated.length) throw Error('UNMATCHED_SIGNAL');
    matched.set(variant,new Map(trades.map(t=>[t.key,t])));
    const pair={variant,isolated:stats(isolated),portfolio:stats([await run(events,p,variant)])};
    if(variant.startsWith('B')){
      const changes=trades.map(t=>t.net-matched.get('A'+variant[1]).get(t.key).net);
      pair.foregone=sum(changes,d=>Math.max(0,-d));
      pair.avoided=sum(changes,d=>Math.max(0,d));
    }
    rows.push(pair);
  }
  return rows;
}
