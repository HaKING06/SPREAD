/**
 * SPREAD V14.0 — 12 Distinct Strategy Profiles & Cross-Market Route Analyzer
 *
 * Each strategy uses genuinely different candidate pools, risk ceilings, holding horizons,
 * and objective functions — never repeating identical allocations under cosmetic labels.
 *
 * Profiles:
 *   1. SPREAD_AI            — Balanced risk/speed/profit/reliability optimum
 *   2. MAX_NET_PROFIT       — Maximum executable net cash dollars across budget
 *   3. HIGH_YIELD           — Highest net ROI % per deployed dollar
 *   4. SAFE_HAVEN           — Blue-chip liquidity, high stability, low manipulation risk
 *   5. FAST_CASH            — Fastest realistic cashout cycle (14-16d)
 *   6. CASE_ARBITRAGE       — High-volume CS2 cases on Leg 1
 *   7. CASE_TO_SKIN         — Liquid cases -> deep play-skin cashout
 *   8. SKIN_TO_CASE         — Reverse route: undervalued skins -> cases/capsules
 *   9. PATIENT_HIGH_PROFIT  — Extended 18-28d horizon unlocking high-margin knives/skins
 *  10. LOW_FRICTION         — Minimal trade count (<=8 buys, <=8 exits)
 *  11. OPPORTUNITY_HUNTER   — High-alpha unverified spreads (>=18% ROI, flagged Needs Verification)
 *  12. DYNAMIC_MULTI_BASKET — Multi-basket disjoint split across 2-4 independent books
 */

import {
  buildSteamCashoutPlan,
  optimizePortfolioV14,
  prepareV14Universe,
  solveExactExitKnapsack
} from './v14-optimizer.js';
import { isFungibleCommodity, isRareItem } from './liquidity-capacity.js';

export const V14_PROFILES = [
  {
    id: 'SPREAD_AI',
    tagEn: 'SPREAD AI · RECOMMENDED',
    tagTr: 'SPREAD AI · ÖNERİLEN',
    tagCls: 'pill-mint',
    titleEn: 'Balanced Net Profit, Liquidity & Safety',
    titleTr: 'Kâr, Likidite ve Risk Dengesi'
  },
  {
    id: 'MAX_NET_PROFIT',
    tagEn: 'MAX NET PROFIT',
    tagTr: 'MAKSİMUM NET KÂR',
    tagCls: 'pill-gold',
    titleEn: 'Highest Executable Net Cash Profit',
    titleTr: 'Uygulanabilir En Yüksek Net Nakit Kârı'
  },
  {
    id: 'HIGH_YIELD',
    tagEn: 'HIGH YIELD ROI',
    tagTr: 'YÜKSEK GETİRİ',
    tagCls: 'pill-mint',
    titleEn: 'Highest Net Return per Deployed Dollar',
    titleTr: 'Kullanılan Sermaye Başına En Yüksek Getiri'
  },
  {
    id: 'SAFE_HAVEN',
    tagEn: 'SAFE HAVEN',
    tagTr: 'GÜVENLİ LİMAN',
    tagCls: 'pill-ice',
    titleEn: 'Blue-Chip Liquidity & Low Volatility',
    titleTr: 'Yüksek Likidite, Güçlü Geçmiş ve Düşük Oynaklık'
  },
  {
    id: 'FAST_CASH',
    tagEn: 'FAST CASH',
    tagTr: 'HIZLI NAKİT',
    tagCls: 'pill-ice',
    titleEn: 'Shortest Realistic Turnaround Time',
    titleTr: 'En Kısa Gerçekçi Nakde Dönüş Süresi'
  },
  {
    id: 'CASE_ARBITRAGE',
    tagEn: 'CASE ARBITRAGE',
    tagTr: 'KASA ARBİTRAJI',
    tagCls: 'pill-gold',
    titleEn: 'High-Volume CS2 Cases Loop',
    titleTr: 'Yüksek Hacimli Kasa Alım ve Satışı'
  },
  {
    id: 'CASE_TO_SKIN',
    tagEn: 'CASE → SKIN',
    tagTr: 'KASA → SKİN',
    tagCls: 'pill-mint',
    titleEn: 'Cases to Grow Steam → Liquid Skins to Cash Out',
    titleTr: 'Kasayla Bakiye Büyüt → Likit Skinle Nakde Dön'
  },
  {
    id: 'SKIN_TO_CASE',
    tagEn: 'SKIN → CASE',
    tagTr: 'SKİN → KASA',
    tagCls: 'pill-muted',
    titleEn: 'Reverse Route: Skins → Liquid Cases',
    titleTr: 'Ters Rota: Skinle Büyüt → Kasayla Nakde Dön'
  },
  {
    id: 'PATIENT_HIGH_PROFIT',
    tagEn: 'PATIENT · HIGH PROFIT',
    tagTr: 'SABIRLI YÜKSEK KÂR',
    tagCls: 'pill-amber',
    titleEn: 'Wider Margins (Accepts Extra Sell Days)',
    titleTr: 'Daha Uzun Bekleme Süresiyle Yüksek Marj'
  },
  {
    id: 'LOW_FRICTION',
    tagEn: 'LOW FRICTION',
    tagTr: 'AZ İŞLEM',
    tagCls: 'pill-gold',
    titleEn: 'Minimal Units & Confirmations',
    titleTr: 'Minimum Eşya Adediyle Güçlü Net Kâr'
  },
  {
    id: 'OPPORTUNITY_HUNTER',
    tagEn: 'HUNTER · VERIFY FIRST',
    tagTr: 'FIRSAT AVCISI · DOĞRULA',
    tagCls: 'pill-amber',
    titleEn: 'Unusual High-Alpha Spreads (Verify Manually)',
    titleTr: 'Olağan Dışı Yüksek Makas (Doğrulama Bekler)'
  },
  {
    id: 'DYNAMIC_MULTI_BASKET',
    tagEn: 'MULTI-BASKET SPLIT',
    tagTr: 'DİNAMİK ÇOKLU SEPET',
    tagCls: 'pill-ice',
    titleEn: 'Independent Disjoint Orderbook Sub-Baskets',
    titleTr: 'Bağımsız Emir Defterli Çoklu Sepet Dağılımı'
  }
];

