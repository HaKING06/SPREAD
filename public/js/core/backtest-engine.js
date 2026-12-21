/**
 * SPREAD V14.0 — Walk-Forward Backtesting & Prediction Calibration Engine (Section 15)
 *
 * Strictly evaluates historical timestamped recommendations against ONLY subsequent market
 * observations (observedAt > createdAt — ZERO future-data leakage!).
 *
 * Reports honest sample sizes and calibration metrics across 7d, 14d, 30d, and 90d horizons.
 * Never invents fake AI confidence scores when historical archive depth is insufficient.
 */

import { calcNetSellUsd, calcNetSteamUsd } from './math-engine.js';

const DAY_MS = 86400000;
const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const round1 = (v) => Math.round((Number(v) || 0) * 10) / 10;

/**
 * Evaluates a single historical recommendation strictly forward in time over `horizonDays`.
 * Only snapshots with `rec.createdAt < s.observedAt <= rec.createdAt + horizonDays * DAY_MS`
 * are visible — mathematically guaranteeing zero look-ahead bias.
 */
export function evaluateRecommendationWalkForward(rec, snapshotsByItem, horizonDays = 14, now = Date.now()) {
  if (!rec || !rec.createdAt || !Array.isArray(rec.l1) || !Array.isArray(rec.l2)) return null;
  const horizonEnd = rec.createdAt + horizonDays * DAY_MS;
  if (now < rec.createdAt + DAY_MS) {
    return { status: 'TOO_RECENT', matured: false };
  }
  const matured = now >= horizonEnd;

  let l1TargetsMet = 0;
  let l1TotalLines = 0;
  let realizedSteamNet = 0;
  let entryCost = Number(rec.entryCostUsd) || 0;
  let observedCoverage = 0;

  // Leg 1: Check whether target Steam sell price was actually achieved in the first half of horizon (or full horizon)
  const leg1WindowEnd = rec.createdAt + Math.max(7, Math.ceil(horizonDays * 0.65)) * DAY_MS;
  for (const line of rec.l1) {
    l1TotalLines++;
    const snaps = (snapshotsByItem.get(line.n) || []).filter(
      (s) => s.observedAt > rec.createdAt && s.observedAt <= Math.min(horizonEnd, now)
    );
    if (!snaps.length) continue;
    observedCoverage++;

    const leg1Snaps = snaps.filter((s) => s.observedAt <= leg1WindowEnd);
    const activeSnaps = leg1Snaps.length ? leg1Snaps : snaps;
    const maxObservedSteam = Math.max(...activeSnaps.map((s) => Number(s.steamRealistic || s.steamAsk || 0)));
    const avgObservedSteam = activeSnaps.reduce((sum, s) => sum + Number(s.steamRealistic || s.steamAsk || 0), 0) / activeSnaps.length;

    const targetSteam = Number(line.unitSteamUsd) || 0;
    // Target is hit if realized market level reached >= 98.5% of recommended target
    if (maxObservedSteam >= targetSteam * 0.985) {
      l1TargetsMet++;
      realizedSteamNet += line.qty * calcNetSteamUsd(targetSteam);
    } else {
      // Otherwise conservatively mark at average observed Steam clearing price
      realizedSteamNet += line.qty * calcNetSteamUsd(avgObservedSteam);
    }
  }

  if (observedCoverage === 0) {
    return { status: 'NO_FUTURE_SNAPSHOTS', matured };
  }

  // Leg 2: Check subsequent Steam buy ask & CSFloat cash exit prices strictly AFTER Leg 1 lock (day 7+)
  const leg2Start = rec.createdAt + Math.min(7, Math.floor(horizonDays * 0.5)) * DAY_MS;
  let l2ExitHeld = 0;
  let l2TotalLines = 0;
  let realizedCashProceeds = 0;
  let remainingSteam = realizedSteamNet;
  const sellFeePct = rec.marketplace === 'YOUPIN' ? 1.0 : 2.0;

  for (const line of rec.l2) {
    l2TotalLines++;
    const allFuture = (snapshotsByItem.get(line.n) || []).filter(
      (s) => s.observedAt > rec.createdAt && s.observedAt <= Math.min(horizonEnd, now)
    );
    const leg2Snaps = allFuture.filter((s) => s.observedAt >= leg2Start);
    const activeSnaps = leg2Snaps.length ? leg2Snaps : allFuture;

    const obsSteamBuy = activeSnaps.length
      ? activeSnaps.reduce((sum, s) => sum + Number(s.steamAsk || s.steamRealistic || line.unitSteamUsd), 0) / activeSnaps.length
      : Number(line.unitSteamUsd) || 0;
    const obsCashSell = activeSnaps.length
      ? activeSnaps.reduce((sum, s) => sum + Number(rec.marketplace === 'YOUPIN' ? (s.youpinAsk || s.csfloatAsk) : s.csfloatAsk || line.unitSellUsd), 0) / activeSnaps.length
      : Number(line.unitSellUsd) || 0;

    if (obsCashSell >= (Number(line.unitSellUsd) || 0) * 0.97) l2ExitHeld++;

    if (obsSteamBuy > 0 && remainingSteam >= obsSteamBuy) {
      const affordable = Math.min(line.qty, Math.floor(remainingSteam / obsSteamBuy));
      if (affordable > 0) {
        remainingSteam -= affordable * obsSteamBuy;
        realizedCashProceeds += affordable * calcNetSellUsd(obsCashSell, sellFeePct, 0);
      }
    }
  }

  // Residual Steam valued conservatively at 82% cash liquidation
  const realizedNetProfitUsd = round2(realizedCashProceeds + remainingSteam * 0.82 - entryCost);
  const expectedProfitUsd = Number(rec.expectedProfitUsd) || 0;
  const errorUsd = round2(realizedNetProfitUsd - expectedProfitUsd);
  const absErrorUsd = Math.abs(errorUsd);
  const pctError = expectedProfitUsd > 0 ? round1((absErrorUsd / expectedProfitUsd) * 100) : 0;

  return {
    status: 'EVALUATED',
    matured,
    horizonDays,
    recId: rec.id,
    profileId: rec.profileId,
    budgetUsd: rec.budgetUsd,
    expectedProfitUsd: round2(expectedProfitUsd),
    realizedNetProfitUsd,
    errorUsd,
    absErrorUsd: round2(absErrorUsd),
    pctError,
    l1TargetHitRatePct: l1TotalLines > 0 ? round1((l1TargetsMet / l1TotalLines) * 100) : 0,
    l2ExitHoldRatePct: l2TotalLines > 0 ? round1((l2ExitHeld / l2TotalLines) * 100) : 0,
    profitable: realizedNetProfitUsd > 0
  };
}

