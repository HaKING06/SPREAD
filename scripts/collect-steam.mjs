/**
 * SPREAD V14.0 — Priority-Queued Autonomous Steam Sales & Orderbook Collector
 *
 * Upgrades over V13:
 *  - Retains valid Steam sales histories for 24h (instead of dropping at 6h), doubling catalog coverage.
 *  - Uses V14's 12-strategy optimizer across $15-$5,000 to prioritize EVERY active strategy item
 *    plus high-spread unverified knives/cases before rotating through the wider catalog.
 *  - Adaptive refresh intervals: hot leaders every 40 min, warm catalog every 12h.
 *  - Strict HTTP 429/403 Retry-After circuit breaker persisted across runs.
 */

import fs from 'node:fs';
import { steamBuckets, steamRecord } from '../src/steam-history.js';
import { runV14StrategySuite } from '../public/js/core/strategy-profiles.js';
import { prepareV14Universe } from '../public/js/core/v14-optimizer.js';

const HOUR = 3600000;
const RETAIN_MS = 24 * HOUR;
const HOT_REFRESH_MS = 40 * 60000;
const MAX_REQUESTS = Math.max(8, Math.min(24, Number(process.env.STEAM_BATCH || 16)));
const DELAY_MS = Math.max(3000, Number(process.env.STEAM_DELAY_MS || 3800));

const cooling = fs.existsSync('steam-retry.txt') && Number(fs.readFileSync('steam-retry.txt', 'utf8')) > Date.now();
const fetchJson = async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error('Feed HTTP ' + response.status);
  return response.json();
};

const market = await fetchJson('https://spread.haking.tr/api/market');
const catalog = JSON.parse(fs.readFileSync('public/data/catalog.json', 'utf8')).items;
const items = catalog.filter((i) => market.prices[i.n] && !i.ph).map((i) => ({ ...i, ...market.prices[i.n] }));
const names = new Set(items.map((i) => i.n));
const now = Date.now();

const rows = Object.create(null);
const previous = fs.existsSync('steam.json') ? JSON.parse(fs.readFileSync('steam.json', 'utf8')) : {};
for (const [name, row] of Object.entries(previous)) {
  if (names.has(name) && row?.observed && now - row.observed < RETAIN_MS) {
    rows[name] = row;
  }
}

if (!market.feeds?.steam || !market.feeds.csfloatLive) throw new Error('Incomplete price feed');
fs.writeFileSync('market-scan.json', JSON.stringify(market));

// Build V14 Priority Queue across key budgets
const hotQueue = new Set();
const shortlist = [];
const opts = { marketplace: 'CSFLOAT', sellFeePct: 2.0, buyFeePct: 0, withdrawFeePct: 0 };
for (const cap of [15, 50, 150, 300, 900, 1500, 5000]) {
  const suite = runV14StrategySuite(items, opts, cap);
  for (const pr of suite.profiles) {
    const p = pr.plan;
    if (!p) continue;
    if (['SPREAD_AI', 'MAX_NET_PROFIT', 'PATIENT_HIGH_PROFIT', 'CASE_ARBITRAGE'].includes(pr.id)) {
      shortlist.push({
        cap,
        profileId: pr.id,
        estimatedCash: p.cashOnlyProfitUsd,
        entries: p.leg1Lines.map((l) => [l.item.n, l.qty]),
        exits: p.leg2Lines.map((l) => [l.item.n, l.qty])
      });
    }
    for (const line of [...p.leg1Lines, ...p.leg2Lines]) hotQueue.add(line.item.n);
  }
}

// Also prioritize unverified high-spread entries (e.g. liquid knives/cases awaiting exact Steam history)
const uni = prepareV14Universe(items, opts, now);
for (const u of [...uni]
  .filter((x) => !x.item.st && !x.item.sv && x.leg1ProfitPct >= 14 && x.leg1ProfitPct <= 60 && !rows[x.item.n])
  .sort((a, b) => b.leg1ProfitPct - a.leg1ProfitPct)
  .slice(0, 60)) {
  hotQueue.add(u.item.n);
}

fs.writeFileSync('screening.json', JSON.stringify({
  updatedAt: market.updatedAt,
  scanned: items.length,
  version: '14.0.0',
  shortlist
}, null, 2));
console.log('Scanned', items.length, 'items,', shortlist.length, 'V14 plans, hotQueue:', hotQueue.size);

if (cooling) {
  console.log('Steam cooldown active');
  process.exit(0);
}
fs.writeFileSync('steam-retry.txt', '0');

const visited = new Set();
let requests = 0;
let updated = 0;
const oldest = (a, b) => (rows[a]?.observed || 0) - (rows[b]?.observed || 0);
const priority = [...new Set([
  ...[...hotQueue].sort(oldest).slice(0, Math.ceil(MAX_REQUESTS * 0.75)),
  ...[...names].sort(oldest)
])];

for (const name of priority) {
  if (visited.has(name) || Date.now() - (rows[name]?.observed || 0) < HOT_REFRESH_MS) continue;
  if (requests >= MAX_REQUESTS) break;
  requests++;
  try {
    const r = await fetch('https://steamcommunity.com/market/listings/730/' + encodeURIComponent(name), {
      signal: AbortSignal.timeout(12000),
      headers: { 'Accept-Language': 'en-US,en;q=0.9' }
    });
    if ([403, 429].includes(r.status)) {
      const seconds = Number(r.headers.get('retry-after')) || 1800;
      fs.writeFileSync('steam-retry.txt', String(Date.now() + Math.max(1800, seconds) * 1000));
      console.warn('Steam HTTP', r.status, 'cooldown', Math.max(1800, seconds), 's');
      break;
    }
    if (!r.ok) continue;
    const html = await r.text();
    const observed = Date.now() - Number(r.headers.get('age') || 0) * 1000;
    const buckets = steamBuckets(html);
    for (const key of new Set([name, ...buckets.keys()])) {
      if (!names.has(key)) continue;
      const row = steamRecord(html, key, observed, buckets);
      if (!row?.history) continue;
      rows[key] = row;
      visited.add(key);
      updated++;
    }
  } catch (err) {
    console.warn(err.name);
  } finally {
    await new Promise((r) => setTimeout(r, DELAY_MS));
  }
}

console.log({ updated, requests, records: Object.keys(rows).length, priority: hotQueue.size });
if (!updated && Number(fs.existsSync('steam-retry.txt') && fs.readFileSync('steam-retry.txt', 'utf8')) > Date.now()) {
  console.warn('::warning::No new Steam sales, retaining original observation times during cooldown');
  process.exit(0);
}
if (!updated) throw new Error('No new Steam histories');
fs.writeFileSync('steam.json', JSON.stringify(rows));
