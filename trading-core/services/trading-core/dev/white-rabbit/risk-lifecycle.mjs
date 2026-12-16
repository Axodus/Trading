import {DatabaseSync} from 'node:sqlite';
import {verifyPending} from './local-evidence.mjs';
import {createTrace} from './core-trace.mjs';
import {replay} from './replay.mjs';
import {validate,plan,violations,fixedTarget} from './risk-policy.mjs';
import {ExecutionOrchestrator,RiskGateway,GlobalRiskGateway,TradingEventBus,SimulationProvider,
  RuntimeLifecycleService,createExecutionAuthorityContext,EXECUTION_ORDER_SUBMIT_ACTION,
  executionOrderResource} from '/app/dist/services/trading-core/trading-core/services/trading-core/src/index.js';

const strategyId='white-rabbit.microtrend-scalper', revision='1.0.0-dev';
const runtimeId=strategyId+'@'+revision, providerId='simulation';
const context={executionDomain:'user',tenantId:'synthetic',principalRef:'dev',providerId,
  runtimeInstanceId:runtimeId,strategyId};
// One isolated synchronous writer per process. SQLite also serializes competing processes.
// Only a deterministic simulation fill can occur inside a transaction.
async function execute(lifecycle, position, price, at, exiting, reasons) {
  const market=position.symbol.slice(0,-4)+'-USDT';
  const id=position.key+(exiting?':exit':':entry');
  const request={requestId:id,providerId,market,side:(position.sign===1)!==exiting?'buy':'sell',
    orderType:'market',quantity:String(position.quantity),price:String(price)};
  const bus=new TradingEventBus();
  const globalRiskGateway=new GlobalRiskGateway();
  const riskGateway=new RiskGateway({globalRiskGateway,userRuntimeRiskGateway:{
    check:async intent=>({requestId:intent.request.requestId,status:reasons.length?'rejected':'approved',violations:reasons})
  }});
  const scope={authorize:async i=>({approved:i.context.providerId===providerId &&
    i.context.strategyId===strategyId && (exiting || lifecycle.get(runtimeId).runtime.status==='active')})};
  const provider=new SimulationProvider({eventBus:bus});
  const core=new ExecutionOrchestrator({providers:{get:key=>key===providerId?provider:undefined},
    riskGateway,productGate:scope,governanceGuard:scope,eventBus:bus});
  await provider.connect();
  try {
    const {result}=await core.execute({id,correlationId:id,context,request,
      authorityContext:createExecutionAuthorityContext({executionIntentId:id,tenantId:'synthetic',
        principalRef:'dev',action:EXECUTION_ORDER_SUBMIT_ACTION,resource:executionOrderResource(providerId,market),
        requestedAt:new Date(at).toISOString()})});
    const fill=result.fills?.[0];
    if (result.fills?.length!==1 || fill.market!==market || fill.side!==request.side ||
        fill.quantity!==request.quantity || fill.price!==request.price) throw Error('SIM_FILL_MISMATCH');
    lifecycle.incrementExecution(runtimeId,new Date(at).toISOString());
    const approved=bus.list().find(x=>x.type==='RISK_CHECK_APPROVED');
    if(!approved) throw Error('MISSING_APPROVAL_EVENT');
    return {risk:approved.type,fillId:fill.fillId,fillPrice:Number(fill.price)};
  } catch(e) {
    if (e.code!=='RISK_REJECTED' || provider.receivedExecutions.length) throw e;
    return {risk:e.code,reasons:bus.list().find(x=>x.type==='RISK_CHECK_REJECTED').payload.violations};
  } finally { await provider.disconnect(); }
}