function isCleanBase(u, cleanOnly) {
  if (!cleanOnly) return true;
  if (u.item.st || u.item.sv) return false;
  if (u.item.c === 'Capsule' && u.cap1.demand.daily < 4) return false;
  return true;
}

export function baseExitOk(u, cap, maxLoss = 16, minLiq = 45) {
  if (u.item.st || u.item.sv || u.item.isGem || u.item.phPrem) return false;
  // Require realistic positive loss (>=2.5%) unless both live Steam ask AND CSFloat history confirm tighter spread
  const minLoss = u.steamPrice.hasLiveAsk && u.exitCashPrice.hasCashHist ? 0.5 : 2.5;
  if (u.leg2LossPct < minLoss || u.leg2LossPct > maxLoss) return false;
  // Monotonic minimum exit floor (budget-invariant so higher budgets NEVER lose a valid lower-budget exit!)
  if (u.steamBuyUsd < 0.35) return false;
  if (u.quality.isManipulated || u.quality.liquidityQuality < minLiq) return false;
  if (u.exitCashPrice.bidAskPct > 0 && u.exitCashPrice.bidAskPct < 83) return false;
  if (isRareItem(u.item) && (cap < 900 || u.cap2.demand.daily < 0.8)) return false;
  return u.cap2.qty > 0;
}

function entryRareVerifiedOk(u, strictRare = true) {
  // High-ticket rare knives/gloves ($200+) with >25% apparent markup MUST have exact Steam sales history
  // in SPREAD_AI, MAX_NET_PROFIT, and SAFE_HAVEN (prevents phantom-ask overestimation like Vice MW!).
  if (!strictRare) return true;
  if (isRareItem(u.item) && u.buyUsd >= 200 && u.leg1ProfitPct > 25 && !u.steamPrice.hasExactHist) return false;
  return true;
}

function minEntryUnitUsd() {
  // Budget-invariant floor (guarantees strict monotonicity across $5..$10,000 while filtering sub-$0.10 dust)
  return 0.10;
}

function applyUserFilterConstraints(baseConstraints, filters = {}) {
  const out = { ...baseConstraints };
  const maxQty = Math.max(0, Number(filters.maxQty) || 0);
  if (maxQty > 0) {
    out.maxTotalQ1 = out.maxTotalQ1 ? Math.min(out.maxTotalQ1, maxQty) : maxQty;
    out.maxUnitsPerItem = out.maxUnitsPerItem ? Math.min(out.maxUnitsPerItem, maxQty) : maxQty;
  }
  if (filters.splitMode) {
    const buyCount = Math.max(0, Number(filters.buyCount) || 0);
    const sellCount = Math.max(0, Number(filters.sellCount) || 0);
    if (buyCount > 0) {
      out.maxK1 = buyCount;
      out.maxCombinedK1 = buyCount;
    }
    if (sellCount > 0) {
      out.maxK2 = sellCount;
      out.maxCombinedK2 = sellCount;
    }
    if (buyCount === 1 && sellCount === 1) {
      out.maxSubBaskets = 1;
    }
  }
  return out;
}

