// Synthetic DEV calibration only. All limits except count and leverage are USDT.
export const experiment = Object.freeze({
  equity: 1000, budget: 10, trade: 10, portfolio: 22, notional: 900,
  cluster: 550, positions: 3, bufferATR: 0.5, leverage: 2, maxLeverage: 3,
  maintenance: 0.01, feeBps: 4, slipBps: 3, step: 0.01, minimum: 0.01,
  minNotional: 5, groups: Object.freeze({TESTUSDT:'one', ALTUSDT:'one', OTHERUSDT:'two'})
});
export const variants = ['A1','A2','A3','B1','B2','B3','C1'];
const positive = x => Number.isFinite(x) && x > 0;
export function validate(p, variant) {
  if (!variants.includes(variant) || !Object.keys(experiment).every(k => k === 'groups' || positive(p[k])) ||
      !Number.isInteger(p.positions) || p.maintenance >= 1 || p.leverage < 1 ||
      !p.groups || (variant === 'C1' && p.leverage !== experiment.leverage)) throw Error('INVALID_EXPERIMENT');
}

export function atr14(bars, candidate, now) {
  if (bars?.length !== 15) throw Error('ATR_WINDOW');
  let sum = 0;
  for (const [i,b] of bars.entries()) {
    const end = Date.parse(candidate.m5CloseAt) - (14-i)*300000;
    if (b.symbol !== candidate.symbol || b.end !== end || now !== null && !(end <= b.received && b.received <= now) ||
        ![b.high,b.low,b.close].every(positive) || b.high < b.close || b.close < b.low) throw Error('ATR_EVIDENCE');
    if (i) sum += Math.max(b.high,bars[i-1].close) - Math.min(b.low,bars[i-1].close);
  }
  if (!positive(sum)) throw Error('ATR_FLAT');
  return sum/14; // Wilder seed, exactly 14 completed true ranges.
}

export function plan(p, variant, frame, candidate, bars, price) {
  validate(p,variant);
  const {symbol,side} = candidate;
  const sign = side === 'LONG' ? 1 : -1;
  const group = Object.hasOwn(p.groups,symbol) && p.groups[symbol];
  if (!group || !positive(price) || !symbol.endsWith('USDT')) throw Error('INSTRUMENT');
  const atr = atr14(bars,candidate,Date.parse(frame.evaluatedAt));
  // The confirmed touch bar is the structural pullback in this experiment.
  const extreme = sign === 1 ? frame.candle.low : frame.candle.high;
  const control = variant === 'C1';
  const stop = control ? price*(1-sign*0.10/p.leverage) : extreme-sign*p.bufferATR*atr;
  const distance = sign*(price-stop);
  const cost = 2*price*(p.feeBps+p.slipBps)/10000;
  const riskUnits = Math.floor(p.budget/(distance+cost)/p.step);
  let quantity = riskUnits*p.step;
  if (p.sizeMode==='MINIMUM_DEV') {
    if (p.mode!=='WR_LOCAL_A1' || variant!=='A1' || p.leverage!==10 || p.maxLeverage!==10)
      throw Error('MINIMUM_SCOPE');
    const units = Math.ceil(Math.max(p.minimum,p.minNotional/price)/p.step);
    if (units>riskUnits || units*p.step*price/p.leverage>0.60) throw Error('MINIMUM_OVER_BUDGET');
    quantity = units*p.step;
  }
  const initialR = quantity*(distance+cost);
  const target = p.targetBps === undefined
    ? price + sign*(control ? price*0.25/p.leverage : (Number(variant[1])+1)*(distance+cost))
    : fixedTarget(price,sign,p.targetBps,p.ticks?.[symbol]);
  const notional = price*quantity;
  if (![distance,stop,target,quantity,initialR,notional].every(positive) ||
      quantity < p.minimum || notional < p.minNotional || initialR > p.budget) throw Error('SIZE_OR_STRUCTURE');
  return {key:candidate.candidateKey,symbol,side,group,sign,price,atr,stop,target,quantity,
    initialR,notional,margin:notional/p.leverage,cost:cost*quantity,opened:Date.parse(frame.evaluatedAt)};
}

export function violations(p, next, open, equity) {
  const sum = field => open.reduce((s,o)=>s+o[field],0);
  const correlated = open.filter(o=>o.group===next.group).reduce((s,o)=>s+o.mark*o.quantity,0);
  return [
    [p.targetBps!==undefined &&
      next.sign*(next.target-next.price)*next.quantity<=next.cost,'REWARD_DOES_NOT_COVER_COST'],
    [open.some(o=>o.symbol===next.symbol),'NO_PYRAMIDING'],
    [next.initialR > p.trade,'TRADE_RISK'],
    [sum('initialR')+next.initialR > p.portfolio,'PORTFOLIO_RISK'],
    [open.reduce((s,o)=>s+o.mark*o.quantity,0)+next.notional > p.notional,'NOTIONAL'],
    [correlated+next.notional > p.cluster,'CORRELATION'],
    [open.length >= p.positions,'CONCURRENT'],
    [p.leverage > p.maxLeverage || sum('margin')+next.margin > equity ||
      next.margin <= next.initialR + p.maintenance*next.quantity*Math.max(next.price,next.stop),'MARGIN']
  ].filter(([blocked])=>blocked).map(([,code])=>code);
}

// Round toward the entry to avoid overstating the planned gross reward.
export function fixedTarget(fill,sign,bps,tick){
  if(typeof tick!=='string'||!/^\d+(?:\.\d{1,12})?$/.test(tick)||
      !positive(Number(tick))||!positive(fill)||!Number.isInteger(bps)||bps<1||bps>=10000)
    throw Error('TARGET_PRECISION');
  const scale=10**(tick.split('.')[1]?.length??0);
  const units=Math.round(Number(tick)*scale);
  const entry=fill*scale/units;
  if(Math.abs(entry-Math.round(entry))>1e-7||!Number.isSafeInteger(Math.round(entry)))
    throw Error('FILL_OFF_TICK');
  const n=BigInt(Math.round(entry))*BigInt(10000+sign*bps);
  const rounded=(sign===1?n:n+9999n)/10000n;
  return Number(rounded)*units/scale;
}
