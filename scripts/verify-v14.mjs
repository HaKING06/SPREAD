#!/usr/bin/env node
/**
 * SPREAD V14.0 — Comprehensive Automated Test, Property, Optimality & Regression Suite (Section 18)
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { estimateSteamPricing, estimateCashMarketPricing } from '../public/js/core/pricing-engine.js';
import { analyzeMarketQuality } from '../public/js/core/manipulation-guard.js';
import { computeDynamicCapacity, computeSustainedDemand } from '../public/js/core/liquidity-capacity.js';
import { STRESS_SCENARIOS, evaluateV14RiskSuite, simulateStressScenario } from '../public/js/core/risk-engine.js';
import {
  bookKey,
  calcLeg2LineCents,
  optimizeSingleBasketV14,
  prepareV14Universe,
  solveBruteForceExact
} from '../public/js/core/v14-optimizer.js';
import { quickEstimateV14, runV14StrategySuite, scanAlternativeMarketRoutes } from '../public/js/core/strategy-profiles.js';
import { evaluateRecommendationWalkForward, runWalkForwardBacktest } from '../public/js/core/backtest-engine.js';
import { steamFields } from '../src/steam-history.js';
import { parseCsfloatGraphDetailed } from '../src/worker.js';

const pass = (msg) => console.log(`  [PASS] ${msg}`);
console.log('\nSPREAD V14.0 Comprehensive Verification Suite\n');

const catalog = JSON.parse(fs.readFileSync(new URL('../public/data/catalog.json', import.meta.url), 'utf8')).items;
const snap = JSON.parse(fs.readFileSync(new URL('../public/data/market-snapshot.json', import.meta.url), 'utf8')).prices;
const items = catalog.filter((c) => snap[c.n] && !c.ph).map((c) => ({ ...c, ...snap[c.n] }));
const opts = { marketplace: 'CSFLOAT', sellFeePct: 2.0, buyFeePct: 0, withdrawFeePct: 0 };
const now = Date.now();

// 1. 5-Scenario Clearing Price & Phantom-Ask Guard (Vice MW example from Section 6)
{
  const vice = {
    n: '★ Sport Gloves | Vice (Minimal Wear)',
    c: 'Gloves',
    cf: 815,
    cfo: 790,
    q: 45,
    b: 825,
    s: 1422,
    s7: 1422,
    s30: 1380,
    stHist: true,
    stHistoryScope: 'exact-usd',
    stHistoryVerifiedAt: now - 3600000,
    stAskVerifiedAt: now - 120000,
    stSellOrd: 1422,
    stBuyOrd: 980,
    stLast: 1050,
    stAvg7: 1065,
    stAvg30: 1075,
    stMedian30: 1060,
    stEwma: 1058,
    st7: 2,
    st30: 8,
    stPeakDay7: 1,
    stPeakDay30: 2
  };
  const sp = estimateSteamPricing(vice, opts, now);
  const cp = estimateCashMarketPricing(vice, opts, now);
  const qual = analyzeMarketQuality(vice, sp, cp, opts);

  assert.ok(sp.instantUsd <= sp.fastUsd && sp.fastUsd <= sp.realisticUsd && sp.realisticUsd <= sp.patientUsd && sp.patientUsd <= sp.optimisticUsd,
    '5-scenario prices must be monotonically ordered');
  assert.ok(sp.realisticUsd <= 1120, `Vice MW realistic price (${sp.realisticUsd}) must NOT trust $1,422 phantom ask!`);
  assert.ok(qual.flags.some((f) => f.code === 'PHANTOM_ASK'), 'Vice MW must trigger PHANTOM_ASK flag');
  pass(`5-scenario clearing price & phantom-ask guard verified (Vice MW ask=$1,422 -> realistic=$${sp.realisticUsd}, flags=${qual.flags.map((f) => f.code).join(',')}).`);
}

// 2. Fake-Rise / 1-Day Pump Detection & Dynamic Capacity (Section 7 & 11)
{
  const pumped = {
    n: 'Pumped Case',
    c: 'Case',
    cf: 2.0,
    cfo: 1.9,
    q: 500,
    s: 3.1,
    s7: 2.2,
    s30: 2.1,
    stHist: true,
    stHistoryScope: 'exact-usd',
    stHistoryVerifiedAt: now - 1800000,
    st24: 100,
    st7: 104,
    st30: 120,
    stPeakDay7: 100,
    stPeakDay30: 100,
    stEffDays30: 1.4,
    stLast: 3.05,
    stMedian30: 2.1,
    stEwma: 2.75
  };
  const sp = estimateSteamPricing(pumped, opts, now);
  const cp = estimateCashMarketPricing(pumped, opts, now);
  const qual = analyzeMarketQuality(pumped, sp, cp, opts);
  const dem = computeSustainedDemand(pumped, 'CSFLOAT', 1, now);
  assert.ok(qual.flags.some((f) => f.code === 'PUMP_VOLUME_SPIKE'), '100/120 single-day pump must trigger PUMP_VOLUME_SPIKE');
  assert.ok(qual.flags.some((f) => f.code === 'FAKE_RISE'), '45% spike over 30d median must trigger FAKE_RISE');
  assert.ok(dem.daily < 1.5, `Sustained daily demand (${dem.daily}) must strip 1-day burst (must NOT be 4.0/day)`);

  // 42-glove impossibility vs 10,000/day case capacity
  const rareGlove = {
    n: '★ Sport Gloves | Omega (Field-Tested)',
    c: 'Gloves',
    cf: 400,
    q: 80,
    stHist: true,
    stHistoryScope: 'exact-usd',
    stHistoryVerifiedAt: now - 1800000,
    st7: 4,
    st30: 18,
    stPeakDay7: 2,
    stPeakDay30: 3
  };
  const gloveCap = computeDynamicCapacity(rareGlove, 'CSFLOAT', 1, { targetSellDays: 5 }, now);
  assert.ok(gloveCap.qty >= 1 && gloveCap.qty <= 2, `Rare 4/wk glove must be capped <=2, got ${gloveCap.qty}`);

  const liquidCase = {
    n: 'Revolution Case',
    c: 'Case',
    cf: 0.45,
    q: 45000,
    stHist: true,
    stHistoryScope: 'exact-usd',
    stHistoryVerifiedAt: now - 1800000,
    st24: 10000,
    st7: 70000,
    st30: 300000,
    stPeakDay7: 12000,
    stPeakDay30: 14000
  };
  const caseCap = computeDynamicCapacity(liquidCase, 'CSFLOAT', 1, { targetSellDays: 5 }, now);
  assert.ok(caseCap.qty > 100, `10,000/day case must NOT be artificially capped at 100 (got ${caseCap.qty})`);
  pass(`Manipulation guard & dynamic capacity verified (pump daily=${dem.daily.toFixed(2)}, 4/wk glove cap=${gloveCap.qty}, 10k/d case cap=${caseCap.qty}).`);
}

// 3. Cent-Exact Penny-Skin Min Fee Guard
{
  const pennyExit = {
    item: { n: 'P250 | Sand Dune (Minimal Wear)', c: 'Pistols', q: 500 },
    steamBuyCents: 6,
    netSellCents: 6, // With 2% min $0.01 fee on $0.07 = $0.06 net!
    steamPrice: { hasLiveAsk: false }
  };
  const line = calcLeg2LineCents(pennyExit, 10, false);
  assert.ok(line.netCashCents <= 60 && line.steamCostCents === 60, 'Penny exit must respect integer cents & slippage');
  const uni = prepareV14Universe([{ n: 'P250 | Sand Dune (Minimal Wear)', c: 'Pistols', cf: 0.07, s: 0.06, s7: 0.06, s30: 0.06, q: 500, v7: 100, v30: 400 }], opts, now);
  assert.equal(uni[0].netSellUsd, 0.06, 'CSFloat $0.01 min seller fee must reduce $0.07 gross to $0.06 net (never $0.07!)');
  pass('Cent-exact CSFloat $0.01 minimum seller fee guard verified.');
}

// 4. Property-Based Financial Invariants + Strict Monotonicity across 24 Budgets ($5..$10,000)
{
  const budgets = [5, 10, 15, 20, 25, 30, 40, 50, 75, 100, 150, 200, 250, 300, 400, 500, 750, 900, 1000, 1500, 2000, 3000, 5000, 10000];
  let prevMax = -1;
  let maxQuickMs = 0;
  let maxSuiteMs = 0;

  for (const b of budgets) {
    const q = quickEstimateV14(items, opts, b);
    maxQuickMs = Math.max(maxQuickMs, q.computedMs);
    const s = runV14StrategySuite(items, opts, b);
    maxSuiteMs = Math.max(maxSuiteMs, s.computedMs);

    const ai = s.recommended;
    const mx = s.maxProfit;

    for (const pr of s.profiles) {
      const p = pr.plan;
      if (!p) continue;
      // Budget & Steam wallet bounds
      assert.ok(p.entryCostUsd <= b + 0.01, `Budget overrun at $${b} (${pr.id}): ${p.entryCostUsd}`);
      assert.ok(p.totalSteamUsedUsd <= p.totalNetSteamUsd + 0.01, `Steam wallet overrun at $${b} (${pr.id})`);
      // Exact cash-only ledger reconciliation (no double fee deduction, residual Steam excluded!)
      assert.equal(
        Math.round((p.exitProceedsUsd - p.entryCostUsd) * 100),
        Math.round(p.cashOnlyProfitUsd * 100),
        `Cent ledger mismatch at $${b} (${pr.id})`
      );
      // Zero negative qty, zero duplicate/overlapping orderbook liquidity across all legs & sub-baskets!
      const keys = [];
      for (const l of [...p.leg1Lines, ...p.leg2Lines]) {
        assert.ok(Number.isInteger(l.qty) && l.qty > 0, `Invalid qty at $${b} (${pr.id})`);
        keys.push(bookKey(l.item));
      }
      assert.equal(new Set(keys).size, keys.length, `Duplicate book liquidity at $${b} (${pr.id})`);
    }

    if (ai && mx) {
      assert.ok(mx.cashOnlyProfitUsd + 0.01 >= ai.cashOnlyProfitUsd, `MAX_NET_PROFIT ($${mx.cashOnlyProfitUsd}) < SPREAD_AI ($${ai.cashOnlyProfitUsd}) at $${b}`);
    }
    if (mx) {
      assert.ok(mx.cashOnlyProfitUsd + 0.05 >= prevMax, `Monotonicity violated at $${b}: $${mx.cashOnlyProfitUsd} < prev $${prevMax}`);
      prevMax = Math.max(prevMax, mx.cashOnlyProfitUsd);
    }
  }

  assert.ok(maxQuickMs < 500, `Quick estimate exceeded 500ms budget (${maxQuickMs}ms)`);
  assert.ok(maxSuiteMs < 4000, `12-profile suite exceeded 4000ms (${maxSuiteMs}ms)`);
  pass(`All 24 budgets ($5..$10,000) passed strict financial invariants, zero overlap, monotonicity & speed (max quick=${maxQuickMs}ms, max 12-profile suite=${maxSuiteMs}ms).`);
}

// 5. Exhaustive Brute-Force Exact Optimality Proof
{
  const uni = prepareV14Universe(items, opts, now);
  const smallE = uni.filter((u) => u.effBuyUsd >= 5 && u.effBuyUsd <= 50 && u.leg1ProfitPct >= 14 && u.cap1.qty >= 2).sort((a, b) => b.m1 - a.m1).slice(0, 7);
  const smallX = uni.filter((u) => u.steamBuyUsd >= 8 && u.steamBuyUsd <= 80 && u.leg2LossPct >= 2.5 && u.leg2LossPct <= 14 && u.cap2.qty >= 2).sort((a, b) => b.m2 - a.m2).slice(0, 7);
  const ctrl = Array.from(new Map([...smallE, ...smallX].map((u) => [u.key, u])).values());
  const bf = solveBruteForceExact(ctrl, 100, opts, { maxK1: 2, maxK2: 2, maxUnitsPerItem: 4, minLeg2LossPct: 2.0 });
  const v14 = optimizeSingleBasketV14(ctrl, ctrl, 100, opts, { maxK1: 2, maxK2: 2, maxUnitsPerItem: 4 });
  const ratio = bf.bestPlan?.cashOnlyProfitUsd > 0 ? (v14?.plan?.cashOnlyProfitUsd || 0) / bf.bestPlan.cashOnlyProfitUsd : 1;
  assert.ok(ratio >= 0.98, `V14 optimality ratio (${(ratio * 100).toFixed(2)}%) fell below 98% of brute-force global optimum!`);
  pass(`Brute-force optimality proof passed (${bf.evaluated.toLocaleString('en-US')} combos: V14 $${v14.plan.cashOnlyProfitUsd} vs Global $${bf.bestPlan.cashOnlyProfitUsd} = ${(ratio * 100).toFixed(2)}%).`);
}

// 6. 10-Scenario Stress Test & Dynamic Leg-2 Re-Optimization Proof (Zero Phantom -$1,562 Loss!)
{
  const uni = prepareV14Universe(items, opts, now);
  const s900 = runV14StrategySuite(items, opts, 900);
  const p900 = s900.recommended;
  assert.ok(p900?.riskSuite?.scenarioList?.length === 10, 'Must evaluate all 10 named stress scenarios');
  for (const row of p900.riskSuite.scenarioList) {
    assert.ok(Number.isFinite(row.estimatedDays) && row.estimatedDays >= 14, `Scenario ${row.id} missing valid estimatedDays`);
    assert.ok(Number.isFinite(row.estimatedLiquidationValueUsd) && row.estimatedLiquidationValueUsd >= 0, `Scenario ${row.id} missing valid estimatedLiquidationValueUsd`);
  }
  const sc = p900.riskSuite.scenarios;
  assert.ok(sc.NORMAL.netPortfolioOutcomeUsd >= sc.MILD_DIP.netPortfolioOutcomeUsd - 0.5, 'NORMAL >= MILD_DIP');
  assert.ok(sc.MILD_DIP.netPortfolioOutcomeUsd >= sc.MODERATE_DIP.netPortfolioOutcomeUsd - 0.5, 'MILD_DIP >= MODERATE_DIP');
  assert.ok(sc.MODERATE_DIP.netPortfolioOutcomeUsd >= sc.SEVERE_CRASH.netPortfolioOutcomeUsd - 0.5, 'MODERATE_DIP >= SEVERE_CRASH');
  // Test explicit dynamic re-optimization when expensive planned exit becomes unaffordable under stress
  const syntheticExpensivePlan = {
    capitalUsd: 500,
    idleCashUsd: 0,
    entryCostUsd: 500,
    leg1Lines: [{ item: { n: 'Synthetic L1', c: 'Rifles', q: 50 }, qty: 1, unitBuyUsd: 500, unitSteamUsd: 680, spentUsd: 500, slippageUsd: 0 }],
    leg2Lines: [{ item: { n: 'Expensive Knife', c: 'Knives', q: 10 }, qty: 1, unitSteamUsd: 590, unitSellUsd: 545, steamCostUsd: 590, netCashReturnUsd: 534 }]
  };
  const fallbackExits = uni.filter((u) => u.steamBuyUsd >= 15 && u.steamBuyUsd <= 120 && u.leg2LossPct <= 14).slice(0, 25);
  const stressed = simulateStressScenario(syntheticExpensivePlan, STRESS_SCENARIOS[2], fallbackExits, opts);
  assert.ok(stressed.reoptimizedUnits > 0, 'Dynamic Leg-2 re-optimization must rescue unaffordable expensive exit under stress!');
  assert.ok(stressed.netPortfolioOutcomeUsd > -150, `Stressed outcome ($${stressed.netPortfolioOutcomeUsd}) must NOT show -$500 destroyed Steam wallet!`);
  pass(`10-scenario stress & dynamic Leg-2 re-optimization verified (rescued +${stressed.reoptimizedUnits} liquid fallback exits, net=$${stressed.netPortfolioOutcomeUsd}).`);
}

// 7. Cross-Market Route Scanner & Walk-Forward Backtest Zero-Leakage Proof
{
  const routes = scanAlternativeMarketRoutes(items, opts, 300, now);
  assert.equal(routes.length, 4, 'Must scan all 4 cross-market routes');
  assert.ok(routes.some((r) => r.profitUsd > 0), 'At least one cross-market route must be profitable');

  const t0 = Date.UTC(2026, 10, 1, 12, 0, 0);
  const DAY = 86400000;
  const rec = {
    id: 'test-1',
    createdAt: t0,
    budgetUsd: 100,
    profileId: 'SPREAD_AI',
    marketplace: 'CSFLOAT',
    expectedProfitUsd: 18,
    expectedRoiPct: 18,
    expectedDays: 15,
    entryCostUsd: 98,
    l1: [{ n: 'ItemA', qty: 10, unitBuyUsd: 9.8, unitSteamUsd: 14.0 }],
    l2: [{ n: 'ItemB', qty: 4, unitSteamUsd: 28.0, unitSellUsd: 29.5 }]
  };
  const snaps = [
    // Past snapshots with absurd $9,999 prices — MUST BE STRICTLY IGNORED (zero look-ahead / leakage!)
    { itemName: 'ItemA', observedAt: t0 - 2 * DAY, steamRealistic: 9999, steamAsk: 9999, csfloatAsk: 9999 },
    // True future observations
    { itemName: 'ItemA', observedAt: t0 + 3 * DAY, steamRealistic: 14.1, steamAsk: 14.3, csfloatAsk: 9.9 },
    { itemName: 'ItemB', observedAt: t0 + 9 * DAY, steamRealistic: 28.0, steamAsk: 28.0, csfloatAsk: 29.4 }
  ];
  const report = runWalkForwardBacktest([rec], snaps, t0 + 16 * DAY);
  assert.equal(report.horizons.d14.evaluatedCount, 1, 'Walk-forward must evaluate matured 14d recommendation');
  assert.ok(report.horizons.d14.avgRealizedUsd < 50 && report.horizons.d14.avgRealizedUsd > 5,
    `Past $9,999 snapshot leaked into walk-forward (realized=${report.horizons.d14.avgRealizedUsd})`);
  assert.equal(report.modelReadiness, 'COLLECTING', 'Sample size 1 must honestly report COLLECTING (never fake AI ready!)');

  // Verify stale observation TTL honesty (>24h -> empty)
  const freshRec = { observed: now - 30 * 60000, ask: 10, levels: [[1000, 5]], history: { sold24h: 5, sold7d: 30, sold30d: 120, lastSaleUsd: 10, lastSaleAgeH: 1, avg7Usd: 10, avg30Usd: 10, median30Usd: 10, peakDay7: 6, peakDay30: 8, recentSales: [] } };
  assert.equal(steamFields(freshRec, now).stRecentAsk, 10, '30m ask must populate V14 stRecentAsk');
  assert.equal(steamFields(freshRec, now).stSellOrd, undefined, '30m ask must keep legacy stSellOrd undefined');
  assert.equal(Object.keys(steamFields(freshRec, now + 25 * 3600000)).length, 0, '>24h Steam record must expire completely');

  // Verify extended CSFloat graph parser
  const dGraph = parseCsfloatGraphDetailed([
    { day: new Date(now - 1 * DAY).toISOString(), count: 12, avg_price: 2500 },
    { day: new Date(now - 2 * DAY).toISOString(), count: 10, avg_price: 2480 },
    { day: new Date(now - 3 * DAY).toISOString(), count: 15, avg_price: 2520 },
    { day: new Date(now - 4 * DAY).toISOString(), count: 11, avg_price: 2490 },
    { day: new Date(now - 5 * DAY).toISOString(), count: 14, avg_price: 2510 }
  ], now);
  assert.ok(dGraph.med7Usd === 25 && dGraph.sold90d === 62 && dGraph.sigmaDailyPct > 0, 'Detailed CSFloat parser must extract median & daily vol');
  pass('Cross-market routes, walk-forward zero-leakage backtest, TTL honesty & detailed CSFloat parser verified.');
}

console.log('\nALL SPREAD V14.0 CHECKS PASSED 100%!\n');