function speedGuardEntry(u, minSpeed) {
  if (minSpeed === 'ULTRA') {
    return u.cap1.demand.daily >= 6 && u.quality.liquidityQuality >= 58;
  }
  return true;
}

function speedGuardExit(u, minSpeed) {
  if (minSpeed === 'ULTRA') {
    return u.cap2.demand.daily >= 4 && u.quality.liquidityQuality >= 55;
  }
  return true;
}

/**
 * Fast preliminary estimate (<150ms) computing SPREAD_AI immediately
 * while the full 12-profile deep suite runs asynchronously.
 */
export function quickEstimateV14(items, opts = {}, capitalUsd = 200, filters = {}) {
  const t0 = Date.now();
  const cleanOnly = filters.cleanOnly !== false;
  const verifiedOnly = Boolean(filters.verifiedOnly);
  const minSpeed = filters.minSpeed || 'FAST';
  const now = filters.now || Date.now();
  const minBuy = minEntryUnitUsd(capitalUsd);
  const stdUniverse =
    filters.precomputed?.stdUniverse ||
    prepareV14Universe(items, { ...opts, targetSellDays: 5, priceMode: 'realistic' }, now);
  const verGuard = (u) => !verifiedOnly || (u.steamPrice.hasExactHist && u.steamPrice.hasUsableAsk);
  const verExitGuard = (u) => !verifiedOnly || (u.exitCashPrice.hasCashHist && u.steamPrice.hasUsableAsk);
  const minLiq = minSpeed === 'MODERATE' ? 38 : 50;

  const recommended = optimizePortfolioV14(
    stdUniverse,
    capitalUsd,
    opts,
    applyUserFilterConstraints(
      {
        profileId: 'SPREAD_AI',
        objective: 'balanced',
        fastMode: true,
        maxSubBaskets: 2,
        skipRiskSuite: true,
        entryFilter: (u) =>
          isCleanBase(u, cleanOnly) &&
          entryRareVerifiedOk(u, true) &&
          speedGuardEntry(u, minSpeed) &&
          u.buyUsd >= minBuy &&
          verGuard(u) &&
          !u.quality.isManipulated &&
          u.quality.manipulationRisk <= 34 &&
          u.quality.liquidityQuality >= minLiq &&
          u.leg1ProfitPct >= 8 &&
          u.leg1ProfitPct <= 48 &&
          u.cap1.qty > 0,
        exitFilter: (u) =>
          verExitGuard(u) &&
          speedGuardExit(u, minSpeed) &&
          baseExitOk(u, capitalUsd, capitalUsd >= 500 ? 19.5 : 16.5, minSpeed === 'MODERATE' ? 42 : 52) &&
          u.quality.manipulationRisk <= 28
      },
      filters
    )
  );

  return {
    budgetUsd: capitalUsd,
    computedMs: Date.now() - t0,
    universeSize: stdUniverse.length,
    recommended
  };
}

/**
 * Computes all 12 distinct V14 strategy profiles for a given budget & live catalog.
 * Shares a single O(N) universe precomputation (or reuses cached universes from Worker)
 * so all 12 profiles complete in ~120-350ms on subsequent budget/filter updates!
 */
