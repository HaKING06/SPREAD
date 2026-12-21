import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCsfloatGraph } from '../src/worker.js';
import { MarketService } from '../public/js/services/market-api.js';
import { getSaleCapacity } from '../public/js/core/sale-capacity.js';
import { analyzeCapitalStrategies, computeLoopMetrics, evaluateItemMetrics, calcExactValveSteamFee } from '../public/js/core/math-engine.js';
import { computeBasketLoopMetrics, compareBasketScenarios, estimateBasketReality, optimizeMultiItemBasket, runMonteCarloSimulation } from '../public/js/core/basket-optimizer.js';
import { validateSettings } from '../public/js/services/vault-storage.js';
import { parseSharedSetupFromUrl, buildShareUrl } from '../public/js/core/router-share.js';

const now = Date.UTC(2026, 11, 21, 12);
const day = 86400000;
const row = (age, count, avg_price = 200) => ({ day: new Date(now - age * day - day / 2).toISOString(), count, avg_price });
const graph = parseCsfloatGraph([row(1, 8), row(-1, 90), row(1, 8), row(7, 11), row(31, 150), row(4, 2, 300)], now);
assert.deepEqual(graph, { live: true, sold24h: 4, sold7d: 10, sold30d: 21, peakDay7: 8, peakDay30: 11, avg7Usd: 2.2 });
assert.equal(parseCsfloatGraph([{ count: 999 }], now), null);
const thin = { cfVerifiedAt: now, cf7: 0, cf30: 0, v7: 700, v30: 3000 };
assert.equal(getSaleCapacity(thin, 'CSFLOAT', 2, now).qty, 0);
assert.equal(getSaleCapacity({ ...thin, cf7: 700, cf30: 2000, cfPeakDay7: 700 }, 'CSFLOAT', 2, now).qty, 0);
assert.ok(getSaleCapacity(thin, 'YOUPIN', 2, now).qty > 0);
for (let cents = 3; cents < 10000; cents++) {
  const f = calcExactValveSteamFee(cents / 100);
  assert.equal(Math.round(100 * (f.netUsd + f.steamFeeUsd + f.cs2FeeUsd)), cents);
}
const opts = { marketplace: 'CSFLOAT', sellFeePct: 2, buyFeePct: 0.5, withdrawFeePct: 1 };
const quote = { s: 100, s7: 80, s30: 85, cf: 70, stSellOrd: 75, stAskVerifiedAt: Date.now() };
assert.equal(evaluateItemMetrics(quote, opts).steamSellUsd, 75);
assert.equal(evaluateItemMetrics({ ...quote, stAskVerifiedAt: 1 }, opts).steamUsd, 100);
const sample = { capitalUsd: 5000, maxEntryQty: 3, pM1Usd: 45.37, pS1Usd: 70, pS2Usd: 26, pM2Usd: 23,
  acquisitionListings: 92, exitListings: 208, ...opts };
const single = computeLoopMetrics(sample).firstCycle;
assert.equal(single.q1, 3);
assert.equal(single.cashOnlyProfitUsd, Math.round((single.exitProceedsUsd - single.entryCostUsd) * 100) / 100);
assert.ok(single.cashOnlyProfitUsd < single.netProfit && single.totalSlipUsd > 0);
const same = computeBasketLoopMetrics({ ...sample,
  leg1Lines: [{ name: 'a', qty: single.q1, marketUsd: sample.pM1Usd, steamUsd: sample.pS1Usd, depth: sample.acquisitionListings }],
  leg2Lines: [{ name: 'b', qty: single.q2, marketUsd: sample.pM2Usd, steamUsd: sample.pS2Usd, depth: sample.exitListings }]
});
assert.equal(same.firstCycle.cashOnlyProfitUsd, single.cashOnlyProfitUsd);
assert.ok(Number.isFinite(estimateBasketReality(same, new Map(), new Map(), opts).maxDays));
globalThis.window = { location: { origin: 'https://spread.haking.tr', hostname: 'spread.haking.tr' } };
const setup = validateSettings({ ...opts, leg1: { maxEntryQty: 3, name: 'a', steamUsd: 70, marketUsd: 45.37 },
  leg2: { name: 'b', steamUsd: 26, marketUsd: 23 }, useBuyOrderForLeg2: true });
