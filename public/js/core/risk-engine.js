/**
 * SPREAD V14.0 — Professional Multi-Scenario Risk, Stress Test & Dynamic Re-Optimization Engine
 *
 * Fixes V13's phantom cliff-loss bug (e.g. reporting -$1,562 loss on a +$240 plan when
 * remaining Steam wallet was valued at $0.00!) while remaining strictly honest & conservative.
 *
 * Key Guarantees:
 *  1. Separates Realized Cash Outcome, Unrealized Market Impact, Remaining Steam Wallet,
 *     Unsold Inventory Value, Estimated Liquidation Value, Total Portfolio Value, and Net Economic Outcome.
 *  2. Dynamically re-optimizes Leg 2 exits under stress when a Steam wallet dip prevents
 *     buying the originally planned expensive skin (falls back to liquid lower-priced skins!).
 *  3. Evaluates 10 explicit named stress scenarios separately + correlated Student-t Monte Carlo (500 trials).
 *  4. Never double-deducts slippage on top of buy-order liquidation.
 */

import { calcExactValveSteamFee, calcNetSellUsd, calcNetSteamUsd } from './math-engine.js';
import { computeSlippagePct, isFungibleCommodity } from './liquidity-capacity.js';

const toCents = (usd) => Math.round((Number(usd) || 0) * 100);
const floorCents = (usd) => Math.floor((Number(usd) || 0) * 100 + 1e-8);
const ceilCents = (usd) => Math.ceil((Number(usd) || 0) * 100 - 1e-8);
const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const bookKey = (item) => (item?.mhn || item?.n || '').trim().toLowerCase();

export const STRESS_SCENARIOS = [
  {
    id: 'NORMAL',
    labelEn: 'Normal Market',
    labelTr: 'Normal Piyasa',
    l1SteamShift: 0,
    l2AskShift: 0,
    l2CashShift: 0,
    entrySlipMult: 1,
    turnoverMult: 1,
    extraDelayDays: 0,
    useBuyOrderExit: false
  },
  {
    id: 'MILD_DIP',
    labelEn: 'Mild Price Dip (-3%/-2%)',
    labelTr: 'Hafif Fiyat Düşüşü (-%3/-%2)',
    l1SteamShift: -0.03,
    l2AskShift: 0.015,
    l2CashShift: -0.02,
    entrySlipMult: 1.1,
    turnoverMult: 0.9,
    extraDelayDays: 1,
    useBuyOrderExit: false
  },
  {
    id: 'MODERATE_DIP',
    labelEn: 'Moderate Price Drop (-6%/-5%)',
    labelTr: 'Orta Fiyat Düşüşü (-%6/-%5)',
    l1SteamShift: -0.06,
    l2AskShift: 0.03,
    l2CashShift: -0.05,
    entrySlipMult: 1.25,
    turnoverMult: 0.75,
    extraDelayDays: 2,
    useBuyOrderExit: false
  },
  {
    id: 'SEVERE_CRASH',
    labelEn: 'Severe Market Crash (-12%/-10%)',
    labelTr: 'Sert Piyasa Çöküşü (-%12/-%10)',
    l1SteamShift: -0.12,
    l2AskShift: 0.05,
    l2CashShift: -0.10,
    entrySlipMult: 1.4,
    turnoverMult: 0.55,
    extraDelayDays: 5,
    useBuyOrderExit: false
  },
  {
    id: 'LIQUIDITY_CRUNCH',
    labelEn: 'Liquidity Crunch (-50% Volume)',
    labelTr: 'Likidite Düşüşü (-%50 Hacim)',
    l1SteamShift: -0.04,
    l2AskShift: 0.02,
    l2CashShift: -0.04,
    entrySlipMult: 1.3,
    turnoverMult: 0.5,
    extraDelayDays: 6,
    useBuyOrderExit: false
  },
  {
    id: 'EXTENDED_WAIT',
    labelEn: 'Extended Sell Delay (+10d)',
    labelTr: 'Satış Süresinin Uzaması (+10g)',
    l1SteamShift: -0.035,
    l2AskShift: 0.015,
    l2CashShift: -0.03,
    entrySlipMult: 1.0,
    turnoverMult: 0.65,
    extraDelayDays: 10,
    useBuyOrderExit: false
  },
  {
    id: 'ORDERBOOK_SHIFT',
    labelEn: 'Orderbook Shift (+4% Buy / +4% Ask)',
    labelTr: 'Emir Defteri Kayması (+%4 Alış / +%4 İlan)',
    l1SteamShift: -0.02,
    l2AskShift: 0.04,
    l2CashShift: -0.02,
    entrySlipMult: 2.0,
    turnoverMult: 0.85,
    extraDelayDays: 2,
    useBuyOrderExit: false
  },
  {
    id: 'LEG2_ASK_SPIKE',
    labelEn: 'Step 2 Steam Price Spike (+8%)',
    labelTr: '2. Adım Steam Fiyat Artışı (+%8)',
    l1SteamShift: 0,
    l2AskShift: 0.08,
    l2CashShift: 0,
    entrySlipMult: 1.0,
    turnoverMult: 0.9,
    extraDelayDays: 1,
    useBuyOrderExit: false
  },
  {
    id: 'CSFLOAT_EXIT_DROP',
    labelEn: 'Cashout Price Drop (-7% / Buy-Order)',
    labelTr: 'Nakit Satış Düşüşü (-%7 / Buy-Order)',
    l1SteamShift: 0,
    l2AskShift: 0,
    l2CashShift: -0.07,
    entrySlipMult: 1.0,
    turnoverMult: 0.9,
    extraDelayDays: 0,
    useBuyOrderExit: true
  },
  {
    id: 'COMPOUND_TAIL',
    labelEn: 'Compound Adverse Shock (All Legs)',
    labelTr: 'Çoklu Olumsuz Şok (Tüm Ayaklar)',
    l1SteamShift: -0.07,
    l2AskShift: 0.04,
    l2CashShift: -0.06,
    entrySlipMult: 1.5,
    turnoverMult: 0.6,
    extraDelayDays: 5,
    useBuyOrderExit: false
  }
];