export function runV14StrategySuite(items, opts = {}, capitalUsd = 200, filters = {}) {
  const t0 = Date.now();
  const cleanOnly = filters.cleanOnly !== false;
  const verifiedOnly = Boolean(filters.verifiedOnly);
  const minSpeed = filters.minSpeed || 'FAST';
  const now = filters.now || Date.now();
  const minBuy = minEntryUnitUsd(capitalUsd);
  const regCands = Array.isArray(filters.regressionCandidates) ? filters.regressionCandidates : [];

  const stdUniverse =
    filters.precomputed?.stdUniverse ||
    prepareV14Universe(items, { ...opts, targetSellDays: 5, priceMode: 'realistic' }, now);
  const fastUniverse =
    filters.precomputed?.fastUniverse ||
    prepareV14Universe(items, { ...opts, targetSellDays: 2, priceMode: 'fast' }, now);
  const patientUniverse =
    filters.precomputed?.patientUniverse ||
    prepareV14Universe(items, { ...opts, targetSellDays: 10, priceMode: 'patient' }, now);

  const verGuard = (u) => !verifiedOnly || (u.steamPrice.hasExactHist && u.steamPrice.hasUsableAsk);
  const verExitGuard = (u) => !verifiedOnly || (u.exitCashPrice.hasCashHist && u.steamPrice.hasUsableAsk);
  const stdMinLiq = minSpeed === 'MODERATE' ? 38 : 50;
  const maxProfitMinLiq = minSpeed === 'MODERATE' ? 32 : 42;
  const exitMinLiq = minSpeed === 'MODERATE' ? 42 : 52;

  const results = [];
  const runOne = (meta, uni, constraints, extraSeeds = []) => {
    const merged = applyUserFilterConstraints(constraints, filters);
    const baseEntry = merged.entryFilter;
    const baseExit = merged.exitFilter;
    if (minSpeed === 'ULTRA' && meta.id !== 'PATIENT_HIGH_PROFIT' && meta.id !== 'OPPORTUNITY_HUNTER') {
      merged.entryFilter = (u) => baseEntry(u) && speedGuardEntry(u, minSpeed);
      merged.exitFilter = (u) => baseExit(u) && speedGuardExit(u, minSpeed);
    }
    const plan = optimizePortfolioV14(uni, capitalUsd, opts, {
      ...merged,
      regressionCandidates: [...regCands, ...extraSeeds].filter(Boolean),
      profileId: meta.id
    });
    results.push({ ...meta, plan, unavailableReason: plan ? null : constraints.emptyReason || null });
    return plan;
  };

  // 1. SPREAD AI — Balanced risk/speed/profit/reliability
  // Unlocks deeper liquid exits (<=19.5% loss at $500+, <=16.5% below) ONLY when Knapsack DP proves net cash gain > idle cash!
  const spreadAiPlan = runOne(V14_PROFILES[0], stdUniverse, {
    objective: 'balanced',
    entryFilter: (u) =>
      isCleanBase(u, cleanOnly) &&
      entryRareVerifiedOk(u, true) &&
      u.buyUsd >= minBuy &&
      verGuard(u) &&
      !u.quality.isManipulated &&
      u.quality.manipulationRisk <= 34 &&
      u.quality.liquidityQuality >= stdMinLiq &&
      u.leg1ProfitPct >= 8 &&
      u.leg1ProfitPct <= 48 &&
      u.cap1.qty > 0,
    exitFilter: (u) => verExitGuard(u) && baseExitOk(u, capitalUsd, capitalUsd >= 500 ? 19.5 : 16.5, exitMinLiq) && u.quality.manipulationRisk <= 28
  });

  // 2. MAX NET PROFIT — Maximum executable net cash dollars across full budget (strictly dominates SPREAD_AI!)
  runOne(V14_PROFILES[1], stdUniverse, {
    objective: 'profit',
    entryFilter: (u) =>
      isCleanBase(u, cleanOnly) &&
      entryRareVerifiedOk(u, true) &&
      u.buyUsd >= minBuy &&
      verGuard(u) &&
      !u.quality.isManipulated &&
      u.quality.manipulationRisk <= 42 &&
      u.quality.liquidityQuality >= maxProfitMinLiq &&
      u.leg1ProfitPct >= 6 &&
      u.leg1ProfitPct <= 55 &&
      u.cap1.qty > 0,
    exitFilter: (u) => verExitGuard(u) && baseExitOk(u, capitalUsd, capitalUsd >= 500 ? 21.5 : 18.0, minSpeed === 'MODERATE' ? 38 : 45)
  }, [spreadAiPlan]);

  // 3. HIGH YIELD — Maximum ROI % per deployed dollar
  runOne(V14_PROFILES[2], stdUniverse, {
    objective: 'roi_deployed',
    fastMode: true,
    maxSubBaskets: 2,
    entryFilter: (u) =>
      isCleanBase(u, cleanOnly) &&
      entryRareVerifiedOk(u, true) &&
      u.buyUsd >= minBuy &&
      verGuard(u) &&
      !u.quality.isManipulated &&
      u.quality.manipulationRisk <= 38 &&
      u.quality.liquidityQuality >= 45 &&
      u.leg1ProfitPct >= 14 &&
      u.leg1ProfitPct <= 55 &&
      u.cap1.qty > 0,
    exitFilter: (u) => verExitGuard(u) && baseExitOk(u, capitalUsd, 13.5, 48)
  });

  // 4. SAFE HAVEN — Strict blue-chip liquidity, stability, verified preference
  runOne(V14_PROFILES[3], stdUniverse, {
    objective: 'balanced',
    fastMode: true,
    entryFilter: (u) =>
      isCleanBase(u, true) &&
      u.buyUsd >= minBuy &&
      !isRareItem(u.item) &&
      u.quality.liquidityQuality >= 68 &&
      u.quality.priceStability >= 70 &&
      u.quality.volumeStability >= 65 &&
      u.quality.manipulationRisk <= 20 &&
      u.leg1ProfitPct >= 5 &&
      u.leg1ProfitPct <= 35 &&
      (u.steamPrice.hasExactHist || u.quality.dataReliability >= 55) &&
      u.cap1.qty > 0,
    exitFilter: (u) =>
      !isRareItem(u.item) &&
      baseExitOk(u, capitalUsd, 14, 65) &&
      u.quality.priceStability >= 70 &&
      u.quality.manipulationRisk <= 18
  });

  // 5. FAST CASH — Fastest realistic cycle time (targetSellDays = 2, fast clearing price)
  runOne(V14_PROFILES[4], fastUniverse, {
    objective: 'daily_roi',
    fastMode: true,
    entryFilter: (u) =>
      isCleanBase(u, cleanOnly) &&
      u.buyUsd >= minBuy &&
      verGuard(u) &&
      !isRareItem(u.item) &&
      !u.quality.isManipulated &&
      u.quality.liquidityQuality >= 62 &&
      u.cap1.demand.daily >= 8 &&
      u.leg1ProfitPct >= 5 &&
      u.leg1ProfitPct <= 45 &&
      u.cap1.qty > 0,
    exitFilter: (u) =>
      verExitGuard(u) &&
      !isRareItem(u.item) &&
      baseExitOk(u, capitalUsd, 15, 60) &&
      u.cap2.demand.daily >= 5
  });

  // 6. CASE ARBITRAGE — Pure CS2 cases on Leg 1
  runOne(V14_PROFILES[5], stdUniverse, {
    objective: 'profit',
    fastMode: true,
    entryFilter: (u) =>
      u.item.c === 'Case' &&
      verGuard(u) &&
      !u.quality.isManipulated &&
      u.quality.liquidityQuality >= 55 &&
      u.leg1ProfitPct >= 5 &&
      u.cap1.qty > 0,
    exitFilter: (u) => verExitGuard(u) && baseExitOk(u, capitalUsd, 16, 48)
  });

  // 7. CASE -> SKIN — Cases on Leg 1, Blue-Chip Play Skins (Rifles/Pistols, higher unit price for fewer trades) on Leg 2
  runOne(V14_PROFILES[6], stdUniverse, {
    objective: 'profit',
    fastMode: true,
    entryFilter: (u) =>
      u.item.c === 'Case' &&
      verGuard(u) &&
      !u.quality.isManipulated &&
      u.leg1ProfitPct >= 5 &&
      u.cap1.qty > 0,
    exitFilter: (u) =>
      ['Rifles', 'Pistols'].includes(u.item.c) &&
      u.steamBuyUsd >= (capitalUsd >= 300 ? 15 : capitalUsd >= 75 ? 6 : 2) &&
      verExitGuard(u) &&
      baseExitOk(u, capitalUsd, 15.5, 52)
  });

  // 8. SKIN -> CASE — Reverse route: Play Skins/Knives on Leg 1, Cases/Capsules on Leg 2
  runOne(V14_PROFILES[7], stdUniverse, {
    objective: 'profit',
    fastMode: true,
    entryFilter: (u) =>
      !isFungibleCommodity(u.item) &&
      isCleanBase(u, cleanOnly) &&
      entryRareVerifiedOk(u, true) &&
      verGuard(u) &&
      !u.quality.isManipulated &&
      u.leg1ProfitPct >= 10 &&
      u.cap1.qty > 0,
    exitFilter: (u) =>
      isFungibleCommodity(u.item) &&
      verExitGuard(u) &&
      !u.quality.isManipulated &&
      u.leg2LossPct <= 24 &&
      u.cap2.qty > 0,
    emptyReason: 'Cases currently carry wider Steam-to-CSFloat discounts than skins, making Skin → Case unprofitable right now.'
  });

  // 9. PATIENT HIGH PROFIT — Accepts 18-28d cycle, includes liquid knives/gloves & patient clearing price
  runOne(V14_PROFILES[8], patientUniverse, {
    objective: 'profit',
    fastMode: true,
    entryFilter: (u) =>
      isCleanBase(u, cleanOnly) &&
      u.buyUsd >= minBuy &&
      verGuard(u) &&
      u.quality.manipulationRisk <= 48 &&
      u.quality.liquidityQuality >= 30 &&
      u.leg1ProfitPct >= 10 &&
      u.leg1ProfitPct <= 60 &&
      u.cap1.qty > 0,
    exitFilter: (u) => verExitGuard(u) && baseExitOk(u, capitalUsd, 18, 35)
  });

  // 10. LOW FRICTION — Maximum 8 entry units & 8 exit units
  runOne(V14_PROFILES[9], stdUniverse, {
    objective: 'profit',
    fastMode: true,
    maxK1: 3,
    maxK2: 3,
    maxTotalQ1: 8,
    maxTotalQ2: 8,
    maxSubBaskets: 1,
    entryFilter: (u) =>
      isCleanBase(u, cleanOnly) &&
      entryRareVerifiedOk(u, true) &&
      u.buyUsd >= minBuy &&
      verGuard(u) &&
      !u.quality.isManipulated &&
      u.quality.liquidityQuality >= 42 &&
      u.leg1ProfitPct >= 6 &&
      u.leg1ProfitPct <= 52 &&
      u.cap1.qty > 0,
    exitFilter: (u) => verExitGuard(u) && baseExitOk(u, capitalUsd, capitalUsd >= 500 ? 21.5 : 18, 45)
  });

  // 11. OPPORTUNITY HUNTER — Wider alpha spreads, transparently flagged as Needs Manual Verification
  runOne(V14_PROFILES[10], patientUniverse, {
    objective: 'profit',
    fastMode: true,
    entryFilter: (u) =>
      !u.item.st &&
      !u.item.sv &&
      u.buyUsd >= minBuy &&
      u.quality.manipulationRisk <= 62 &&
      u.leg1ProfitPct >= 20 &&
      u.leg1ProfitPct <= 75 &&
      u.cap1.qty > 0 &&
      (u.item.q >= 8 || opts.marketplace === 'YOUPIN'),
    exitFilter: (u) => baseExitOk(u, capitalUsd, 16, 38)
  });

  // 12. DYNAMIC MULTI-BASKET — Multi-item disjoint diversification across independent orderbooks
  runOne(V14_PROFILES[11], stdUniverse, {
    objective: 'profit',
    fastMode: true,
    maxK1: Math.min(6, capitalUsd >= 1500 ? 6 : 4),
    maxK2: Math.min(8, capitalUsd >= 1500 ? 8 : 5),
    maxCombinedK1: capitalUsd >= 3000 ? 10 : capitalUsd >= 1500 ? 8 : 5,
    maxCombinedK2: capitalUsd >= 3000 ? 10 : capitalUsd >= 1500 ? 9 : 6,
    maxSubBaskets: capitalUsd >= 3000 ? 6 : capitalUsd >= 1500 ? 5 : 3,
    entryFilter: (u) =>
      isCleanBase(u, cleanOnly) &&
      entryRareVerifiedOk(u, true) &&
      u.buyUsd >= minBuy &&
      verGuard(u) &&
      !u.quality.isManipulated &&
      u.quality.manipulationRisk <= 40 &&
      u.quality.liquidityQuality >= 45 &&
      u.leg1ProfitPct >= 8 &&
      u.leg1ProfitPct <= 52 &&
      u.cap1.qty > 0,
    exitFilter: (u) => verExitGuard(u) && baseExitOk(u, capitalUsd, capitalUsd >= 500 ? 21.5 : 18, 45)
  });

  // Ensure profile 11 explicitly marks verification caution
  const hunter = results.find((r) => r.id === 'OPPORTUNITY_HUNTER');
  if (hunter?.plan) {
    hunter.plan.requiresManualVerification = true;
  }

  return {
    budgetUsd: capitalUsd,
    computedMs: Date.now() - t0,
    universeSize: stdUniverse.length,
    profiles: results,
    recommended: results.find((r) => r.id === 'SPREAD_AI')?.plan || results.find((r) => r.plan)?.plan || null,
    maxProfit: results.find((r) => r.id === 'MAX_NET_PROFIT')?.plan || null
  };
}