const parsed = parseSharedSetupFromUrl(new URL(buildShareUrl(setup)).search);
assert.equal(parsed.leg1.maxEntryQty, 3);
assert.equal(parsed.useBuyOrderForLeg2, true);
delete globalThis.window;

// Local feed fixtures exercise missing quotes, true zero and a stale response.
const market = new MarketService();
market.catalogRaw = { items: [{n:'A'}, {n:'B'}] };
market.priceMap = { A:{ cf: 18, v7: 98, stReal: 999 }, B:{ cf: 30 } };
market.fetchLiveFx = async () => null;
const orig = globalThis.fetch;
try {
  const feed = { ok: true, feeds: { steam: true }, updatedAt: new Date().toISOString(), prices: { A:{ cf: 12, s: 14, v7: 0 } } };
  globalThis.fetch = async () => Response.json(feed);
  assert.equal((await market.syncLive()).marketUpdated, true);
  assert.equal(market.priceMap.A.v7, 0);
  assert.equal(market.priceMap.A.stReal, undefined);
  assert.equal(market.priceMap.B, undefined);
  feed.updatedAt = new Date(1).toISOString();
  assert.equal((await market.syncLive()).marketUpdated, false);
  assert.equal(market.sourceMode, 'snapshot');
} finally {
  globalThis.fetch = orig;
}

const read = name => JSON.parse(readFileSync(new URL('../public/data/' + name + '.json', import.meta.url)));
const prices = read('market-snapshot').prices;
const items = read('catalog').items.map(item => ({ ...item, ...prices[item.n] }));
const cap = 5000;
const filters = { requireMulti: true };
const plan = optimizeMultiItemBasket(items, opts, cap, filters).plan;
const compare = compareBasketScenarios(items, opts, cap, filters);
const model = (plan, capitalUsd) => runMonteCarloSimulation({ ...plan, capitalUsd, expectedProfitUsd: plan.cashOnlyProfitUsd });
assert.ok(compare.count > 1 && compare.meanLeader.model.evProfitUsd >= model(plan,cap).evProfitUsd);
assert.ok(compare.defensive.plan.stressProfitUsd >= plan.stressProfitUsd);
assert.equal(model(plan,cap).evProfitUsd, model(plan,cap * 2).evProfitUsd);
assert.equal(model(plan,cap).cvar5ProfitUsd, model(plan,cap * 2).cvar5ProfitUsd);
for (const budget of [50, 200, 800, 2000, 5000]) {
  for (const { pair } of analyzeCapitalStrategies(items,opts,budget).strategies) {
    assert.ok(pair.cashOnlyProfitUsd > 0 && pair.c1.entryCostUsd <= budget);
    assert.ok(pair.c1.q1 <= getSaleCapacity(pair.leg1.item,opts.marketplace,1).qty);
    assert.ok(pair.c1.q2 <= getSaleCapacity(pair.leg2.item,opts.marketplace,2).qty);
    assert.ok(pair.c1.steamWallet >= -1e-8);
  }
}
console.log('Cash settlement, sparse graphs, volume, stale feeds, desk, sharing and scenario selection passed.');

import { validateVolume } from '../src/volume.js';
const observed = Date.now();
const rows = Object.fromEntries(Array.from({length:5000}, (_,i) => [i,{v24:1,v7:3,v30:12}]));
rows.bad = {v24:99,v7:0,v30:12};
assert.equal(validateVolume({observed,rows}).size,5000);
assert.throws(() => validateVolume({observed,rows}, observed+21600001), /Stale/);
assert.throws(() => validateVolume({observed,rows:{}}), /Incomplete/);
for (const budget of [15, 50, 100, 500, 1500, 5000]) {
  const route = optimizeMultiItemBasket(items, opts, budget, filters)?.plan;
  if (!route) continue;
  assert.ok(route.entryCostUsd <= budget + 1e-8 && route.cashOnlyProfitUsd > 0);
  assert.ok(route.k1 <= 5 && route.k2 <= 10);
  const books = [...route.leg1Lines,...route.leg2Lines].map(l => l.item.mhn || l.item.n);
  assert.equal(new Set(books).size, books.length);
  for (const line of route.leg2Lines) assert.ok(line.qty > 0 && line.qty <= line.saleCapacity.qty);
  assert.equal(Math.round((route.exitProceedsUsd - route.entryCostUsd)*100),Math.round(route.cashOnlyProfitUsd*100));
  assert.ok(route.totalSteamUsedUsd <= route.totalNetSteamUsd + 1e-8);
}

