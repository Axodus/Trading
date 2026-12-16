import {createInterface} from 'node:readline';
import {networkInterfaces} from 'node:os';
import {session} from './risk-lifecycle.mjs';
import {experiment} from './risk-policy.mjs';
import {normalizeCompass} from './compass-adapter.mjs';
import {readWindow} from './touch-replay.mjs';
import {signal} from './local-evidence.mjs';
import {protectionReady} from './protection.mjs';
import {validFirstPacket,SESSION_MS} from './start-control.mjs';

if(Object.keys(networkInterfaces()).some(x=>x!=='lo'))throw Error('NETWORK_ENABLED');
const follow=process.argv[2]==='--follow-minimum';
const s20=process.argv[2]==='--s20';
const minimum=s20||follow||process.argv[2]==='--minimum';
const joined=Date.now();
let previous=0,live=false;
const log=x=>console.log(JSON.stringify(x));
const captures=[],pending=new Map(),seen=new Set(),last=new Map();
let run,start,deadline,entryDeadline,runId,uncertain=false;
for await(const line of createInterface({input:process.stdin})){
  const packet=JSON.parse(line);
  if(!run){
    if(packet.type!=='START'||(s20?!validFirstPacket(packet,Date.now(),joined):
      (!follow&&Math.abs(Date.now()-packet.at)>4000)||packet.at>joined+4000))throw Error('START_TIME');
    start=s20 ? packet.startAt : packet.at;
    if(s20&&Date.parse(packet.expiresAt)!==start+SESSION_MS)
      throw Error('START_CONTROL_TIME');
    entryDeadline=start+(s20?7200000:1800000);
    deadline=start+(s20?10800000:1800000);
    runId=packet.runId;
    if(s20 ? typeof runId!=='string'||deadline>Date.parse(packet.expiresAt)||!protectionReady(packet,[])
      : deadline>Date.parse('2026-12-16T14:08:00Z'))throw Error('SCOPE_OR_PRIORITY_UNAVAILABLE');
    captures.push(...packet.history);
    const groups=Object.fromEntries(packet.state.rows.filter(r=>r.state==='ELIGIBLE'&&/^[A-Z0-9]+USDT$/.test(r.symbol))
      .map(r=>[r.symbol,'shared']));
    const policy={...experiment,groups,mode:'WR_LOCAL_A1',
      ...(minimum?{sizeMode:'MINIMUM_DEV',leverage:10,maxLeverage:10}:{}),
      ...(s20&&packet.targetBps!==null?{targetBps:packet.targetBps,ticks:packet.ticks}:{})};
    run=session(s20?'/state/pilot.db':'/tmp/pilot.db',policy,'A1');
    log({joined,start,entryDeadline,deadline,policy,runtime:run.start().status,provider:'simulation',entryAllowed:false});
  }
  const {at,touch}=packet;
  const backfill=follow&&at<joined;
  if(Date.now()>=deadline||at>=deadline)break;
  if(at<start||at<=previous||at>Date.now()||
    (backfill?live:Date.now()-at>5000))throw Error('PACKET_TIME');
  previous=at;
  if(!backfill)live=true;
  const events=[];
  const managementOnly=at>=entryDeadline||Date.now()>=entryDeadline;
  let unmarked=false;
  const mark=symbol=>{
    if(!touch)throw Error('PRICE_UNAVAILABLE');
    if(at>=Date.parse(touch.snapshot.validUntil))throw Error('M1_EXPIRED');
    return readWindow(touch,symbol,at).bars.at(-1);
  };
  for(const o of run.read().open){
    try{
      const b=mark(o.symbol);
      const close=Date.parse(b.closeAt);
      if(close===last.get(o.symbol))throw Error('PRICE_NOT_ADVANCED');
      if(close!==last.get(o.symbol)+60000)throw Error('POSITION_GAP');
      // Use the adverse extreme on a stop crossing, including a dual hit.
      const adverse=o.sign===1?b.low:b.high, favorable=o.sign===1?b.high:b.low;
      const price=o.sign*(adverse-o.stop)<=0?adverse:o.sign*(favorable-o.target)>=0?o.target:b.close;
      events.push({symbol:o.symbol,protection:await run.step({at,symbol:o.symbol,price})});
      last.set(o.symbol,Date.parse(b.closeAt));
    }catch(e){unmarked=true;if(e.message==='POSITION_GAP')uncertain=true;events.push({symbol:o.symbol,gap:e.message});}
  }
  for(const [symbol,order] of pending){
    pending.delete(symbol);
    try{
      if(managementOnly)throw Error('MANAGEMENT_ONLY');
      if(packet.failure)throw Error(packet.failure);
      if(uncertain||unmarked)throw Error('POSITION_PRICE_UNAVAILABLE');
      if(s20&&(packet.runId!==runId||!protectionReady(packet,run.read().open.map(o=>o.symbol),symbol)))
        throw Error('POSITION_PRIORITY_UNCONFIRMED');
      const b=mark(symbol);
      const result=await run.step({...order,current:packet,price:b.close,at});
      if(result.reason==='OPEN')last.set(symbol,Date.parse(b.closeAt));
      events.push({symbol,decision:result});
    }catch(e){events.push({symbol,veto:e.message});}
  }
  try{
    if(managementOnly)throw Error('MANAGEMENT_ONLY');
    if(packet.failure)throw Error(packet.failure);
    captures.push(touch);
    if(uncertain||unmarked)throw Error('POSITION_PRICE_UNAVAILABLE');
    if(s20&&(packet.runId!==runId||!protectionReady(packet,run.read().open.map(o=>o.symbol))))
      throw Error('POSITION_PRIORITY_UNCONFIRMED');
    for(const row of normalizeCompass(packet.compass,at)){
      const {symbol,side}=row;
      try{
        if(row.evidenceStatus!=='CURRENT')throw Error(row.evidenceStatus);
        if(row.temperatureM5!=='HOT')throw Error('NOT_HOT');
        const status=touch.snapshot.rows.find(x=>x.symbol===symbol)?.status;
        if(status!=='AVAILABLE')throw Error(status??'MISSING');
        const out=signal(packet,symbol,side,captures);
        if(!out.candidate){events.push({symbol,veto:out.reason});continue;}
        const key=out.candidate.candidateKey;
        if(seen.has(key))throw Error('DUPLICATE_M5');
        if(s20&&run.read().open.length+pending.size>=experiment.positions)throw Error('POSITION_CAPACITY');
        seen.add(key);
        if(Date.parse(out.candidate.m1CloseAt)<=start)throw Error('PRE_START');
        pending.set(symbol,{...out,origin:packet});
        events.push({symbol,side,key,atr:out.atr,signal:out.reason,entryAllowed:false});
      }catch(e){events.push({symbol,veto:e.message});}
    }
  }catch(e){events.push({veto:e.message});}
  log({at,phase:managementOnly?'MANAGEMENT':'ENTRIES',mode:backfill?'REPLAY':'PROSPECTIVE',
    events,open:run.read().open,requested:[...pending.keys()]});
}
if(run){
  const ended=Date.now();
  log({ended,termination:ended>=deadline-3000?'WINDOW_COMPLETE':'INPUT_ENDED_EARLY',
    uncertain,pendingExpired:[...pending.keys()],...run.read(),runtime:run.close().status});
}
