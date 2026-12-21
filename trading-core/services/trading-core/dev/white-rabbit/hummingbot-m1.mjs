// Read-only consumer of HummingbotHttpMarketDataProvider. No transport is created here.
export function createM1Reader(provider, {venue, clock=Date.now, maxAgeMs=60000,
  positionFailureBlocksCandidates=false}={}) {
  const watched=new Map(), positions=new Set(), last=new Map();
  const valid=s=>typeof s==='string'&&/^[A-Z0-9]{1,20}USDT$/.test(s);
  const set=(target,symbols)=>{
    if(!Array.isArray(symbols)||!symbols.every(value=>valid(typeof value==='string'?value:value?.symbol)))
      throw Error('M1_SYMBOL_INVALID');
    target.clear();
    for(const value of symbols){
      const symbol=typeof value==='string'?value:value.symbol;
      const priority=typeof value==='string'?'P1':value.priority;
      if(!valid(symbol)||!['P1','P2'].includes(priority))throw Error('M1_CANDIDATE_INVALID');
      if(target instanceof Set)target.add(symbol);
      else if(!target.has(symbol)||priority==='P1')target.set(symbol,priority);
    }
  };
  let busy=false;
  return {
    candidates:s=>set(watched,s), positions:s=>set(positions,s),
    async poll(){
      if(busy)throw Error('M1_POLL_BUSY');
      busy=true;
      try{
        const results=[];
        let protectionFailed=false;
        // Positions precede candidates; membership is independent of qualification.
        for(const symbol of new Set([...positions,...watched.keys()])){
          if(positionFailureBlocksCandidates&&protectionFailed&&!positions.has(symbol)){
            results.push({symbol,status:'BLOCKED_PROTECTION',priority:positions.has(symbol)?'POSITION':'CANDIDATE',
              transportPriority:positions.has(symbol)?'P0':watched.get(symbol)});
            continue;
          }
          try{
            const priority=positions.has(symbol)?'P0':watched.get(symbol);
            const observation=await provider.getCandleWindow({venue,instrument:symbol,interval:'1m',maxRecords:50,
              transportPriority:priority,
              context:{correlationId:'wr-m1-'+symbol}});
            const consumedAt=clock(), received=Date.parse(observation.metadata.receivedAt);
            const bars=[];
            for(const c of observation.candles){
              // Hummingbot candle timestamps denote interval open, not arrival.
              const open=Date.parse(c.metadata.sourceTimestamp),close=open+60000;
              const [o,h,l,p,v]=[c.open,c.high,c.low,c.close,c.volume].map(Number);
              if(!Number.isSafeInteger(open)||open%60000||close>received||received>consumedAt||
                ![o,h,l,p,v].every(Number.isFinite)||Math.min(o,h,l,p)<=0||v<0||l>Math.min(o,p)||h<Math.max(o,p))continue;
              bars.push({open,close,openPrice:o,high:h,low:l,closePrice:p,volume:v});
            }
            bars.sort((a,b)=>a.close-b.close);
            const b=bars.at(-1),previous=last.get(symbol);
            if(!b||consumedAt-b.close>=maxAgeMs||new Set(bars.map(x=>x.close)).size!==bars.length)
              throw Error('M1_STALE_OR_INVALID');
            const internalGap=positionFailureBlocksCandidates&&bars.some((x,i)=>i>0&&x.close!==bars[i-1].close+60000);
            const recovered=positionFailureBlocksCandidates&&previous!==undefined&&b.close>previous&&bars.some(x=>x.close===previous)&&!internalGap;
            const gap=internalGap||previous!==undefined&&b.close!==previous&&b.close!==previous+60000&&!recovered;
            if(gap&&positions.has(symbol)) protectionFailed=true;
            if(!gap||!positionFailureBlocksCandidates) last.set(symbol,b.close);
            const iso=t=>new Date(t).toISOString();
            results.push({symbol,status:gap?'GAP':'AVAILABLE',priority:positions.has(symbol)?'POSITION':'CANDIDATE',
              transportPriority:priority,
              consumedAt:iso(consumedAt),receivedAt:iso(received),availableAt:iso(received),
              validUntil:iso(b.close+maxAgeMs),source:provider.id,
              bar:{symbol,openAt:iso(b.open),closeAt:iso(b.close),receivedAt:iso(received),
                open:b.openPrice,high:b.high,low:b.low,close:b.closePrice,volume:b.volume}});
          }catch{
            if(positions.has(symbol)) protectionFailed=true;
            results.push({symbol,status:'UNAVAILABLE'});
          }
        }
        return results;
      }finally{busy=false;}
    }
  };
}
