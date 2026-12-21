import {hasCurrentFloatHistory,hasCurrentSteamHistory} from './sale-capacity.js';
import {optimizeMultiItemBasket,scanCashPairs} from './basket-optimizer.js';
import {hasCurrentSteamAsk} from './execution-stress.js';

const key = i => (i.mhn || i.n).trim().toLowerCase();
const cents = n => Math.round(n*100);
export function hasSalesEvidence(i,now=Date.now()) {
  return i.stHistoryScope==='exact-usd' && hasCurrentSteamHistory(i,now) &&
    hasCurrentSteamAsk(i,now) && i.st30>=i.st7 && i.st7>0 && i.stMedian30>0 &&
    i.stSales?.some(s=>s.p>0 && s.q>0 && s.t*1000<=now && now-s.t*1000<604800000);
}
export function qualifies(plan,strict,profitFirst=false) {
  if (!strict && profitFirst) return plan.cashOnlyProfitUsd>0 && Number.isFinite(plan.stressProfitUsd);
  if (!(plan.cashOnlyProfitUsd>0) || !(plan.stressProfitUsd>= (strict?0:-plan.cashOnlyProfitUsd))) return false;
  if (!strict) return true;
  return plan.leg2Lines.every(({item,qty})=>hasCurrentFloatHistory(item) &&
    item.cf30>=item.cf7 && item.cf7>0 && item.cfAvg7>0 && qty<=item.stSellCnt) &&
    [...plan.leg1Lines,...plan.leg2Lines].every(({item})=>hasSalesEvidence(item));
}
export function screenPortfolio(items,opts,budget,filters={}) {
  const strict=filters.strict!==false;
  if (strict && opts.marketplace!=='CSFLOAT') return null;
  const cache = new Map();
  const universe = items.filter(i => !i.ph && i.s > 0 && (!strict || hasSalesEvidence(i)) &&
    (opts.marketplace==='YOUPIN' || i.cfQuoteSource==='csfloat') &&
    (hasCurrentSteamAsk(i) || !i.waxSteam || Math.abs(i.waxSteam/i.s-1)<=0.15));
  if (!universe.length || (strict && !universe.some(i=>hasCurrentFloatHistory(i)&&i.cf7>0))) return null;
  const settings={...opts,metricCache:cache};
  let best=null;
  const total=cents(budget);
  const disallowed=strict ? universe.filter(i=>!hasCurrentFloatHistory(i)||!(i.cf7>0&&i.cfAvg7>0)).map(i=>i.n) : [];
  const pairs=[];
  for (const cap of new Set([budget,Math.min(budget,15),Math.min(budget,25),Math.min(budget,50),Math.min(budget,300),Math.min(budget,900)])) {
    scanCashPairs(universe,settings,cap,{...filters,verifiedSearch:strict,excludedExitNames:disallowed},p=>{
      if(qualifies(p,strict,filters.profitFirst) && p.entryCostUsd<=cap && p.totalSteamUsedUsd<=p.totalNetSteamUsd) pairs.push(p);
    });
  }
  // Include the same low and medium wallet candidates at every higher balance.
  // Keep whole plans, not a multiple of the best unit price.
  for (const cap of [10,20,30,40,50,75,100,125,150,200,300,500,900]) {
    if(cap>budget) break;
    if(cap===budget) continue;
    const accept=plans=>{
      for(const p of plans) {
        if(p && p.entryCostUsd<=cap && p.totalSteamUsedUsd<=p.totalNetSteamUsd &&
          qualifies(p,strict,filters.profitFirst)) pairs.push(p);
      }
    };
    for(const objective of ['cash','stress']) {
      const pick=optimizeMultiItemBasket(universe,settings,cap,{...filters,objective,
        verifiedSearch:strict,excludedExitNames:disallowed,onCandidates:accept});
      accept([pick?.plan]);
    }
  }
  for (const rank of [p=>p.cashOnlyProfitUsd,p=>p.cashOnlyRoiPct,p=>p.cashOnlyProfitUsd/Math.sqrt(p.entryCostUsd)]) {
    const occupied=new Set(),plans=[];
    let spent=0,profit=0,stress=0,slots=0;
    for (const p of pairs.sort((a,b)=>rank(b)-rank(a))) {
      const books=[...p.leg1Lines,...p.leg2Lines].map(l=>key(l.item));
      if (new Set(books).size!==books.length) continue;
      if (books.some(k=>occupied.has(k)) || spent+cents(p.entryCostUsd)>total || slots+p.totalQ1+p.totalQ2>1000) continue;
      books.forEach(k=>occupied.add(k));
      plans.push(p);
      spent+=cents(p.entryCostUsd); profit+=cents(p.cashOnlyProfitUsd);
      stress+=cents(p.stressProfitUsd); slots+=p.totalQ1+p.totalQ2;
      if (plans.length===(filters.style==='LOW_QTY'?1:5)) break;
    }
    if (plans.length && (!best || profit>best.profit)) best={plans,spent,profit,stress,strict,scanned:universe.length};
  }
  const splits=filters.style==='LOW_QTY' ? [1] : budget>=1500 ? [1,2,3,5] : budget>=30 ? [1,2] : [1];
  for (const parts of splits) {
    const plans=[], occupied=new Set();
    let spent=0,profit=0,stress=0,slots=0;
    for (let j=0;j<parts;j++) {
      const cap=Math.floor((total-spent)/(parts-j))/100;
      const pool=universe.filter(i=>!occupied.has(key(i)));
      let plan;
      const consider = candidates=>{
        for (const p of candidates) {
          if (!p || p.entryCostUsd>cap || p.totalSteamUsedUsd>p.totalNetSteamUsd+1e-7 || !qualifies(p,strict,filters.profitFirst)) continue;
          if (!plan || p.cashOnlyProfitUsd>plan.cashOnlyProfitUsd ||
              (p.cashOnlyProfitUsd===plan.cashOnlyProfitUsd && p.stressProfitUsd>plan.stressProfitUsd)) plan=p;
        }
      };
      const excludedExitNames=strict ? pool.filter(i=>!hasCurrentFloatHistory(i)||!(i.cf7>0&&i.cfAvg7>0)).map(i=>i.n) : [];
      for (const objective of ['cash','stress']) {
        const result=optimizeMultiItemBasket(pool,settings,cap,{...filters,requireMulti:false,
          verifiedSearch:strict,excludedExitNames,objective,onCandidates:consider});
        consider([result?.plan]);
        if (!strict && cap>1000 && plan) break;
      }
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
        best={plans:[...plans],spent,profit,stress,strict,scanned:universe.length};
    }
  }
  return best;
}