/**
 * Simulates ONE explicit stress scenario with Dynamic Leg-2 Re-Optimization
 * and complete separation of cash, Steam wallet, and liquidation value.
 */
export function simulateStressScenario(plan, scenario, fallbackExitPool = [], opts = {}) {
  const {
    marketplace = 'CSFLOAT',
    sellFeePct = 2.0,
    withdrawFeePct = 0,
    steamFeeMode = 'EXACT_VALVE',
    steamCustomFeePct = 13.04,
    useBuyOrderForLeg2 = false
  } = opts;

  const capitalCents = toCents(plan.capitalUsd);
  const entryLines = plan.leg1Lines || [];
  const exitLines = plan.leg2Lines || [];

  // 1. Leg 1 Entry Cost (under entry slippage shift) + Stressed Steam Proceeds
  let entrySpentCents = 0;
  let entrySlipCents = 0;
  let steamWalletCents = 0;
  let unsoldInventoryValueCents = 0;
  let unsoldLiquidationCents = 0;
  const usedKeys = new Set();

  for (const line of entryLines) {
    const qty = Math.max(0, Math.floor(Number(line.qty) || 0));
    if (!qty) continue;
    usedKeys.add(bookKey(line.item));
    const unitEffBuyCents = toCents(line.unitEffBuyUsd);
    const spent = qty * unitEffBuyCents;
    const baseSlip = toCents(line.slippageUsd || 0);
    const slip = Math.round(baseSlip * (scenario.entrySlipMult || 1));
    entrySpentCents += spent;
    entrySlipCents += slip;

    // Under severe liquidity crunch, check if entry qty exceeds shrunk weekly absorption
    const daily = Math.max(0.1, Number(line.dailyPace) || 1);
    const stressedMaxSellable = scenario.turnoverMult < 0.6
      ? Math.max(1, Math.floor(daily * scenario.turnoverMult * 14))
      : qty;
    const soldQty = Math.min(qty, stressedMaxSellable);
    const unsoldQty = qty - soldQty;

    // Uncertainty-aware price shock: unverified items take a slightly larger haircut (-2% extra)
    const unverifiedExtra = line.steamPrice?.hasExactHist || line.item?.stHist ? 0 : (scenario.l1SteamShift < 0 ? -0.02 : 0);
    const stressedSteamPriceUsd = Math.max(
      0.03,
      (Number(line.unitSteamUsd) || 0) * (1 + scenario.l1SteamShift + unverifiedExtra)
    );
    const netUnitSteamCents = floorCents(calcNetSteamUsd(stressedSteamPriceUsd, steamFeeMode, steamCustomFeePct));
    steamWalletCents += soldQty * netUnitSteamCents;

    if (unsoldQty > 0) {
      // Unsold items still have real cash value (marked down conservatively by 8% + sell fee)
      const markUsd = (Number(line.unitBuyUsd) || 0) * (1 + scenario.l2CashShift);
      unsoldInventoryValueCents += unsoldQty * floorCents(markUsd);
      unsoldLiquidationCents += unsoldQty * floorCents(calcNetSellUsd(markUsd * 0.94, sellFeePct, withdrawFeePct));
    }
  }

  const totalEntryCostCents = entrySpentCents + entrySlipCents;
  const idleCashCents = Math.max(0, capitalCents - totalEntryCostCents);

  // 2. Execute Planned Leg 2 Exits at Stressed Prices
  let walletRemaining = steamWalletCents;
  let exitCashCents = 0;
  let exitUnits = 0;
  let reoptimizedUnits = 0;
  let reoptimizedNames = [];
  let weightedStressM2Num = 0;
  let weightedStressM2Den = 0;

  const evalStressedExit = (item, unitSteamUsd, unitSellUsd, bidUsd, maxQty) => {
    const askCents = Math.max(3, ceilCents(unitSteamUsd * (1 + scenario.l2AskShift)));
    let grossCashUsd = unitSellUsd * (1 + scenario.l2CashShift);
    const forceBid = useBuyOrderForLeg2 || scenario.useBuyOrderExit;
    if (forceBid && bidUsd > 0) {
      grossCashUsd = Math.min(grossCashUsd, bidUsd * (1 + Math.min(0, scenario.l2CashShift * 0.4)));
    }
    const netCashPerUnitCents = Math.max(0, floorCents(calcNetSellUsd(grossCashUsd, sellFeePct, withdrawFeePct)));
    const slipPct = forceBid ? 0 : computeSlippagePct(item, maxQty, 2, false);
    const effNetPerUnitCents = Math.max(0, Math.floor(netCashPerUnitCents * (1 - slipPct / 100)));
    return { askCents, effNetPerUnitCents, m2: askCents > 0 ? effNetPerUnitCents / askCents : 0 };
  };

  // Sort planned exits by stressed M2 descending so best conversion gets Steam priority
  const plannedEvaluated = exitLines
    .filter((l) => l.qty > 0 && l.unitSteamUsd > 0)
    .map((l) => {
      const bid = marketplace === 'YOUPIN' ? Number(l.item?.ypo) || 0 : Number(l.item?.cfo) || 0;
      const ev = evalStressedExit(l.item, l.unitSteamUsd, l.unitSellUsd, bid, l.qty);
      return { line: l, ...ev };
    })
    .sort((a, b) => b.m2 - a.m2);

  for (const row of plannedEvaluated) {
    if (row.effNetPerUnitCents <= 0 || walletRemaining < row.askCents) continue;
    const capQty = Math.max(1, Math.floor(row.line.qty * Math.max(0.5, scenario.turnoverMult)));
    const buyQty = Math.min(capQty, Math.floor(walletRemaining / row.askCents));
    if (buyQty <= 0) continue;
    usedKeys.add(bookKey(row.line.item));
    walletRemaining -= buyQty * row.askCents;
    exitCashCents += buyQty * row.effNetPerUnitCents;
    exitUnits += buyQty;
    weightedStressM2Num += buyQty * row.effNetPerUnitCents;
    weightedStressM2Den += buyQty * row.askCents;
  }

  // 3. DYNAMIC LEG-2 RE-OPTIMIZATION:
  // If stressed Steam wallet couldn't afford an expensive planned skin (leaving walletRemaining >= $3),
  // automatically route remaining Steam balance through liquid lower-priced alternatives from exitPool!
  if (walletRemaining >= 300 && Array.isArray(fallbackExitPool) && fallbackExitPool.length > 0) {
    const alts = [];
    for (const cand of fallbackExitPool) {
      const item = cand.item || cand;
      const k = bookKey(item);
      if (usedKeys.has(k)) continue;
      const uSteam = Number(cand.steamBuyUsd ?? cand.m?.steamUsd ?? item.s) || 0;
      const uSell = Number(cand.cashSellUsd ?? cand.m?.marketSellUsd ?? (marketplace === 'YOUPIN' ? item.yp : item.cf)) || 0;
      if (!(uSteam > 0 && uSell > 0)) continue;
      const askEstCents = ceilCents(uSteam * (1 + scenario.l2AskShift));
      if (askEstCents > walletRemaining) continue;
      const maxQ = Math.max(1, Math.min(20, Math.floor((cand.cap2?.qty ?? cand.capacity?.qty ?? 4) * scenario.turnoverMult)));
      const bid = marketplace === 'YOUPIN' ? Number(item.ypo) || 0 : Number(item.cfo) || 0;
      const ev = evalStressedExit(item, uSteam, uSell, bid, Math.min(maxQ, Math.floor(walletRemaining / askEstCents)));
      if (ev.m2 >= 0.65) {
        alts.push({ item, k, maxQ, ...ev });
      }
    }
    alts.sort((a, b) => b.m2 - a.m2);

    for (const alt of alts) {
      if (walletRemaining < 300) break;
      const take = Math.min(alt.maxQ, Math.floor(walletRemaining / alt.askCents));
      if (take <= 0) continue;
      usedKeys.add(alt.k);
      walletRemaining -= take * alt.askCents;
      exitCashCents += take * alt.effNetPerUnitCents;
      exitUnits += take;
      reoptimizedUnits += take;
      reoptimizedNames.push(`${take}x ${alt.item.n}`);
      weightedStressM2Num += take * alt.effNetPerUnitCents;
      weightedStressM2Den += take * alt.askCents;
      if (reoptimizedNames.length >= 6) break;
    }
  }

  // 4. Separate Realized Cash vs Residual Steam Liquidation Value (NEVER treat Steam balance as $0!)
  const realizedCashCents = idleCashCents + exitCashCents;
  const realizedCashProfitCents = realizedCashCents - capitalCents;

  // Conservative liquidation rate for tiny residual Steam cents (typically 78%-86% via liquid play skins)
  const fallbackM2 = weightedStressM2Den > 0
    ? Math.max(0.70, Math.min(0.86, weightedStressM2Num / weightedStressM2Den))
    : Math.max(0.70, 0.82 * (1 + scenario.l2CashShift));
  const steamLiquidationCents = Math.floor(walletRemaining * fallbackM2);

  const totalPortfolioCents = realizedCashCents + steamLiquidationCents + unsoldLiquidationCents;
  const netPortfolioOutcomeCents = totalPortfolioCents - capitalCents;
  const unrealizedLossCents = Math.min(0, netPortfolioOutcomeCents - realizedCashProfitCents);

  const baseDays = Number(plan.maxDays) || 15;
  const extraWait = Math.round(
    (scenario.extraDelayDays || 0) +
    (scenario.turnoverMult < 1 ? Math.min(12, Math.ceil((1 / Math.max(0.25, scenario.turnoverMult) - 1) * 3)) : 0)
  );

  return {
    id: scenario.id,
    labelEn: scenario.labelEn,
    labelTr: scenario.labelTr,
    realizedCashUsd: round2(realizedCashCents / 100),
    realizedCashProfitUsd: round2(realizedCashProfitCents / 100),
    realizedCashRoiPct: plan.capitalUsd > 0 ? round2((realizedCashProfitCents / capitalCents) * 100) : 0,
    remainingSteamWalletUsd: round2(walletRemaining / 100),
    unsoldInventoryValueUsd: round2(unsoldInventoryValueCents / 100),
    estimatedLiquidationValueUsd: round2((steamLiquidationCents + unsoldLiquidationCents) / 100),
    totalPortfolioValueUsd: round2(totalPortfolioCents / 100),
    netPortfolioOutcomeUsd: round2(netPortfolioOutcomeCents / 100),
    netPortfolioRoiPct: plan.capitalUsd > 0 ? round2((netPortfolioOutcomeCents / capitalCents) * 100) : 0,
    unrealizedMarketImpactUsd: round2(unrealizedLossCents / 100),
    exitUnits,
    reoptimizedUnits,
    reoptimizedNames,
    estimatedDays: baseDays + extraWait
  };
}

