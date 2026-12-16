import {createHash} from 'node:crypto';

const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
export function frame(side='LONG',symbol='TESTUSDT',C=1800000000000) {
 const iso=n=>new Date(C+n).toISOString();
 const m30=n=>iso(n-C%1800000), m15=n=>iso(n-C%900000);
 const profile='MICROTREND_SCALPER_V1_0', contractVersion='1.0.0';
 const e=[m30(0),m15(0),m15(50),iso(50),iso(300000),'synthetic','1'.repeat(64)];
 const reason='M5_INITIAL_TWO_CLOSES';
 const observationSha256=hash([profile,contractVersion,symbol,side,iso(0),'ELIGIBLE','ADMITTED','VALID','HOT',2,reason,e]);
 const evidence=Object.fromEntries(['m30CloseAt','m15CloseAt','m15AvailableAt','m5AvailableAt','validUntil','ref','m5InputSha256'].map((k,i)=>[k,e[i]]));
 const row={symbol,side,candleCloseAt:iso(0),eligibility:'ELIGIBLE',admission:'ADMITTED',directionM15:'VALID',temperatureM5:'HOT',recovery:2,reason,observationSha256,ema21M5Reference:105,evidence};
 return {symbol,side,evaluatedAt:iso(120200),sentinel:{source:'SYNTHETIC_FROZEN',trigger:'SCHEDULE',terminalState:'COMPLETED',evaluatedCount:1,universeCount:1,closeAt:m30(0),availableAt:m30(50),expiresAt:m30(1800000),rows:[{symbol,state:'ELIGIBLE',side}]},
 m15:{closeAt:m15(0),availableAt:m15(50),expiresAt:m15(900000),close:side==='LONG'?102:98,ema9:100},
 compass:{profile,contractVersion,asOfAt:iso(120100),strategy:'White Rabbit Strategies / MicroTrend Scalper',version:'1.0',operationallyActionable:false,snapshotCutoffs:{m30CloseAt:m30(0),m5CloseAt:iso(0)},snapshotSha256:hash([profile,contractVersion,m30(0),iso(0),[observationSha256]]),rows:[row]},
 candle:{symbol,closed:true,openAt:iso(60000),closeAt:iso(120000),availableAt:iso(120100),open:104,high:side==='LONG'?105:108,low:101,close:side==='LONG'?104:102},reference:{symbol,mode:'PRE_INTERVAL_DEV_FIXTURE',closeAt:iso(0),availableAt:iso(4),ema5:side==='LONG'?101:108,ema9:side==='LONG'?99:110}};
}
