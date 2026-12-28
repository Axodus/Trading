import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { normalizeCompass } from './compass-adapter.mjs';
import { replayTouch } from './touch-replay.mjs';

const stamp = value => { const n=Date.parse(value); if (!Number.isFinite(n) || new Date(n).toISOString()!==value) throw Error('TIME_INVALID'); return n; };
export function createTrace({localObservation=false}={}) {
const seen = new Set();
return function decide(frame) {
  const {symbol,side,evaluatedAt,sentinel,m15,compass}=frame;
  const veto = reason => ({symbol,side,decision:'BLOCKED',reason,entryAllowed:false});
  try {
    const now=stamp(evaluatedAt), close=Math.floor(now/1800000)*1800000;
    if (!['LONG','SHORT'].includes(side) || sentinel?.source!==(localObservation?'BINANCE_USDM_PUBLIC_REST':'SYNTHETIC_FROZEN') || sentinel.trigger!=='SCHEDULE' ||
      sentinel.terminalState!=='COMPLETED' || sentinel.evaluatedCount!==sentinel.universeCount ||
      sentinel.universeCount<1 || !Array.isArray(sentinel.rows) || sentinel.rows.length!==sentinel.universeCount ||
      stamp(sentinel.closeAt)!==close || stamp(sentinel.availableAt)>now || stamp(sentinel.availableAt)<close ||
      now>=stamp(sentinel.expiresAt) || stamp(sentinel.expiresAt)>close+1800000) return veto('SENTINEL_INVALID_OR_STALE');
    const matches=sentinel.rows.filter(r=>r.symbol===symbol);
    if(matches.length!==1 || matches[0].state!=='ELIGIBLE' || matches[0].side!==side) return veto('SENTINEL_NOT_ELIGIBLE_OR_SIDE');
    if(stamp(m15.closeAt)!==Math.floor(now/900000)*900000 || stamp(m15.availableAt)<stamp(m15.closeAt) ||
       stamp(m15.availableAt)>now || stamp(m15.expiresAt)<=now || stamp(m15.expiresAt)>stamp(m15.closeAt)+900000 ||
       !Number.isFinite(m15.close) || !Number.isFinite(m15.ema9) || m15.close<=0 || m15.ema9<=0 ||
       (side==='LONG'?m15.close<=m15.ema9:m15.close>=m15.ema9)) return veto('M15_INVALID_OR_NEUTRAL');
    const rows=normalizeCompass(compass,now), row=rows.find(x=>x.symbol===symbol && x.side===side);
    if(!row || row.m30CloseAt!==sentinel.closeAt || row.m15?.closeAt!==m15.closeAt ||
       row.m15.availableAt!==m15.availableAt || row.evidenceStatus!=='CURRENT' || row.eligibility!=='ELIGIBLE' ||
       row.admission!=='ADMITTED' || row.directionM15!=='VALID' || row.temperatureM5!=='HOT' || row.recovery!==2 ||
       !['M5_INITIAL_TWO_CLOSES','M5_REALIGNED_TWO_CLOSES'].includes(row.reason)) return veto('COMPASS_CONTEXT_INVALID');
    const result=replayTouch({schemaVersion:1,frames:[frame]})[0];
    if(result.reason!=='M1_EMA5_TOUCH_CONFIRMED') return veto(result.reason);
    if(seen.has(result.candidateKey)) return veto('DUPLICATE_M5');
    seen.add(result.candidateKey);
    return {symbol,side,decision:'CANDIDATE_ONLY',reason:result.reason,candidateKey:result.candidateKey,
      m30CloseAt:sentinel.closeAt,m15CloseAt:m15.closeAt,m5CloseAt:row.m5.closeAt,m1CloseAt:frame.candle?.closeAt ?? frame.paperM1?.touch?.snapshot?.closeAt,
      compassSnapshot:row.snapshotSha256,entryAllowed:false};
  } catch(error) {return veto(error.message);}
}
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) try {
  const input=JSON.parse(readFileSync(0,'utf8'));
  if(input?.schemaVersion!==1 || !Array.isArray(input.frames)) throw Error('INPUT_INVALID');
  console.log(JSON.stringify({mode:'SYNTHETIC_DEV_REPLAY',execution:'DISABLED',results:input.frames.map(createTrace())}));
} catch(error) {console.error(error.message);process.exitCode=2;}