export function session(path, policy, variant) {
  const lifecycle=new RuntimeLifecycleService();
  const epoch=new Date(0).toISOString();
  lifecycle.register({id:runtimeId,userId:'dev',strategyProductId:strategyId,providerId,
    executionDomain:'user',status:'paused',createdAt:epoch,updatedAt:epoch});

  const p=structuredClone(policy);
  validate(p,variant);
  const db=new DatabaseSync(path,{timeout:2000});
  db.exec('CREATE TABLE IF NOT EXISTS reservations(key TEXT PRIMARY KEY)');
  db.exec('CREATE TABLE IF NOT EXISTS run(id INTEGER PRIMARY KEY, body TEXT NOT NULL)');
  const binding=JSON.stringify([runtimeId,variant,p]);
  db.prepare('INSERT OR IGNORE INTO run VALUES(1,?)').run(JSON.stringify({
    binding,clock:0,open:[],closed:[],audit:[],equity:p.equity}));
  function read(){
    const s=JSON.parse(db.prepare('SELECT body FROM run WHERE id=1').get().body);
    if(s.binding!==binding) throw Error('RUN_BINDING_MISMATCH');
    return s;
  }
  try { read(); } catch(error) { db.close(); throw error; }
  async function step(event){
    db.exec('BEGIN IMMEDIATE');
    try {
      const s=read();
      if(!Number.isSafeInteger(event.at)||event.at<s.clock) throw Error('OUT_OF_ORDER');
      const result=await apply(db,lifecycle,s,event,p,variant);
      s.clock=event.at;
      const marked=s.equity+s.open.reduce((sum,o)=>sum+o.sign*(o.mark-o.price)*o.quantity-o.cost,0);
      const exposure=s.open.reduce((sum,o)=>sum+o.quantity*o.mark,0);
      s.audit.push({marked,exposure,at:event.at,symbol:event.frame?.symbol??event.symbol,...result});
      db.prepare('UPDATE run SET body=? WHERE id=1').run(JSON.stringify(s));
      db.exec('COMMIT');
      return result;
    } catch(e){db.exec('ROLLBACK');throw e;}
  }
  return {read,step,start:()=>lifecycle.resume(runtimeId),pause:()=>lifecycle.pause(runtimeId),
    close(){db.close();return lifecycle.stop(runtimeId);}};
}

async function apply(db,lifecycle,s,event,p,variant) {
  const {frame,at,price,symbol,m15}=event;
  const local=p.mode==='WR_LOCAL_A1';
  if(local && variant!=='A1') throw Error('PILOT_SCOPE');
  if(frame) {
    if(!local && Date.parse(frame.evaluatedAt)!==at) return {reason:'SIGNAL_TIME'};
    const candidate=local ? verifyPending(event) : createTrace()(frame);
    if(candidate.decision!=='CANDIDATE_ONLY') return {reason:candidate.reason};
    if(db.prepare('SELECT 1 FROM reservations WHERE key=?').get(candidate.candidateKey)) return {reason:'DUPLICATE_M5'};
    const next=plan(p,variant,local?{...frame,candle:candidate.touch}:frame,candidate,event.bars,price);
    next.opened=at;
    db.prepare('INSERT INTO reservations VALUES(?)').run(next.key);
    const result=await execute(lifecycle, next,price,at,false,violations(p,next,s.open,s.equity+s.open.reduce((sum,o)=>sum+Math.min(0,o.sign*(o.mark-o.price)*o.quantity-o.cost),0)));
    if(!result.fillId) db.prepare('DELETE FROM reservations WHERE key=?').run(next.key);
    if(result.fillId){
      if(p.targetBps!==undefined)next.target=fixedTarget(result.fillPrice,next.sign,p.targetBps,p.ticks[next.symbol]);
      s.open.push({...next,...result,mark:price});
    }
    return {...result,reason:result.fillId?'OPEN':result.risk,key:next.key};
  }
  const o=s.open.find(x=>x.symbol===symbol);
  if(!o) return {reason:'FLAT'};
  if(!Number.isFinite(price)||price<=0||at<=o.opened) throw Error('INVALID_MARK');
  o.mark=price;
  let reason=o.sign*(price-o.stop)<=0?'STOP':o.sign*(price-o.target)>=0?'TARGET':null;
  if(!reason && variant.startsWith('B') && m15 && m15.symbol===symbol) {
    try {
      reason=replay({schemaVersion:1,strategyId,revision,scenario:variant,frames:[{
        symbol,side:o.side,openPositionId:'fixture',evaluatedAt:new Date(at).toISOString(),m15
      }]}).results[0].exitIntent?.reason;
    } catch { return {reason:'M15_UNAVAILABLE'}; }
  }
  if(!reason) return {reason:'PROTECTED'};
  const exitPrice=reason==='TARGET'?o.target:price;
  const result=await execute(lifecycle, o,exitPrice,at,true,[]);
  if(!result.fillId) return result;
  const gross=o.sign*(exitPrice-o.price)*o.quantity, net=gross-o.cost;
  s.equity+=net;
  s.closed.push({...o,reason,at,exitPrice,gross,net,r:net/o.initialR,exitId:result.fillId});
  s.open.splice(s.open.indexOf(o),1);
  return {reason,...result};
}
