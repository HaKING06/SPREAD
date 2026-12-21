import {optimizeMultiItemBasket} from './basket-optimizer.js';
import {hasCurrentSteamAsk} from './execution-stress.js';

const key = i => (i.mhn || i.n).trim().toLowerCase();
const cents = n => Math.round(n*100);
export function screenPortfolio(items,opts,budget,filters={}) {
  const cache = new Map();
  const universe = items.filter(i => !i.ph && i.s > 0 &&
    (opts.marketplace==='YOUPIN' || i.cfQuoteSource==='csfloat') &&
    (hasCurrentSteamAsk(i) || !i.waxSteam || Math.abs(i.waxSteam/i.s-1)<=0.15));
  const settings={...opts,metricCache:cache};
  let best=null;
  const total=cents(budget);
  const splits=filters.style==='LOW_QTY' ? [1] : budget>=1500 ? [1,2,3,5] : budget>=30 ? [1,2] : [1];
  for (const parts of splits) {
    const plans=[], occupied=new Set();
    let spent=0,profit=0,stress=0,slots=0;
    for (let j=0;j<parts;j++) {
      const cap=Math.floor((total-spent)/(parts-j))/100;
      const pool=universe.filter(i=>!occupied.has(key(i)));
      const plan=optimizeMultiItemBasket(pool,settings,cap,{...filters,requireMulti:false})?.plan;
      if (!plan || plan.cashOnlyProfitUsd<=0 || spent+cents(plan.entryCostUsd)>total ||
          plan.totalSteamUsedUsd>plan.totalNetSteamUsd+1e-7) break;
      const lines=[...plan.leg1Lines,...plan.leg2Lines];
      if (new Set(lines.map(l=>key(l.item))).size!==lines.length) break;
      const count=lines.reduce((n,l)=>n+l.qty,0);
      if (slots+count>1000) break;
      slots+=count;
      spent+=cents(plan.entryCostUsd);
      profit+=cents(plan.cashOnlyProfitUsd);
      stress+=cents(plan.stressProfitUsd);
      for (const line of lines) occupied.add(key(line.item));
      plans.push(plan);
      if (!best || profit>best.profit)
        best={plans:[...plans],spent,profit,stress,scanned:universe.length};
    }
  }
  return best;
}