export const CASHOUT_PROFILES = [
  {
    id: 'CASHOUT_AI',
    tagEn: 'SPREAD AI · BALANCED',
    tagTr: 'SPREAD AI · EN DENGELİ',
    tagCls: 'pill-mint',
    titleEn: 'Optimal Balance of Low Loss %, Speed & Liquidity',
    titleTr: 'En Düşük Kayıp %, Hız ve Likidite Dengesi'
  },
  {
    id: 'CASHOUT_MAX_CASH',
    tagEn: 'MAX CASH RETURN',
    tagTr: 'MAKSİMUM NET NAKİT',
    tagCls: 'pill-gold',
    titleEn: 'Highest Net Real Cash Returned from Your Steam Balance',
    titleTr: 'Steam Bakiyenden En Yüksek Net Nakit Dönüşü'
  },
  {
    id: 'CASHOUT_SINGLE',
    tagEn: 'SINGLE SKIN EXIT',
    tagTr: 'TEK ÜRÜNLE ÇIKIŞ',
    tagCls: 'pill-ice',
    titleEn: 'Cleanest 1-Skin Cashout with Minimal Confirmations',
    titleTr: 'Tek Çeşit Likit Skinle En Sade Nakit Çıkışı'
  },
  {
    id: 'CASHOUT_FAST',
    tagEn: 'FASTEST TIER-A',
    tagTr: 'EN HIZLI SATIŞ (TİER A)',
    tagCls: 'pill-mint',
    titleEn: 'Highest 24h/7d Sales Turnover for Rapid Liquidation',
    titleTr: 'En Hızlı Satılan Yüksek Hacimli Skinler'
  },
  {
    id: 'CASHOUT_INSTANT_BID',
    tagEn: 'INSTANT BUY-ORDER',
    tagTr: 'ANINDA SAT · BUY-ORDER',
    tagCls: 'pill-gold',
    titleEn: 'Ranked by Instant Buy-Order Bids (Zero Wait After 7D Hold)',
    titleTr: '7G Hold Sonrası Beklemeden Anında Alım Emrine Satış'
  }
];

