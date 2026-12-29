import { readFileSync } from 'node:fs';
import { runV14StrategySuite } from '../public/js/core/strategy-profiles.js';

function buildSnapshot(market, catalog, now) {
  const items = catalog.filter((i) => market.prices?.[i.n] && !i.ph).map((i) => ({ ...i, ...market.prices[i.n] }));
  if (!items.length) return null;

  const opts = { marketplace: 'CSFLOAT', sellFeePct: 2.0, buyFeePct: 0, withdrawFeePct: 0 };
  const recommendations = [];
  const trackedNames = new Set();
  const bucketHour = Math.floor(now / 3600000);

  for (const budgetUsd of [50, 150, 300, 900]) {
    const suite = runV14StrategySuite(items, opts, budgetUsd, { now });
    for (const pid of ['SPREAD_AI', 'MAX_NET_PROFIT']) {
      const plan = suite.profiles.find((p) => p.id === pid)?.plan;
      if (!plan) continue;
      recommendations.push({
        id: `${bucketHour}_${pid}_${budgetUsd}`,
        createdAt: now,
        budgetUsd,
        profileId: pid,
        marketplace: 'CSFLOAT',
        expectedProfitUsd: plan.cashOnlyProfitUsd,
        expectedRoiPct: plan.cashOnlyRoiPct,
        expectedDays: plan.avgDays,
        entryCostUsd: plan.entryCostUsd,
        verifiedStatus: plan.verifiedStatus,
        l1: plan.leg1Lines.map((l) => ({ n: l.item.n, qty: l.qty, unitBuyUsd: l.unitBuyUsd, unitSteamUsd: l.unitSteamUsd })),
        l2: plan.leg2Lines.map((l) => ({ n: l.item.n, qty: l.qty, unitSteamUsd: l.unitSteamUsd, unitSellUsd: l.unitSellUsd }))
      });
      for (const l of [...plan.leg1Lines, ...plan.leg2Lines]) trackedNames.add(l.item.n);
    }
  }

  const snapshots = [];
  for (const n of trackedNames) {
    const p = market.prices[n];
    if (!p) continue;
    snapshots.push({
      itemName: n,
      observedAt: now,
      steamRealistic: p.stEwma || p.stReal || p.s || 0,
      steamAsk: p.stSellOrd || p.stRecentAsk || p.s || 0,
      csfloatAsk: p.cf || 0,
      youpinAsk: p.yp || 0,
      buffAsk: p.b || 0,
      stSold7d: p.st7 || 0,
      cfSold7d: p.cf7 || 0
    });
  }
  return { recommendations, snapshots };
}

const origin = 'https://spread.haking.tr';
const res = await fetch(origin + '/api/market', { signal: AbortSignal.timeout(45000) });
if (!res.ok) throw Error('Market HTTP ' + res.status);
const market = await res.json();
const now = Date.now();
if (!market.ok || !(Math.abs(now - Date.parse(market.updatedAt)) < 600000)) throw Error('Stale market');
const catalog = JSON.parse(readFileSync(new URL('../public/data/catalog.json', import.meta.url))).items;
const pack = buildSnapshot(market, catalog, now);
if (!pack?.recommendations.length || !pack.snapshots.length) throw Error('Empty backtest');
console.log('Recommendations', pack.recommendations.length, 'snapshots', pack.snapshots.length);
if (!process.argv.includes('--dry-run')) {
  const url = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
  url.searchParams.set('audience', origin + '/api/internal/backtest');
  const token = await fetch(url, { headers: { Authorization: 'Bearer ' + process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN } });
  if (!token.ok) throw Error('GitHub OIDC HTTP ' + token.status);
  const { value } = await token.json();
  const upload = await fetch(origin + '/api/internal/backtest', {
    method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer ' + value, 'Content-Type': 'application/json' },
    body: JSON.stringify(pack)
  });
  if (!upload.ok) throw Error('Backtest HTTP ' + upload.status);
  console.log(await upload.json());
}
