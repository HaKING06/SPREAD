/**
 * SPREAD V14.0 — Autonomous CSFloat Sales-History Collector (GitHub Actions / Scheduled)
 *
 * Solves the 4x-8x Skinport vs CSFloat liquidity underestimation gap and HTTP 429 rate limits:
 *  - Collects real CSFloat daily sales graphs (/api/v1/history/{name}/graph) centrally so users
 *    never burn upstream rate limits from individual browser tabs.
 *  - Prioritizes V14 strategy leaders (Leg 1 & Leg 2 across $15-$5,000) + highest-margin exit
 *    candidates, then rotates through the wider liquid catalog.
 *  - Strictly obeys x-ratelimit-remaining & Retry-After with persistent cooldown (csfloat-retry.txt).
 *  - Publishes to orphan branch `csfloat-data/csfloat.json` (read by Cloudflare Worker with SWR).
 */

import fs from 'node:fs';
import { runV14StrategySuite } from '../public/js/core/strategy-profiles.js';
import { prepareV14Universe } from '../public/js/core/v14-optimizer.js';
import { parseCsfloatGraphDetailed } from '../src/worker.js';

const HOUR = 3600000;
const RETAIN_MS = 36 * HOUR;
const HOT_REFRESH_MS = 3 * HOUR;
const WARM_REFRESH_MS = 18 * HOUR;
const MAX_REQUESTS = Math.max(10, Math.min(200, Number(process.env.CSFLOAT_BATCH || 95)));
const REQUEST_SPACING_MS = Math.max(150, Number(process.env.CSFLOAT_DELAY_MS || 240));
const MIN_REMAINING_BUDGET = 45;

const cooling = fs.existsSync('csfloat-retry.txt') && Number(fs.readFileSync('csfloat-retry.txt', 'utf8')) > Date.now();
if (cooling) {
  console.log('CSFloat cooldown active; retaining existing observations.');
  process.exit(0);
}

const fetchJson = async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error('Feed HTTP ' + response.status);
  return response.json();
};

const market = await fetchJson('https://spread.haking.tr/api/market');
if (!market.feeds?.steam || !market.feeds?.csfloatLive) {
  throw new Error('Incomplete market feed; aborting CSFloat crawl.');
}

const catalog = JSON.parse(fs.readFileSync('public/data/catalog.json', 'utf8')).items;
const items = catalog
  .filter((i) => market.prices[i.n] && !i.ph)
  .map((i) => ({ ...i, ...market.prices[i.n] }));
const validNames = new Set(items.map((i) => i.n));

const now = Date.now();
const rows = Object.create(null);
const previous = fs.existsSync('csfloat.json') ? JSON.parse(fs.readFileSync('csfloat.json', 'utf8')) : {};
for (const [name, row] of Object.entries(previous)) {
  if (validNames.has(name) && row?.at && now - row.at < RETAIN_MS) {
    rows[name] = row;
  }
}

// 1. Build V14 priority queue: strategy leaders across small, mid & large budgets + top ranked exits/entries
const hotQueue = new Set();
const opts = { marketplace: 'CSFLOAT', sellFeePct: 2.0, buyFeePct: 0, withdrawFeePct: 0 };
for (const cap of [15, 50, 150, 300, 900, 1500, 5000]) {
  const suite = runV14StrategySuite(items, opts, cap);
  for (const pr of suite.profiles) {
    if (!pr.plan) continue;
    for (const line of [...pr.plan.leg1Lines, ...pr.plan.leg2Lines]) {
      hotQueue.add(line.item.n);
    }
  }
}

// Add top 300 Leg 2 exits (highest M2 with real supply) and top 250 Leg 1 entries (highest M1)
const uni = prepareV14Universe(items, opts, now);
const topExits = [...uni]
  .filter((u) => !u.item.st && !u.item.sv && u.leg2LossPct >= 1.5 && u.leg2LossPct <= 16 && u.item.q >= 10)
  .sort((a, b) => b.m2 - a.m2)
  .slice(0, 300);
for (const u of topExits) hotQueue.add(u.item.n);

const topEntries = [...uni]
  .filter((u) => !u.item.st && !u.item.sv && u.leg1ProfitPct >= 8 && u.leg1ProfitPct <= 60 && u.item.q >= 10)
  .sort((a, b) => b.m1 - a.m1)
  .slice(0, 250);
for (const u of topEntries) hotQueue.add(u.item.n);

const byAge = (a, b) => (rows[a]?.at || 0) - (rows[b]?.at || 0);
const hotList = [...hotQueue].filter((n) => now - (rows[n]?.at || 0) >= HOT_REFRESH_MS).sort(byAge);
const warmList = [...validNames]
  .filter((n) => !hotQueue.has(n) && now - (rows[n]?.at || 0) >= WARM_REFRESH_MS)
  .sort(byAge);
const targetQueue = [...hotList.slice(0, Math.ceil(MAX_REQUESTS * 0.78)), ...warmList].slice(0, MAX_REQUESTS);

fs.writeFileSync('csfloat-retry.txt', '0');

let requests = 0;
let updated = 0;
let rateLimitRemaining = null;
let stoppedEarly = null;

for (const name of targetQueue) {
  requests++;
  try {
    const res = await fetch(`https://csfloat.com/api/v1/history/${encodeURIComponent(name)}/graph`, {
      signal: AbortSignal.timeout(10000),
      headers: { 'Accept-Language': 'en-US,en;q=0.9', 'User-Agent': 'SpreadTerminal-Collector/14.0 (+https://spread.haking.tr)' }
    });
    const remHeader = res.headers.get('x-ratelimit-remaining');
    if (remHeader !== null && Number.isFinite(Number(remHeader))) {
      rateLimitRemaining = Number(remHeader);
    }
    if (res.status === 429 || res.status === 403) {
      const rawRetry = Number(res.headers.get('retry-after')) || 1800;
      const cooldownUntil = Date.now() + Math.max(900, rawRetry) * 1000;
      fs.writeFileSync('csfloat-retry.txt', String(cooldownUntil));
      stoppedEarly = `HTTP ${res.status} (cooldown ${Math.max(900, rawRetry)}s)`;
      break;
    }
    if (!res.ok) continue;

    const observed = Date.now() - (Number(res.headers.get('age')) || 0) * 1000;
    const rawGraph = await res.json();
    const parsed = parseCsfloatGraphDetailed(rawGraph, observed);
    if (parsed) {
      rows[name] = { ...parsed, at: observed };
      updated++;
    }
    if (rateLimitRemaining !== null && rateLimitRemaining <= MIN_REMAINING_BUDGET) {
      stoppedEarly = `rate-limit-guard (remaining=${rateLimitRemaining})`;
      break;
    }
  } catch (err) {
    console.warn(`CSFloat fetch warn (${name}):`, err?.name || err?.message);
  }
  await new Promise((r) => setTimeout(r, REQUEST_SPACING_MS));
}

console.log(JSON.stringify({
  requests,
  updated,
  totalRecords: Object.keys(rows).length,
  hotQueueSize: hotQueue.size,
  rateLimitRemaining,
  stoppedEarly
}));

if (updated > 0 || !fs.existsSync('csfloat.json')) {
  fs.writeFileSync('csfloat.json', JSON.stringify(rows));
}