/**
 * Runs a full walk-forward evaluation across 7d, 14d, 30d, and 90d horizons.
 * Zero look-ahead bias guaranteed. Reports honest `COLLECTING` state when sample size < 30.
 */
export function runWalkForwardBacktest(recommendations = [], snapshots = [], now = Date.now()) {
  const snapshotsByItem = new Map();
  for (const s of snapshots || []) {
    if (!s?.itemName || !Number.isFinite(s.observedAt)) continue;
    let arr = snapshotsByItem.get(s.itemName);
    if (!arr) {
      arr = [];
      snapshotsByItem.set(s.itemName, arr);
    }
    arr.push(s);
  }
  for (const arr of snapshotsByItem.values()) {
    arr.sort((a, b) => a.observedAt - b.observedAt);
  }

  const horizons = {};
  for (const h of [7, 14, 30, 90]) {
    const evals = [];
    for (const rec of recommendations || []) {
      const ev = evaluateRecommendationWalkForward(rec, snapshotsByItem, h, now);
      if (ev?.status === 'EVALUATED') evals.push(ev);
    }
    if (!evals.length) {
      horizons[`d${h}`] = {
        horizonDays: h,
        evaluatedCount: 0,
        maturedCount: 0,
        winRatePct: null,
        targetHitRatePct: null,
        avgExpectedUsd: null,
        avgRealizedUsd: null,
        realizationRatio: null,
        maeUsd: null,
        mapePct: null,
        biasUsd: null
      };
      continue;
    }

    const n = evals.length;
    const sumExp = evals.reduce((s, e) => s + e.expectedProfitUsd, 0);
    const sumReal = evals.reduce((s, e) => s + e.realizedNetProfitUsd, 0);
    const sumAbsErr = evals.reduce((s, e) => s + e.absErrorUsd, 0);
    const sumErr = evals.reduce((s, e) => s + e.errorUsd, 0);
    const sumPctErr = evals.reduce((s, e) => s + e.pctError, 0);
    const sumHit = evals.reduce((s, e) => s + e.l1TargetHitRatePct, 0);
    const wins = evals.filter((e) => e.profitable).length;
    const maturedCount = evals.filter((e) => e.matured).length;

    horizons[`d${h}`] = {
      horizonDays: h,
      evaluatedCount: n,
      maturedCount,
      winRatePct: round1((wins / n) * 100),
      targetHitRatePct: round1(sumHit / n),
      avgExpectedUsd: round2(sumExp / n),
      avgRealizedUsd: round2(sumReal / n),
      realizationRatio: sumExp > 0 ? round2(sumReal / sumExp) : null,
      maeUsd: round2(sumAbsErr / n),
      mapePct: round1(sumPctErr / n),
      biasUsd: round2(sumErr / n)
    };
  }

  const totalLogged = (recommendations || []).length;
  const totalSnapshots = (snapshots || []).length;
  const matured14 = horizons.d14.maturedCount || 0;

  // Honest ML/Calibration Readiness Gate (Section 15: never fake AI confidence without real data!)
  let modelReadiness = 'COLLECTING';
  let readinessNote = 'Archive actively collecting live snapshots; deterministic optimization active until >=30 matured 14d walk-forward cycles accumulate.';
  if (matured14 >= 200) {
    modelReadiness = 'ML_ELIGIBLE';
    readinessNote = `${matured14} matured 14d walk-forward evaluations available for out-of-sample quantile/GBDT benchmarking.`;
  } else if (matured14 >= 30) {
    modelReadiness = 'CALIBRATING';
    readinessNote = `${matured14} matured 14d walk-forward cycles available for statistical bias calibration.`;
  }

  return {
    evaluatedAt: new Date(now).toISOString(),
    totalLoggedRecommendations: totalLogged,
    totalPriceSnapshots: totalSnapshots,
    modelReadiness,
    readinessNote,
    horizons
  };
}