import { optimizeParallelBaskets as splitPatient } from '../public/js/core/basket-optimizer.js';
const patient = splitPatient(items, {...opts, metricCache: undefined}, 5000, {directSplit:true, minSpeed:'MODERATE'});
assert.ok(patient && patient.plans.length === 2 && patient.spentUsd <= 5000);

const stamp = Date.now();
const premium = { n: 'Test Case', c: 'Case', cf:10, cfo:9.5, q:100, s:20, s7:20, s30:20,
  stHist:true, stHistoryScope:'exact-usd', stHistoryVerifiedAt:stamp, stAskVerifiedAt:stamp,
  stSellOrd:20, stSales:[{t:Math.floor(stamp/1000)-600,p:20}], st7:15, st30:80, stPeakDay7:4,
  cfVerifiedAt:stamp, cf7:20, cf30:80, cfAvg7:10, cfPeakDay7:5 };
assert.ok(evaluateItemMetrics(premium,opts).supportedPremium);
for (const changes of [{cfPeakDay7:17},{stPeakDay7:12},{cfVerifiedAt:stamp-2*day},{stSales:[]},{stAskVerifiedAt:0}])
  assert.equal(evaluateItemMetrics({...premium,...changes},opts).supportedPremium,false);
const stats = analyzeCapitalStrategies(items, opts, 500).searchStats;
assert.ok(stats.scannedPairs >= stats.profitablePairs && stats.profitablePairs >= stats.targetPairs && stats.scannedPairs > 0);

// Mid-budget search must preserve capacity, independent books and manual limits.
for (const filter of [{}, {style:'PATIENT'}, {buyCount:2,sellCount:2,style:'PATIENT'}, {style:'LOW_QTY'}]) {
  const p = optimizeMultiItemBasket(items,opts,900,{...filter,requireMulti:true})?.plan;
  assert.ok(p && p.entryCostUsd <= 900 && p.totalSteamUsedUsd <= p.totalNetSteamUsd);
  if (filter.buyCount) assert.deepEqual([p.k1,p.k2],[2,2]);
  if (filter.style === 'LOW_QTY') assert.ok(p.totalQ1 <= 10);
  const lines = [...p.leg1Lines,...p.leg2Lines];
  assert.equal(new Set(lines.map(l => l.item.mhn || l.item.n)).size,lines.length);
  assert.ok(lines.every(l => l.qty > 0 && Number.isInteger(l.qty) && l.qty <= l.saleCapacity.qty));
  assert.equal(Math.round((p.exitProceedsUsd - p.entryCostUsd)*100),Math.round(p.cashOnlyProfitUsd*100));
}

import { steamFields, steamRecord, steamBuckets } from '../src/steam-history.js';
const fixture = JSON.stringify({eCurrency:1,other:true})+JSON.stringify({success:true,appid:730,buckets:[
  {bucket_id:'Test FT',min_price:'951',strPrice:'$9.51'},
  {bucket_id:'Test FN',min_price:'2500',strPrice:'$25.00'}
]});
const steamQueryFixture=(type,name,data)=>JSON.stringify({state:{data},queryKey:['market',type,730,name]});
const pageFixture=JSON.stringify(JSON.parse(fixture.slice(0,fixture.indexOf('}{')+1)))+
  JSON.stringify(fixture.slice(fixture.indexOf('}{')+1))+
  steamQueryFixture('pricehistory','Test FT',{ecurrency:1,prices:[
    {time:Math.floor(stamp/1000)-60,price_median:9,purchases:3},
    {time:Math.floor(stamp/1000)-31*86400,price_median:25,purchases:45}]})+
  steamQueryFixture('orderbook','Test FN',{eCurrency:1,amtMinSellOrder:2500,rgCompactSellOrders:[2500,2,2700,6]});
