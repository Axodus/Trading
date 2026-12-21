import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {route,normalizeCompass} from './compass-adapter.mjs';
import {context,historyBars} from './local-evidence.mjs';
import {protectionReady} from './protection.mjs';
import {publishStart,revokeStart,readStart,sessionConfirmed,reservationConfirmed,pendingProofMatches,SESSION_MS} from './start-control.mjs';
const dir=process.argv[2];
const config=process.argv[4]==='--s20'?JSON.parse(fs.readFileSync(process.argv[5],'utf8')):null;
if(config&&(!/^[a-z0-9-]{8,64}$/.test(config.runId)||
    !Number.isFinite(Date.parse(config.expiresAt))||
    !(config.targetBps===null||config.targetBps===20)||
    typeof config.requestDirectory!=='string'||!config.requestDirectory.startsWith('/run/axodus-wr-evidence/')))
  throw Error('PILOT_CONFIG');
const duration=config?10800000:1800000;
const authorityEnd=config?Date.parse(config.authorityUpperBound??config.expiresAt):Date.parse('2026-12-16T14:08:00Z');
const old=fs.readFileSync(process.argv[3]);
if(createHash('sha256').update(old).digest('hex')!=='074450f4202b417a07b022ec3b3d536c6c9fb18b7a92b66754f1ede53576ac79')throw Error('ATR_ARCHIVE');
const prior=JSON.parse(old);
// Pinned partial projection of the same public M1 export, used only for ATR.
const history=[{snapshot:prior,capturedAt:prior.read,atrArchive:true}];
for(const file of fs.readdirSync(dir).filter(x=>/^(seed|warm\d+)\.json$/.test(x)).sort()){
  const item=JSON.parse(fs.readFileSync(dir+'/'+file));
  if(item.capturedAt<item.snapshot.validUntil)history.push(item);
}
history.sort((a,b)=>a.capturedAt.localeCompare(b.capturedAt));
const get=async path=>{
  const res=await fetch('http://127.0.0.1:'+path,{redirect:'error',signal:AbortSignal.timeout(1600)});
  if(!res.ok)throw Error('HTTP_'+res.status);
  return res.json();
};
async function sample(){
  let touch,compass,state,failure,priority;
  try{
    const snapshot=JSON.parse(fs.readFileSync('/run/axodus-wr-evidence/output/paper-m1-v1.json'));
    touch={snapshot,capturedAt:new Date().toISOString()};
  }catch{failure='PRICE_EXPORT_UNAVAILABLE';}
  if(config){
    try{
      const fd=fs.openSync('/run/axodus-wr-evidence/output/wr-s20-priority.json',fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
      try{
        const meta=fs.fstatSync(fd);
        if(!meta.isFile()||meta.uid!==Number(process.env.WR_EXPORT_UID)||meta.mode&0o022||
            meta.nlink!==1||meta.size>100000)throw Error('PRIORITY_FILE');
        priority=JSON.parse(fs.readFileSync(fd,'utf8'));
      }finally{fs.closeSync(fd);}
    }catch{/* Missing acknowledgement fails closed at admission. */}
  }
  try{compass=await get('14178'+route);}catch{failure??='COMPASS_UNAVAILABLE';}
  try{state=await get('4177/api/state?profile=M30');delete state.history;}catch{failure??='SENTINEL_UNAVAILABLE';}
  return {touch,compass,state,at:Date.now(),failure,priority,runId:config?.runId};
}
async function sendRequest(at){
  const resultFile=dir+'/session/result.jsonl';
  for(let j=0;j<20;j++){
    const lines=fs.existsSync(resultFile)?fs.readFileSync(resultFile,'utf8').split('\n'):[];
    const line=lines.at(-2);
    if(line){
      const result=JSON.parse(line);
      if(result.at===at){
        const dest=config.requestDirectory+'/request.json';
        const tmp=dest+'.'+process.pid;
        const open=[...new Set(result.open.map(o=>o.symbol))];
        const pending=result.requested.filter(s=>!open.includes(s));
        if(open.length+pending.length>3)throw Error('POSITION_CAPACITY');
        fs.writeFileSync(tmp,JSON.stringify({schemaVersion:1,runId:config.runId,at,open,pending}),{mode:0o640,flag:'wx'});
        fs.renameSync(tmp,dest);
        return;
      }
    }
    await wait(100);
  }
  console.error('PRIORITY_FEEDBACK_MISSING');
}
let start;
let ownedStart,dispatched=false,adoptedStart=false;
function requestProof(symbol){
  const dest=config.requestDirectory+'/request.json';
  const tmp=dest+'.proof-'+process.pid;
  fs.writeFileSync(tmp,JSON.stringify({schemaVersion:1,runId:config.runId,at:Date.now(),
    open:[],pending:[symbol]}),{mode:0o640,flag:'wx'});
  try{fs.renameSync(tmp,dest);}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
}
try{
if(config){
  const health=await get('14178/health');
  let session;
  if(health.session){
    session=readStart(config.requestDirectory,config.runId,authorityEnd,Date.now());
    if(!sessionConfirmed(health,session))throw Error('START_SCOPE_MISMATCH');
    adoptedStart=true;
  }else{
    if(health.status!=='READY'||health.m1!=='AWAITING_START'||health.session!==null)
      throw Error('AUXILIARY_NOT_ARMED');
    start=Date.now();
    session=ownedStart=publishStart(config.requestDirectory,config.runId,start,authorityEnd);
  }
  start=session.startAt;
  if(config.startBy&&(!Number.isFinite(Date.parse(config.startBy))||start>Date.parse(config.startBy)))
    throw Error('START_AFTER_ARMING_WINDOW');
  let confirmed=false;
  for(let i=0;i<20;i++){
    try{if(sessionConfirmed(await get('14178/health'),session)){confirmed=true;break;}}catch{}
    await wait(100);
  }
  if(!confirmed)throw Error('START_NOT_CONFIRMED');
}
for(let n=0;n<duration/60000 && (!config||Date.now()<start+duration-2500);n++){
  if(n)await wait(Math.max(0,start+60000*n-Date.now()-300));
  if(Date.now()+4000>=authorityEnd)break;
  let packet=await sample();
  if(config&&!n){
    let requestedProof=false;
    const session={schemaVersion:1,runId:config.runId,startAt:start,expiresAt:start+SESSION_MS};
    let approved=false;
    const waitEnd=Math.min(adoptedStart?start+7200000:start+60000,Date.now()+60000);
    while(Date.now()<waitEnd){
      if(!packet.failure){
        const candidates=[];
        for(const row of packet.compass?.rows??[]){
          try{
            const {row:r}=context(packet,row.symbol,row.side);
            historyBars([...history,packet.touch],row.symbol,Date.parse(r.m5.closeAt),packet.at);
            if(!packet.touch.snapshot.rows.some(x=>x.symbol===row.symbol&&x.status==='AVAILABLE'))continue;
            candidates.push(row.symbol);
          }catch{}
        }
        try{
          const health=await get('14178/health');
          approved=candidates.some(symbol=>reservationConfirmed(health,session,packet,symbol));
        }catch{}
        if(approved)break;
        // Keep an existing positive acknowledgement; request only if none exists.
        if(!requestedProof&&candidates.length&&(!packet.priority?.reservedWeight||
            !candidates.some(symbol=>protectionReady(packet,[],symbol)))){
          if(!candidates.some(symbol=>pendingProofMatches(config.requestDirectory,config.runId,symbol,Date.now())))
            requestProof(candidates[0]);
          requestedProof=true;
        }
      }
      await wait(1000);
      packet=await sample();
    }
    if(!approved)throw Error('POSITIVE_RESERVATION_UNCONFIRMED');
  }
  if(!n){
    const {state,compass,touch,at}=packet;
    if(packet.failure)throw Error(packet.failure);
    if((!config&&at+duration>authorityEnd)||state.health!=='VALID_DATA'||
      state.lastRound.trigger!=='SCHEDULE'||state.lastRound.terminalState!=='COMPLETED'||
      state.lastRound.evaluatedCount!==state.lastRound.universeCount||state.preflight.status!=='PASS'||
      !(at<Date.parse(state.validUntil)&&at<Date.parse(touch.snapshot.validUntil)))throw Error('BASE_INVALID');
    const ready=[];
    for(const row of normalizeCompass(compass,at)){
      try{
        if(row.evidenceStatus!=='CURRENT')continue;
        historyBars([...history,touch],row.symbol,Date.parse(row.m5.closeAt),at);
        ready.push(row.symbol);
      }catch{}
    }
    const hot=compass.rows.filter(x=>{try{context(packet,x.symbol,x.side);return true;}catch{return false;}});
    console.error({hot:hot.length,ready,cutoff:state.lastRound.closeAt,coverage:state.lastRound.evaluatedCount});
    if(!hot.some(({symbol})=>ready.includes(symbol)&&touch.snapshot.rows.some(r=>r.symbol===symbol&&r.status==='AVAILABLE')))throw Error('NO_ATR');
    if(config){
      const health=await get('14178/health');
      if(health.m1!=='AVAILABLE'||!sessionConfirmed(health,
        {schemaVersion:1,runId:config.runId,startAt:start,expiresAt:start+SESSION_MS}))throw Error('AUXILIARY_SCOPE');
    }
    if(process.argv[4]==='check')break;
    if(!config)start=at;
    Object.assign(packet,{type:'START',history,...(config?{startAt:start,adoptedStart,expiresAt:new Date(start+SESSION_MS).toISOString(),targetBps:config.targetBps,ticks:config.ticks}:{})});
  }
  const line=JSON.stringify(packet);
  fs.appendFileSync(dir+'/input.jsonl',line+'\n',{mode:0o600});
  console.error(JSON.stringify({at:packet.at,closeAt:packet.touch?.snapshot.closeAt,
    publishedAt:packet.touch?.snapshot.publishedAt,failure:packet.failure}));
  console.log(line);
  if(packet.type==='START')dispatched=true;
  if(config)try{await sendRequest(packet.at);}catch(e){console.error('PRIORITY_FEEDBACK_FAILED',e.code??e.message);}
  if(config&&adoptedStart&&!n)n=Math.floor((Date.now()-start)/60000);
}
if(start)await wait(Math.max(0,start+duration-Date.now()-2500));
}finally{
  if(ownedStart&&!dispatched && !revokeStart(ownedStart))console.error('START_REVOCATION_NOT_CONFIRMED');
}