function selectCompactFallbackExits(fallbackExitPool = []) {
  if (!Array.isArray(fallbackExitPool) || fallbackExitPool.length <= 60) return fallbackExitPool;
  const small = [];
  const mid = [];
  const large = [];
  for (const cand of fallbackExitPool) {
    const p = Number(cand.steamBuyUsd ?? cand.m?.steamUsd ?? cand.s) || 0;
    const score = Number(cand.m2) || 0;
    if (p <= 0 || score < 0.7) continue;
    if (p < 15) small.push(cand);
    else if (p < 80) mid.push(cand);
    else large.push(cand);
  }
  const byM2 = (a, b) => (Number(b.m2) || 0) - (Number(a.m2) || 0);
  small.sort(byM2);
  mid.sort(byM2);
  large.sort(byM2);
  return [...small.slice(0, 22), ...mid.slice(0, 22), ...large.slice(0, 16)];
}

/**
 * Runs ALL 10 Stress Scenarios + Calibrated 500-Trial Correlated Student-t Monte Carlo!
 */
export function evaluateV14RiskSuite(plan, fallbackExitPool = [], opts = {}) {
  const compactFallback = selectCompactFallbackExits(fallbackExitPool);
  const scenarios = {};
  const scenarioList = [];
  for (const sc of STRESS_SCENARIOS) {
    const res = simulateStressScenario(plan, sc, compactFallback, opts);
    scenarios[sc.id] = res;
    scenarioList.push(res);
  }

  // Correlated Fat-Tail Monte Carlo (500 deterministic trials, Student-t df=5)
  const cap = Math.max(1, Number(plan.capitalUsd) || 100);
  const exposure = Math.min(cap, Math.max(1, Number(plan.entryCostUsd) || cap));
  const baseProfit = Number(plan.cashOnlyProfitUsd) || 0;

  // Estimate item-calibrated 7d volatilities from actual historical sigma or category baseline
  const legSigma = (lines) => {
    if (!lines?.length) return 3.8;
    const totalW = lines.reduce((s, l) => s + (l.spentUsd || l.steamCostUsd || 1), 0) || 1;
    const wItems = lines.map((l) => {
      const histDaily = Number(l.item?.stSigmaDaily || l.item?.cfSigmaDaily || 0);
      const base7d = histDaily > 0
        ? Math.min(14, Math.max(1.8, histDaily * Math.sqrt(7)))
        : isFungibleCommodity(l.item) ? 3.2 : (l.item?.c === 'Knives' || l.item?.c === 'Gloves') ? 4.4 : 3.0;
      const qPen = (l.quality?.manipulationRisk || 0) >= 35 ? 1.5 : 0;
      return { w: (l.spentUsd || l.steamCostUsd || 1) / totalW, s: base7d + qPen, cat: l.item?.c || 'Skin' };
    });
    let variance = 0;
    for (let i = 0; i < wItems.length; i++) {
      variance += (wItems[i].w * wItems[i].s) ** 2;
      for (let j = i + 1; j < wItems.length; j++) {
        const rho = wItems[i].cat === wItems[j].cat ? 0.55 : 0.35;
        variance += 2 * rho * wItems[i].w * wItems[j].w * wItems[i].s * wItems[j].s;
      }
    }
    return Math.sqrt(Math.max(1.5, variance));
  };

  const sig1 = legSigma(plan.leg1Lines);
  const sig2 = legSigma(plan.leg2Lines);
  const sigma14dPct = round2(Math.sqrt(sig1 * sig1 + sig2 * sig2));

  // Seeded Mulberry32 PRNG for deterministic, flicker-free UI & tests
  let seed = (Math.round(exposure * 100) ^ Math.round(sig1 * 1000) ^ (Math.round(sig2 * 1000) << 7) ^ 0x517cc1b7) >>> 0;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const randN = () => Math.sqrt(-2 * Math.log(Math.max(1e-7, rand()))) * Math.cos(2 * Math.PI * rand());
  // Student-t with df=5 for genuine CS2 fat-tail shocks (Valve updates, Major sales)
  const randT5 = () => {
    const z = randN();
    let chi2 = 0;
    for (let k = 0; k < 5; k++) {
      const g = randN();
      chi2 += g * g;
    }
    return z / Math.sqrt(chi2 / 5) * 0.7746; // normalized to unit variance
  };

  const trials = 500;
  const rhoCross = 0.45;
  const sqrtComp = Math.sqrt(1 - rhoCross * rhoCross);
  const outcomes = new Array(trials);
  let wins = 0;
  let sumProfit = 0;

  // Drift from Buff163 alignment & trend
  let driftPct = 0;
  const w1Total = (plan.leg1Lines || []).reduce((s, l) => s + (l.spentUsd || 1), 0) || 1;
  for (const l of plan.leg1Lines || []) {
    const w = (l.spentUsd || 1) / w1Total;
    if (l.quality?.trendStatus === 'FALLING') driftPct -= 1.8 * w;
    if (l.m?.isBelowBuff) driftPct += 1.2 * w;
    if (l.m?.isOverBuff) driftPct -= 2.0 * w;
  }

  for (let i = 0; i < trials; i++) {
    const t1 = randT5();
    const t2 = rhoCross * t1 + sqrtComp * randT5();
    const shockPct = driftPct + t1 * sig1 * (t1 < 0 ? 1.08 : 0.94) + t2 * sig2 * (t2 < 0 ? 1.06 : 0.94);
    const simOutcome = Math.max(-exposure * 0.65, baseProfit + (exposure * shockPct) / 100);
    outcomes[i] = simOutcome;
    sumProfit += simOutcome;
    if (simOutcome > 0) wins++;
  }

  outcomes.sort((a, b) => a - b);
  const evProfitUsd = round2(sumProfit / trials);
  const evRoiPct = round2((evProfitUsd / cap) * 100);
  const popPct = Math.round((wins / trials) * 1000) / 10;
  const tailN = Math.max(1, Math.floor(trials * 0.05));
  const cvar5Usd = round2(outcomes.slice(0, tailN).reduce((a, b) => a + b, 0) / tailN);
  const p10Usd = round2(outcomes[Math.floor(trials * 0.10)]);
  const p50Usd = round2(outcomes[Math.floor(trials * 0.50)]);
  const p90Usd = round2(outcomes[Math.floor(trials * 0.90)]);

  // Risk Grade derived from empirical stress resilience + PoP + data reliability
  const modOutcome = scenarios.MODERATE_DIP.netPortfolioOutcomeUsd;
  const compoundOutcome = scenarios.COMPOUND_TAIL.netPortfolioOutcomeUsd;
  let riskGrade = 'B';
  let riskCls = 'pill-gold';
  if (popPct >= 94 && modOutcome >= 0 && compoundOutcome >= -cap * 0.04 && (plan.avgReliability || 0) >= 65) {
    riskGrade = 'A+';
    riskCls = 'pill-mint';
  } else if (popPct >= 88 && modOutcome >= -cap * 0.02) {
    riskGrade = 'A';
    riskCls = 'pill-mint';
  } else if (popPct >= 78 && modOutcome >= -cap * 0.06) {
    riskGrade = 'B+';
    riskCls = 'pill-ice';
  } else if (popPct < 62 || compoundOutcome < -cap * 0.18) {
    riskGrade = 'C';
    riskCls = 'pill-amber';
  }

  return {
    scenarios,
    scenarioList,
    moderateStressUsd: modOutcome,
    severeStressUsd: scenarios.SEVERE_CRASH.netPortfolioOutcomeUsd,
    compoundStressUsd: compoundOutcome,
    monteCarlo: {
      trials,
      sigma14dPct,
      popPct,
      evProfitUsd,
      evRoiPct,
      cvar5Usd,
      p10Usd,
      p50Usd,
      p90Usd,
      driftPct: round2(driftPct)
    },
    riskGrade,
    riskCls
  };
}