const htmlFixture=JSON.stringify(fixture.slice(0,fixture.indexOf('}{')+1))+pageFixture;
assert.equal(steamBuckets(htmlFixture).size,2);
const record=steamRecord(htmlFixture,'Test FT',stamp);
assert.equal(record.history.sold30d,3);
assert.equal(record.ask,9.51);
assert.equal(record.levels.length,0);
assert.equal(steamFields(record,stamp).stSellCnt,1);
assert.equal(steamFields(record,stamp+900001).stSellOrd,undefined);
assert.equal(steamFields(record,stamp+21600001).stHist,undefined);
assert.equal(steamRecord(htmlFixture,'Test FN',stamp).levels[0][1],2);
assert.equal(steamRecord(htmlFixture,'Test MW',stamp),null);

import {depthExit} from '../public/js/core/basket-optimizer.js';
const depthOffer={item:{stSellOrd:94.95,stSellCnt:1,stAskVerifiedAt:Date.now(),stAskLevels:[[9495,1],[9623,1],[10431,1]]},
  m:{netSell:85,steamUsd:94.95},capacity:{qty:7}};
const depthResult=depthExit(depthOffer,16);
assert.equal(depthResult.item.stSellCnt,2);
assert.equal(depthResult.m.steamUsd,95.59);
assert.equal(depthOffer.item.stSellCnt,1);
assert.equal(depthExit({...depthOffer,capacity:{qty:1}},16).item.stSellCnt,1);

const checkFilters = {requireMulti:true,verifiedSearch:true};
const smaller=optimizeMultiItemBasket(items,opts,500,checkFilters)?.plan;
const larger=optimizeMultiItemBasket(items,opts,900,checkFilters)?.plan;
assert.ok(smaller && larger && larger.cashOnlyProfitUsd >= smaller.cashOnlyProfitUsd);
assert.ok(larger.entryCostUsd <= 900 && larger.totalSteamUsedUsd <= larger.totalNetSteamUsd);

import {archiveBatch} from '../src/archive.js';
import {qualifies} from '../public/js/core/portfolio.js';
import {steamFields as archiveFields} from '../src/steam-history.js';
{
  const time=Date.now(),stamp=new Date(time-60000).toISOString();
  const state={steam:{},cash:{},stats:{}},oldFetch=globalThis.fetch;
  const trade={bucket:stamp,price:10,volume:3};
  try {
    globalThis.fetch=async url=>Response.json({currency:'USD',items:{A:
      url.endsWith('/steam')?{data:[trade,trade]}:url.endsWith('/csfloat')?
        {data:[{date:stamp.slice(0,10),price:9,volume:4}]}:
        {updated_at:stamp,collected_at:stamp,depth:{asks:{prices:[11],volumes:[1]}}}}});
    await archiveBatch('fixture',['A'],state,{},time,parseCsfloatGraph);
    const item={...archiveFields(state.steam.A,time),cfVerifiedAt:time,cfAvg7:9,cf7:4,cf30:4};
    assert.equal(item.st30,3);
    assert.equal(state.cash.A.sold30d,4);
    assert.equal(archiveFields(state.steam.A,time+900000).stSellOrd,undefined);
    const plan={cashOnlyProfitUsd:1,stressProfitUsd:0,leg1Lines:[{item}],leg2Lines:[{item,qty:1}]};
    assert.ok(qualifies(plan,true));
    const highReturn={...plan,cashOnlyProfitUsd:7.01,stressProfitUsd:-10.04};
    assert.ok(qualifies(highReturn,false,true));
    assert.ok(!qualifies(highReturn,false));
    assert.ok(!qualifies(highReturn,true,true));
    assert.ok(!qualifies({...plan,stressProfitUsd:-0.01},true));
    assert.ok(!qualifies({...plan,stressProfitUsd:-1562,cashOnlyProfitUsd:240},false));
    globalThis.fetch=async()=>new Response(null,{status:429});
    await archiveBatch('fixture',['A'],state,{},time,parseCsfloatGraph);
    assert.ok(state.stats.archive.retryAt>=time+1800000);
  } finally {globalThis.fetch=oldFetch;}
}
