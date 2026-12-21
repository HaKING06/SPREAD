import fs from 'node:fs';
import {steamBuckets,steamRecord} from '../src/steam-history.js';
import {optimizeMultiItemBasket} from '../public/js/core/basket-optimizer.js';
import {analyzeCapitalStrategies} from '../public/js/core/math-engine.js';

const cooling = fs.existsSync('steam-retry.txt') && Number(fs.readFileSync('steam-retry.txt','utf8')) > Date.now();
const fetchJson = async url => {
  const response = await fetch(url,{signal:AbortSignal.timeout(20000)});
  if (!response.ok) throw new Error('Feed HTTP '+response.status);
  return response.json();
};
const market = await fetchJson('https://spread.haking.tr/api/market');
const catalog = JSON.parse(fs.readFileSync('public/data/catalog.json','utf8')).items;
const items = catalog.filter(i=>market.prices[i.n] && !i.ph).map(i=>({...i,...market.prices[i.n]}));
const names = new Set(items.map(i=>i.n));
const rows = Object.create(null);
const previous = fs.existsSync('steam.json') ? JSON.parse(fs.readFileSync('steam.json','utf8')) : {};
for (const [name,row] of Object.entries(previous))
  if (names.has(name) && Date.now()-row.observed < 21600000) rows[name]=row;
const queue = new Set();
const shortlist=[];
if (!market.feeds?.steam || !market.feeds.csfloatLive) throw new Error('Incomplete price feed');
fs.writeFileSync('market-scan.json',JSON.stringify(market));
const opts = {marketplace:'CSFLOAT', sellFeePct:2,metricCache:new Map()};
for (const cap of [900,50,150,500,15,2000,5000,100,300,1000]) {
  for (const style of ['ALL','PATIENT']) {
    const p=optimizeMultiItemBasket(items,opts,cap,{style,requireMulti:true})?.plan;
    if (p) shortlist.push({cap,style,estimatedCash:p.cashOnlyProfitUsd,
      entries:p.leg1Lines.map(l=>[l.item.n,l.qty]),exits:p.leg2Lines.map(l=>[l.item.n,l.qty])});
    if (p) for (const line of [...p.leg1Lines,...p.leg2Lines]) queue.add(line.item.n);
    const pair=analyzeCapitalStrategies(items,opts,cap,{style}).bestBenchmark;
    if (pair) {queue.add(pair.leg1.item.n);queue.add(pair.leg2.item.n);}
  }
}
// Rotate the wider catalog behind the currently selected budget leaders.
fs.writeFileSync('screening.json',JSON.stringify({updatedAt:market.updatedAt,
  scanned:items.length,requiresVerification:true,shortlist},null,2));
console.log('Scanned',items.length,'items,',shortlist.length,'preliminary plans');
if (cooling) {console.log('Steam cooldown active');process.exit(0);}
fs.writeFileSync('steam-retry.txt','0');
const visited=new Set();
let requests=0,updated=0;
const oldest = (a,b) => (rows[a]?.observed||0) - (rows[b]?.observed||0);
const priority=[...new Set([...[...queue].sort(oldest).slice(0,8), ...[...names].sort(oldest)])];
for (const name of priority) {
  if (visited.has(name) || Date.now()-(rows[name]?.observed||0)<480000) continue;
  if (requests>=12) break;
  requests++;
  try {
    const r=await fetch('https://steamcommunity.com/market/listings/730/'+encodeURIComponent(name),
      {signal:AbortSignal.timeout(12000),headers:{'Accept-Language':'en-US,en;q=0.9'}});
    if ([403,429].includes(r.status)) {
      const seconds=Number(r.headers.get('retry-after')) || 1800;
      fs.writeFileSync('steam-retry.txt',String(Date.now()+Math.max(1800,seconds)*1000));
      console.warn('Steam HTTP',r.status); break;
    }
    if (!r.ok) continue;
    const html=await r.text();
    const observed=Date.now() - Number(r.headers.get('age')||0)*1000;
    const buckets=steamBuckets(html);
    for (const key of new Set([name,...buckets.keys()])) {
      if (!names.has(key)) continue;
      const row=steamRecord(html,key,observed,buckets);
      if (!row?.history) continue;
      rows[key]=row;
      visited.add(key);
      updated++;
    }
  } catch (err) { console.warn(err.name); }
  finally { await new Promise(r=>setTimeout(r,4500)); }
}
console.log({updated,requests,records:Object.keys(rows).length,priority:queue.size});
if (!updated && Number(fs.existsSync('steam-retry.txt') && fs.readFileSync('steam-retry.txt','utf8')) > Date.now()) {
  console.warn('::warning::No new Steam sales, retaining original observation times during cooldown');
  process.exit(0);
}
if (!updated) throw new Error('No new Steam histories');
fs.writeFileSync('steam.json',JSON.stringify(rows));
