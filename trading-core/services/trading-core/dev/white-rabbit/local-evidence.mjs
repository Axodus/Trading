import {createTrace} from './core-trace.mjs';
import {normalizeCompass} from './compass-adapter.mjs';
import {readWindow,adaptPaperM1} from './touch-replay.mjs';
import {atr14} from './risk-policy.mjs';

const minute=60000;
const requireTrue=(ok,reason)=>{if(!ok) throw Error(reason);};
export function context(packet,symbol,side) {
  const {state:s,compass:c,at}=packet;
  const l=s.lastRound;
  const row=normalizeCompass(c,at).find(r=>r.symbol===symbol&&r.side===side);
  const e=c.rows.find(r=>r.symbol===symbol)?.evidence;
  requireTrue(s.source==='BINANCE_USDM_PUBLIC_REST' && s.profileId==='M30' &&
    s.preflight?.status==='PASS' && s.health==='VALID_DATA' && s.operationallyActionable===false &&
    l.trigger==='SCHEDULE' && l.terminalState==='COMPLETED' && l.universeCount>0 &&
    l.evaluatedCount===l.universeCount && s.rows.length===l.universeCount &&
    new Set(s.rows.map(x=>x.symbol)).size===l.universeCount &&
    s.rows.some(x=>x.symbol===symbol&&x.direction===side&&x.state==='ELIGIBLE'&&x.skipped===false) &&
    Date.parse(l.closeAt)<=Date.parse(l.finishedAt)&&Date.parse(l.finishedAt)<=Date.parse(s.availableAt)&&
    Date.parse(s.availableAt)<=at && at<Date.parse(s.validUntil)&&
    Date.parse(s.validUntil)<=Date.parse(l.closeAt)+30*minute,'SENTINEL_CONTEXT');
  requireTrue(c.upstream==='AVAILABLE' && row?.evidenceStatus==='CURRENT'&&row.m30CloseAt===l.closeAt &&
    /^[a-f0-9]{64}$/.test(s.snapshotId)&&e.ref==='sentinel-compass-shadow:'+s.snapshotId+':'+symbol,
    'EVIDENCE_UNAVAILABLE');
  requireTrue(row.admission==='ADMITTED'&&row.temperatureM5==='HOT'&&row.recovery===2&&
    ['M5_INITIAL_TWO_CLOSES','M5_REALIGNED_TWO_CLOSES'].includes(row.reason)&&row.directionM15==='VALID','NOT_HOT');
  requireTrue([e.closeM15,e.ema9M15].every(x=>Number.isFinite(x)&&x>0)&&
    (e.closeM15-e.ema9M15)*(side==='LONG'?1:-1)>0,'M15_INVALID');
  return {row,e};
}

export function sourceFrame(packet,symbol,side,history){
  const {e}=context(packet,symbol,side);
  const {state:s,at,compass,touch}=packet;
  requireTrue(touch.snapshot.sentinelCloseAt===s.lastRound.closeAt&&at<Date.parse(touch.snapshot.validUntil),'M1_CONTEXT');
  return {symbol,side,evaluatedAt:new Date(at).toISOString(),compass,paperM1:{history,touch},
    sentinel:{...s.lastRound,source:s.source,availableAt:s.availableAt,expiresAt:s.validUntil,
      rows:s.rows.map(x=>({symbol:x.symbol,state:x.state,side:x.direction}))},
    m15:{closeAt:e.m15CloseAt,availableAt:e.m15AvailableAt,expiresAt:e.validUntil,close:e.closeM15,ema9:e.ema9M15}};
}

export function historyBars(captures,symbol,cutoff,at){
  const map=new Map();
  for(const cap of captures){
    if(!(Date.parse(cap.capturedAt)<=at)||!cap.snapshot.rows.some(r=>r.symbol===symbol&&r.status==='AVAILABLE')) continue;
    const {bars}=readWindow(cap,symbol,at,cap.atrArchive===true);
    for(const b of bars){
      const t=Date.parse(b.closeAt);
      if(t>cutoff||t<=cutoff-75*minute)continue;
      if(map.has(t))requireTrue(JSON.stringify(map.get(t).b)===JSON.stringify(b),'ATR_CONFLICT');
      else map.set(t,{b,received:Date.parse(cap.capturedAt)});
    }
  }
  const out=[];
  for(let end=cutoff-70*minute;end<=cutoff;end+=5*minute){
    const a=Array.from({length:5},(_,i)=>map.get(end-i*minute));
    requireTrue(a.every(Boolean),'ATR_WINDOW');
    out.push({symbol,end,high:Math.max(...a.map(x=>x.b.high)),low:Math.min(...a.map(x=>x.b.low)),
      close:a[0].b.close,received:Math.max(...a.map(x=>x.received))});
  }
  return out;
}

export function signal(packet,symbol,side,captures){
  const end=Date.parse(packet.touch.snapshot.closeAt);
  const history=captures.findLast(h=>!h.atrArchive&&Date.parse(h.capturedAt)<=end-minute &&
    Date.parse(h.snapshot.closeAt)>=end-2*minute && h.snapshot.rows.some(r=>r.symbol===symbol&&r.status==='AVAILABLE'));
  const frame=sourceFrame(packet,symbol,side,history);
  requireTrue(history,'NO_CAUSAL_HISTORY');
  const candidate=createTrace({localObservation:true})(frame);
  if(!candidate.candidateKey)return {reason:candidate.reason};
  const bars=historyBars(captures,symbol,Date.parse(candidate.m5CloseAt),packet.at);
  const atr=atr14(bars,candidate,packet.at);
  return {frame,bars,atr,candidate,reason:candidate.reason};
}

// A confirmed observation can only schedule the next M1 close, never its own price.
export function verifyPending({frame,bars,price,at,current,origin}){
  const {symbol,side}=frame;
  requireTrue(origin.at===Date.parse(frame.evaluatedAt)&&current.at===at&&
    JSON.stringify(sourceFrame(origin,symbol,side,frame.paperM1.history))===JSON.stringify(frame),'SIGNAL_BINDING');
  const candidate=createTrace({localObservation:true})(frame);
  requireTrue(candidate.candidateKey && candidate.entryAllowed===false,'SIGNAL_INVALID');
  const {row}=context(current,symbol,side);
  requireTrue(current.state.snapshotId===origin.state.snapshotId&&row.m5.closeAt===candidate.m5CloseAt,'WINDOW_CHANGED');
  const quote=readWindow(current.touch,symbol,at).bars.at(-1);
  requireTrue(current.touch.snapshot.sentinelCloseAt===candidate.m30CloseAt&&
    Date.parse(quote.closeAt)===Date.parse(candidate.m1CloseAt)+minute&&
    origin.at<Date.parse(quote.closeAt)&&at<Date.parse(current.touch.snapshot.validUntil)&&
    price===quote.close,'NEXT_PRICE_REQUIRED');
  atr14(bars,candidate,origin.at);
  return {...candidate,touch:adaptPaperM1(frame.paperM1,symbol,origin.at).candle};
}