/**
 * Shared Direct Steam-to-Cash Optimizer Suite (V14.3 Single Source of Truth!).
 * Reuses the EXACT same prepareV14Universe(), baseExitOk(), solveExactExitKnapsack(),
 * and buildSteamCashoutPlan() used by Leg 2 of the 2-Leg Trade Desk!
 * Any backend Leg-2 pricing/liquidity/knapsack improvement automatically upgrades this too.
 */
export function runSteamCashoutSuiteV14(items, opts = {}, steamBalanceUsd = 100, filters = {}) {
  const t0 = Date.now();
  const walletUsd = Math.max(0, Number(steamBalanceUsd) || 0);
  const walletCents = Math.round(walletUsd * 100);
  if (walletCents < 100) {
    return { steamBalanceUsd: walletUsd, computedMs: 0, universeSize: 0, profiles: [], recommended: null };
  }

  const cleanOnly = filters.cleanOnly !== false;
  const verifiedOnly = Boolean(filters.verifiedOnly);
  const minSpeed = filters.minSpeed || 'FAST';
  const maxQty = Math.max(0, Number(filters.maxQty) || 0);
  const exitCountReq = Math.max(0, Math.min(10, Math.floor(Number(filters.sellCount) || 0)));
  const now = filters.now || Date.now();

  const stdUniverse =
    filters.precomputed?.stdUniverse ||
    prepareV14Universe(items, { ...opts, useBuyOrderForLeg2: false, targetSellDays: 5, priceMode: 'realistic' }, now);
  const fastUniverse =
    filters.precomputed?.fastUniverse ||
    prepareV14Universe(items, { ...opts, useBuyOrderForLeg2: false, targetSellDays: 2, priceMode: 'fast' }, now);
  const bidUniverse =
    filters.precomputed?.bidUniverse ||
    prepareV14Universe(items, { ...opts, useBuyOrderForLeg2: true, targetSellDays: 5, priceMode: 'realistic' }, now);

  const verExitGuard = (u) => !verifiedOnly || (u.exitCashPrice.hasCashHist && u.steamPrice.hasUsableAsk);
  const cleanGuard = (u) => (!cleanOnly ? true : !u.item.st && !u.item.sv && !u.item.isGem && !u.item.phPrem);
  const speedGuard = (u) => (minSpeed === 'ULTRA' ? u.cap2.demand.daily >= 4 && u.quality.liquidityQuality >= 55 : true);
  const baseMinLiq = minSpeed === 'MODERATE' ? 38 : 48;

  const solveOne = (meta, uni, { maxLoss = 16, minLiq = baseMinLiq, maxK2 = 5, useBuyOrder = false, extraFilter = null } = {}) => {
    const effMaxK2 = exitCountReq > 0 && meta.id !== 'CASHOUT_SINGLE' ? exitCountReq : maxK2;
    const pool = uni.filter(
      (u) =>
        cleanGuard(u) &&
        verExitGuard(u) &&
        speedGuard(u) &&
        baseExitOk(u, walletUsd, maxLoss, minLiq) &&
        (!extraFilter || extraFilter(u))
    );
    const knap = solveExactExitKnapsack(
      pool,
      walletCents,
      new Set(),
      { ...opts, useBuyOrderForLeg2: useBuyOrder },
      {
        maxK2: effMaxK2,
        maxTotalQ2: maxQty > 0 ? maxQty : undefined,
        maxUnitsPerItem: maxQty > 0 ? maxQty : undefined
      }
    );
    const plan = knap ? buildSteamCashoutPlan(knap.picks, walletUsd, { ...opts, useBuyOrderForLeg2: useBuyOrder }, { profileId: meta.id }) : null;
    return { ...meta, plan };
  };

  const defaultK2 = walletUsd >= 1000 ? 6 : walletUsd >= 250 ? 4 : 3;

  const profiles = [
    solveOne(CASHOUT_PROFILES[0], stdUniverse, {
      maxLoss: 14.5,
      minLiq: Math.max(baseMinLiq, 52),
      maxK2: Math.min(defaultK2, 4),
      extraFilter: (u) => u.quality.manipulationRisk <= 28
    }),
    solveOne(CASHOUT_PROFILES[1], stdUniverse, {
      maxLoss: 18,
      minLiq: Math.min(baseMinLiq, 42),
      maxK2: Math.min(8, defaultK2 + 2)
    }),
    solveOne(CASHOUT_PROFILES[2], stdUniverse, {
      maxLoss: 16.5,
      minLiq: baseMinLiq,
      maxK2: 1
    }),
    solveOne(CASHOUT_PROFILES[3], fastUniverse, {
      maxLoss: 16,
      minLiq: 60,
      maxK2: Math.min(defaultK2, 4),
      extraFilter: (u) => !isRareItem(u.item) && u.cap2.demand.daily >= 5
    }),
    solveOne(CASHOUT_PROFILES[4], bidUniverse, {
      maxLoss: 24,
      minLiq: Math.min(baseMinLiq, 42),
      maxK2: Math.min(defaultK2, 4),
      useBuyOrder: true,
      extraFilter: (u) => u.exitCashPrice.bidUsd > 0
    })
  ];

  return {
    steamBalanceUsd: walletUsd,
    computedMs: Date.now() - t0,
    universeSize: stdUniverse.length,
    profiles,
    recommended: profiles[0]?.plan || profiles.find((p) => p.plan)?.plan || null
  };
}

