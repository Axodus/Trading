import {createHash} from 'node:crypto';
import {normalizeCompass} from './compass-adapter.mjs';

const M5=300000, M15=900000;
const sha=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const digest=x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x);
const time=x=>{
  const n=Date.parse(x);
  return Number.isFinite(n) && new Date(n).toISOString()===x ? n : NaN;
};
const check=(ok,code)=>{if(!ok) throw Error(code);};
const floor=(n,step)=>Math.floor(n/step)*step;

// The installed read model uses snapshotVersion 3 rather than the internal
// multiprofile schema. Its publication time is the scheduled round's finish.
function sentinelWire(s) {
  if (s?.snapshotVersion!==3) return s;
  const r=s.lastRound, close=time(r?.closeAt), collected=time(r?.collectedAt), finished=time(r?.finishedAt);
  check(s.mode==='LIVE_DEV_PUBLIC' && s.source==='BINANCE_USDM_PUBLIC_REST' &&
    s.health==='VALID_DATA' && s.trigger==='SCHEDULE' && s.dashboardResultSource==='AUTOMATIC' &&
    r?.terminalState==='COMPLETED' && ['SUCCESS_WITH_CANDIDATES','SUCCESS_NO_ELIGIBLE_CANDIDATES'].includes(r.status) &&
    close<=collected && collected<=finished && r.evaluatedCount===s.coverage?.evaluated &&
    r.universeCount===s.coverage?.supported && digest(s.snapshotId), 'SENTINEL_M15_INVALID');
  return {...s, wireVersion:3, terminalState:r.terminalState, freshness:'CURRENT',
    closeAt:r.closeAt, availableAt:r.finishedAt, validUntil:new Date(close+M15).toISOString()};
}

// Producer contract: Sentinel multiprofile schema 1 and White Rabbit 1.1.0.
export function qualifyM15(state, compass, receivedAt, now=receivedAt) {
  const s=sentinelWire(state), close=time(s?.closeAt), available=time(s?.availableAt);
  const identityValid=s?.wireVersion===3 ? digest(s.snapshotId) :
    s?.schemaVersion===1 && digest(s.evidenceSha256) && s.snapshotId===sha(['M15','SCHEDULE',s.evidenceSha256]);
  check(identityValid && s.profileId==='M15' && s.trigger==='SCHEDULE' &&
    s.terminalState==='COMPLETED' && s.freshness==='CURRENT' &&
    s.operationallyActionable===false &&
    close===floor(now,M15) && close<=available && available<=receivedAt && receivedAt<=now &&
    time(s.validUntil)===close+M15 && now<time(s.validUntil) &&
    Number.isSafeInteger(s.coverage?.supported) && s.coverage.supported>0 &&
    s.coverage.evaluated===s.coverage.supported && s.coverage.missing===0 &&
    Array.isArray(s.rows) && s.rows.length>=s.coverage.supported && s.rows.length<=2000,
    'SENTINEL_M15_INVALID');
  const eligible=new Map(), seen=new Set();
  for (const row of s.rows) {
    check(typeof row?.symbol==='string' && /^[A-Z0-9]{1,20}USDT$/.test(row.symbol) &&
      !seen.has(row.symbol) && row.profile==='M15' &&
      ['ELIGIBLE','WATCHING','EXCLUDED'].includes(row.state) && typeof row.skipped==='boolean',
      'SENTINEL_M15_ROW_INVALID');
    seen.add(row.symbol);
    if(row.state==='ELIGIBLE') {
      check(!row.skipped && ['LONG','SHORT'].includes(row.direction),'SENTINEL_M15_ROW_INVALID');
      eligible.set(row.symbol,row.direction);
    }
  }
  check(compass?.contractVersion==='1.1.0' && compass.sentinelProfile==='M15' &&
    compass.sentinelSnapshotId===s.snapshotId && compass.sentinelAvailableAt===s.availableAt &&
    compass.snapshotCutoffs?.m15CloseAt===s.closeAt, 'COMPASS_M15_SNAPSHOT_MISMATCH');
  const rows=normalizeCompass(compass,now);
  check(rows.length===eligible.size,'COMPASS_M15_COVERAGE_MISMATCH');
  for(const row of rows) {
    check(eligible.get(row.symbol)===row.side,'COMPASS_M15_SIDE_MISMATCH');
    check(row.evidenceStatus!=='EXPIRED','COMPASS_M15_EVIDENCE_EXPIRED');
  }
  const symbols=rows.filter(r=>r.eligibility==='ELIGIBLE' && r.evidenceStatus==='CURRENT' &&
    r.directionM15==='VALID' && r.admission==='ADMITTED' && r.temperatureM5==='HOT')
    .map(r=>r.symbol).sort();
  const unavailableCount=rows.filter(r=>r.evidenceStatus==='UNKNOWN').length;
  return {status:symbols.length?'QUALIFIED':unavailableCount?'UNAVAILABLE':'EMPTY',
    unavailableCount,symbols,entryAllowed:false,
    sentinel:{profile:'M15',snapshotId:s.snapshotId,closeAt:s.closeAt,availableAt:s.availableAt,
      validUntil:s.validUntil},compass:{profile:compass.profile,contractVersion:compass.contractVersion,
      snapshotSha256:compass.snapshotSha256,asOfAt:compass.asOfAt},
    receivedAt:new Date(receivedAt).toISOString(),rows};
}

export function createM15CandidateReader({enabled=false,fetchImpl=fetch,clock=Date.now}={}) {
  let status='NOT_CONFIGURED', inFlight=null, cached=null, cachedAt=0;
  async function read(path) {
    let response;
    try {response=await fetchImpl('http://127.0.0.1:4177'+path,
      {method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(3000)});}
    catch {throw Error('SOURCE_UNAVAILABLE');}
    if(!response.ok) throw Error('SOURCE_UNAVAILABLE');
    try {return await response.json();} catch {throw Error('SOURCE_INVALID');}
  }
  async function refresh() {
    if(!enabled) throw Error('QUALIFICATION_NOT_CONFIGURED');
    if(inFlight) return inFlight;
    const now=clock();
    if(cached && now-cachedAt<5000 && now<time(cached.sentinel.validUntil) &&
      floor(now,M5)===floor(cachedAt,M5)) return cached;
    inFlight=(async()=>{
      try {
        const [state,compass]=await Promise.all([read('/api/state?profile=M15'),
          read('/api/compass?profile=M15&strategy=MICROTREND_SCALPER_V1_0')]);
        const received=clock();
        cached=qualifyM15(state,compass,received,clock());
        cachedAt=received;status=cached.status;return cached;
      } catch(error) {
        cached=null;
        status=['SOURCE_UNAVAILABLE','COMPASS_M15_EVIDENCE_UNAVAILABLE'].includes(error.message)?'UNAVAILABLE':'INVALID';
        throw error;
      } finally {inFlight=null;}
    })();
    return inFlight;
  }
  return {status:()=>status,refresh,async getCandidates(){return (await refresh()).symbols;}};
}