/**
 * Cross-Market Route Scanner (Section 1):
 * Compares CSFloat <-> Steam, Youpin898 <-> Steam, CSFloat -> Steam -> Youpin898, and Youpin898 -> Steam -> CSFloat!
 */
export function scanAlternativeMarketRoutes(items, baseOpts = {}, capitalUsd = 300, now = Date.now(), precomputedRouteUniverses = null) {
  const routes = [
    { id: 'CF_TO_CF', labelEn: 'CSFloat → Steam → CSFloat', labelTr: 'CSFloat → Steam → CSFloat', marketplace: 'CSFLOAT', exitMarketplace: 'CSFLOAT', buyFeePct: 0, sellFeePct: 2.0 },
    { id: 'YP_TO_YP', labelEn: 'Youpin898 → Steam → Youpin898', labelTr: 'Youpin898 → Steam → Youpin898', marketplace: 'YOUPIN', exitMarketplace: 'YOUPIN', buyFeePct: 0, sellFeePct: 1.0 },
    { id: 'CF_TO_YP', labelEn: 'CSFloat → Steam → Youpin898', labelTr: 'CSFloat → Steam → Youpin898', marketplace: 'CSFLOAT', exitMarketplace: 'YOUPIN', buyFeePct: 0, sellFeePct: 1.0 },
    { id: 'YP_TO_CF', labelEn: 'Youpin898 → Steam → CSFloat', labelTr: 'Youpin898 → Steam → CSFloat', marketplace: 'YOUPIN', exitMarketplace: 'CSFLOAT', buyFeePct: 0, sellFeePct: 2.0 }
  ];

  return routes.map((r) => {
    const rOpts = {
      ...baseOpts,
      marketplace: r.marketplace,
      exitMarketplace: r.exitMarketplace,
      buyFeePct: r.buyFeePct,
      sellFeePct: r.sellFeePct
    };
    const uni =
      precomputedRouteUniverses?.[r.id] ||
      prepareV14Universe(items, { ...rOpts, targetSellDays: 5, priceMode: 'realistic' }, now);
    const minBuy = minEntryUnitUsd(capitalUsd);
    const plan = optimizePortfolioV14(uni, capitalUsd, rOpts, {
      profileId: r.id,
      objective: 'profit',
      fastMode: true,
      skipRiskSuite: true,
      entryFilter: (u) =>
        !u.item.st &&
        !u.item.sv &&
        entryRareVerifiedOk(u, true) &&
        u.buyUsd >= minBuy &&
        !u.quality.isManipulated &&
        u.quality.manipulationRisk <= 38 &&
        u.quality.liquidityQuality >= 45 &&
        u.leg1ProfitPct >= 6 &&
        u.leg1ProfitPct <= 55 &&
        u.cap1.qty > 0,
      exitFilter: (u) => baseExitOk(u, capitalUsd, 16, 45)
    });
    return {
      ...r,
      profitUsd: plan?.cashOnlyProfitUsd ?? 0,
      roiPct: plan?.cashOnlyRoiPct ?? 0,
      deployedUsd: plan?.entryCostUsd ?? 0,
      days: plan ? `${plan.minDays}–${plan.maxDays}d` : '—',
      plan
    };
  }).sort((a, b) => b.profitUsd - a.profitUsd);
}
