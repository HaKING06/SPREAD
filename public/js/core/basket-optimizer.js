import { DIVERSIFIED_BUDGET_USD, MAX_ENTRY_PRODUCTS, MAX_EXIT_PRODUCTS, getSaleCapacity, isRareTradeItem } from './sale-capacity.js';
import { evaluateExecutionStress, hasCurrentSteamAsk } from './execution-stress.js';
// Quantities are whole units. Cash ranking excludes unspent Steam funds.
// Candidate selection is bounded for interactive use, not an exhaustive search.
const bookKey = (item) => (item.mhn || item.n).trim().toLowerCase();
const cents = (value) => Math.round(value * 100) / 100;

import { isTr } from './i18n.js';
import {
  cashResult, slipCost,
  calcEffectiveBuyUsd,
  calcExactValveSteamFee,
  calcNetSellUsd,
  calcNetSteamUsd,
  computeLoopMetrics,
  computeVelocityProfile,
  estimateExecutionReality,
  evaluateItemMetrics,
  getCapitalTierInfo
} from './math-engine.js';

const bi = (en, tr) => (isTr() ? tr : en);

/**
 * High-precision Standard Normal CDF (Abramowitz & Stegun 7.1.26, error < 7.5e-8)
 */
export function normalCdf(z) {
  if (!Number.isFinite(z)) return 0.5;
  if (z < -8) return 0;
  if (z > 8) return 1;
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const poly =
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t);
  const erf = 1 - poly * Math.exp(-x * x);
  return 0.5 * (1 + sign * erf);
}

/**
 * Estimates realistic 7-day trade-hold price volatility (sigma7d %) from 24h/7d/30d/90d history
 */
export function computeItemVolatility7d(item, metrics = null) {
  if (!item) return 4.5;
  const s = Number(item.s) || 0;
  const s7 = Number(item.s7) || s;
  const s30 = Number(item.s30) || s7;
  const s90 = Number(item.s90) || s30;

  const d7 = s7 > 0 ? Math.min(0.24, Math.abs(s - s7) / s7) : 0;
  const d30 = s30 > 0 ? Math.min(0.22, (Math.abs(s7 - s30) / s30) * 0.55) : 0;
  const d90 = s90 > 0 ? Math.min(0.18, (Math.abs(s30 - s90) / s90) * 0.35) : 0;
  const histVolPct = Math.max(d7, d30, d90) * 100;

  let basePct = 2.8;
  if (item.c === 'Knives' || item.c === 'Gloves') basePct = 4.1;
  else if (item.c === 'Case') basePct = 3.5;
  else if (item.c === 'Capsule') basePct = 5.0;

  const vel = metrics?.velocity || computeVelocityProfile(item);
  let addons = 0;
  if (vel.isPatternSensitive) addons += 1.5;
  if (metrics?.trendStatus === 'FALLING') addons += 2.2;
  if (vel.tier === 'C' || vel.tier === 'D') addons += 1.4;

  const sigma = basePct * 0.45 + histVolPct * 0.55 + addons;
  return Math.round(Math.max(2.4, Math.min(18.0, sigma)) * 100) / 100;
}

/**
 * Diversified 2-Leg Portfolio Volatility (CS2 intra-market correlation rho = 0.35)
 * + Probability of Profit (PoP %) + 10th-Percentile Downside Stress Case
 */
export function computePortfolioRisk(leg1Weights, leg2Weights, expectedRoiPct, capitalUsd = 200) {
  const RHO = 0.35;
  const calcLegSigma = (entries) => {
    if (!entries || entries.length === 0) return 4.5;
    let sumW = 0;
    for (const e of entries) sumW += Math.max(0, e.weight || 0);
    if (sumW <= 0) return 4.5;
    const norm = entries.map((e) => ({ w: Math.max(0, e.weight || 0) / sumW, s: e.sigma || 4.0 }));
    let variance = 0;
    for (let i = 0; i < norm.length; i++) {
      variance += norm[i].w * norm[i].w * norm[i].s * norm[i].s;
      for (let j = i + 1; j < norm.length; j++) {
        variance += 2 * RHO * norm[i].w * norm[j].w * norm[i].s * norm[j].s;
      }
    }
    return Math.sqrt(Math.max(0.5, variance));
  };

  const sigma1 = calcLegSigma(leg1Weights);
  const sigma2 = calcLegSigma(leg2Weights);
  const sigma14dPct = Math.round(Math.sqrt(sigma1 * sigma1 + sigma2 * sigma2) * 100) / 100;
  const z = expectedRoiPct / Math.max(1.5, sigma14dPct);
  const popPct = Math.round(Math.min(99.9, Math.max(5.0, normalCdf(z) * 100)) * 10) / 10;
  const downside10RoiPct = Math.round((expectedRoiPct - 1.28 * sigma14dPct) * 100) / 100;
  const downside10ProfitUsd = Math.round(((capitalUsd * downside10RoiPct) / 100) * 100) / 100;

  return {
    sigma1Pct: Math.round(sigma1 * 100) / 100,
    sigma2Pct: Math.round(sigma2 * 100) / 100,
    sigma14dPct,
    popPct,
    downside10RoiPct,
    downside10ProfitUsd
  };
}

/**
 * Quick risk summary for any single pair (used on standard SPREAD Agent card too!)
 */
export function computeSinglePairRisk(pair, capitalUsd) {
  const s1 = computeItemVolatility7d(pair.leg1.item, pair.leg1.m);
  const s2 = computeItemVolatility7d(pair.leg2.item, pair.leg2.m);
  return computePortfolioRisk(
    [{ weight: 1, sigma: s1 }],
    [{ weight: 1, sigma: s2 }],
    pair.slippageAdjRoi ?? pair.c1.netRoiPct,
    capitalUsd
  );
}

function estimateLeg1FillDays(item, vel, qty, capacity = getSaleCapacity(item, 'CSFLOAT', 1)) {
  if (qty <= 0) return 0;
  const pace = capacity.daily;
  const fill = Math.min(60, Math.max(0, Math.ceil(qty / Math.max(0.1, Math.min(vel.estDailySales, pace) * 0.85)) - 1));
  return Math.max(vel.extraSellDays, fill);
}

function estimateLeg2FillDays(item, vel, qty, useBuyOrder = false, marketplace = 'CSFLOAT', capacity = getSaleCapacity(item, marketplace, 2)) {
  if (useBuyOrder || qty <= 0) return 0;
  const queueEff =
    vel.turnover30Pct > 0 && vel.turnover30Pct < 15 && (Number(item?.q) || 0) >= 250
      ? 0.6
      : vel.turnover30Pct > 0 && vel.turnover30Pct < 22 && (Number(item?.q) || 0) >= 250
        ? 0.78
        : 0.95;
  const pace = capacity.daily;
  const fill = Math.min(60, Math.max(0, Math.ceil(qty / Math.max(0.1, Math.min(vel.estDailySales, pace) * queueEff)) - 1));
  return Math.max(vel.extraSellDays, fill);
}

function calcSlipPct(qty, depth, coeff) {
  if (qty <= 1) return 0;
  return Math.min(4.5, coeff * Math.sqrt(qty / Math.max(15, depth || 30)));
}

function buildLeg1Line(cand, qty, opts) {
  const spentUsd = qty * cand.m.effBuy;
  const netSteamUsd = qty * cand.m.netSteam;
  const slipPct = calcSlipPct(qty, cand.qty, 1.8);
  const slippageUsd = spentUsd * (slipPct / 100);
  const saleCapacity = cand.capacity || getSaleCapacity(cand.item, opts.marketplace, 1);
  const fillDays = estimateLeg1FillDays(cand.item, cand.vel, qty, saleCapacity);
  const sigma7d = computeItemVolatility7d(cand.item, cand.m);
  const dailyPace = Math.max(0.1, saleCapacity.daily);
  const daysOfVol = Math.round((qty / dailyPace) * 10) / 10;
  return {
    item: cand.item,
    m: cand.m,
    vel: cand.vel,
    qty,
    unitBuyUsd: cand.m.marketBuyUsd,
    unitEffBuyUsd: cand.m.effBuy,
    unitSteamUsd: cand.m.steamSellUsd || cand.m.steamUsd,
    unitNetSteamUsd: cand.m.netSteam,
    spentUsd,
    netSteamUsd,
    slipPct: Math.round(slipPct * 100) / 100,
    slippageUsd,
    fillDays,
    daysOfVol,
    saleCapacity,
    dailyPace: Math.round(dailyPace * 10) / 10,
    sigma7d
  };
}

function buildLeg2Line(cand, qty, opts) {
  const steamCostUsd = qty * cand.m.steamUsd;
  const cashReturnUsd = qty * cand.m.netSell;
  const slipPct = opts.useBuyOrderForLeg2 ? 0 : calcSlipPct(qty, cand.qty, 1.5);
  const slippageUsd = cashReturnUsd * (slipPct / 100);
  const instSell = cand.m.cashBidUsd || 0;
  const instNetUnit = calcNetSellUsd(instSell, opts.sellFeePct, opts.withdrawFeePct);
  const instantCashUsd = qty * instNetUnit;
  const saleCapacity = cand.capacity || getSaleCapacity(cand.item, opts.marketplace, 2);
  const fillDays = estimateLeg2FillDays(cand.item, cand.vel, qty, opts.useBuyOrderForLeg2, opts.marketplace, saleCapacity);
  const sigma7d = computeItemVolatility7d(cand.item, cand.m);
  const dailyPace = Math.max(0.1, saleCapacity.daily);
  const daysOfVol = Math.round((qty / dailyPace) * 10) / 10;
  return {
    item: cand.item,
    m: cand.m,
    vel: cand.vel,
    qty,
    unitSteamUsd: cand.m.steamUsd,
    unitSellUsd: cand.m.marketSellUsd,
    unitNetSellUsd: cand.m.netSell,
    unitInstantSellUsd: instSell,
    unitInstantNetUsd: instNetUnit,
    steamCostUsd,
    cashReturnUsd,
    instantCashUsd,
    slipPct: Math.round(slipPct * 100) / 100,
    slippageUsd,
    fillDays,
    daysOfVol,
    saleCapacity,
    dailyPace: Math.round(dailyPace * 10) / 10,
    sigma7d
  };
}

function scoreLeg1Basket(lines, cap) {
  if (!lines || lines.length === 0) return -Infinity;
  let totalSpent = 0;
  let totalNetSteam = 0;
  let totalSlip = 0;
  let maxFill = 0;
  let buffBonusSum = 0;
  let steamZeroPenSum = 0;
  for (const l of lines) {
    totalSpent += l.spentUsd;
    totalNetSteam += l.netSteamUsd;
    totalSlip += l.slippageUsd;
    if (l.fillDays > maxFill) maxFill = l.fillDays;
    const w = l.spentUsd / Math.max(1, cap);
    if (l.m.isBelowBuff) buffBonusSum += 3.2 * w;
    if (l.m.isOverBuff) buffBonusSum -= 4.0 * w;
    if (l.m.trendStatus === 'FALLING') buffBonusSum -= 5.0 * w;
    if (l.item?.stHist) {
      if ((Number(l.item.st7) || 0) <= 4 && (l.vel?.steamBidAskPct || 0) < 94) {
        steamZeroPenSum += ((Number(l.item.st7) || 0) <= 2 ? 10.5 : 8.5) * w;
      } else if (Number(l.item.st24) === 0 && (Number(l.item.st7) || 0) < 10) {
        steamZeroPenSum += 3.5 * w;
      }
      if ((l.m?.askOverSalePct || 0) >= 6) {
        steamZeroPenSum += Math.min(6, (l.m.askOverSalePct - 4) * 0.7) * w;
      }
    } else if (l.item?.st24Checked && Number(l.item.st24) === 0 && (l.vel?.steamBidAskPct || 0) < 92) {
      steamZeroPenSum += 8.0 * w;
    }
  }
  const idleCash = Math.max(0, cap - totalSpent);
  // Estimate steam-to-cash value with ~0.90 conservative M2 proxy for comparing Leg 1 baskets
  const estCashVal = idleCash + (totalNetSteam - totalSlip) * 0.9;
  const estRoi = ((estCashVal - cap) / Math.max(1, cap)) * 100;
  const timeAdj = estRoi * (14 / Math.max(14, 14 + maxFill));
  const deployBonus = (totalSpent / Math.max(1, cap)) * 3.5;
  const sigma1 = computePortfolioRisk(
    lines.map((l) => ({ weight: l.spentUsd, sigma: l.sigma7d })),
    [{ weight: 1, sigma: 3.0 }],
    estRoi,
    cap
  ).sigma1Pct;
  return timeAdj * 1.45 + deployBonus + buffBonusSum - steamZeroPenSum - sigma1 * 0.45 - Math.max(0, maxFill - 3) * 1.1;
}

function maxSafeQtyL1(cand, cap, effectiveMaxQ1, isCSFloat) {
  if (!(cand.m.effBuy > 0)) return 0;
  const byBudget = Math.floor(cap / cand.m.effBuy);
  const byBook = isCSFloat && cand.qty > 0 ? Math.min(cand.qty, Math.max(1, Math.floor(cand.qty * 0.48))) : effectiveMaxQ1;
  const byVel = (cand.capacity || getSaleCapacity(cand.item, isCSFloat ? 'CSFLOAT' : 'YOUPIN', 1)).qty;
  let qty = Math.max(0, Math.min(byBudget, byBook, byVel, effectiveMaxQ1));
  while (qty > 0 && qty * cand.m.effBuy * (1 + calcSlipPct(qty, cand.qty, 1.8) / 100) > cap) qty--;
  return qty;
}

function candidateSubsets(pool, count, requiredName = null) {
  const required = requiredName ? pool.find(({ item }) => item.n === requiredName) : null;
  const rest = pool.filter((candidate) => candidate !== required);
  const slots = count - Number(Boolean(required));
  const subsets = new Map();
  const add = (rows) => {
    if (rows.length !== slots) return;
    const selected = required ? [required, ...rows] : rows;
    const key = selected.map(({ item }) => item.n).sort().join('\n');
    subsets.set(key, selected);
  };
  for (let start = 0; start <= Math.min(8, rest.length - slots); start++) add(rest.slice(start, start + slots));
  const base = rest.slice(0, slots);
  for (let slot = 0; slot < slots; slot++) {
    for (const replacement of rest.slice(slots, slots + 3)) {
      add(base.map((candidate, index) => index === slot ? replacement : candidate));
    }
  }
  return subsets.values();
}

function allocateEntrySubset(subset, cap, opts, maxQty, totalQtyLimit = Infinity, allowPartial = false) {
  const isCSFloat = opts.marketplace !== 'YOUPIN';
  const counts = subset.map(() => 0);
  const limits = subset.map((c) => maxSafeQtyL1(c, cap, maxQty, isCSFloat));
  const cost = (index, qty) => {
    const c = subset[index];
    return qty * c.m.effBuy * (1 + calcSlipPct(qty, c.qty, 1.8) / 100);
  };
  let used = 0;
  let total = 0;
  for (let i = 0; i < subset.length; i++) {
    if (limits[i] > 0 && total < totalQtyLimit && used + cost(i, 1) <= cap) {
      counts[i] = 1;
      used += cost(i, 1);
      total++;
    } else if (!allowPartial) return null;
  }
  while (total < totalQtyLimit) {
    let best = -1;
    let bestScore = -Infinity;
    for (let i = 0; i < subset.length; i++) {
      const c = subset[i];
      const next = counts[i] + 1;
      if (next > limits[i]) continue;
      const delta = cost(i, next) - cost(i, counts[i]);
      if (used + delta > cap) continue;
      const share = cost(i, next) / cap;
      const shareLimit = Math.max(1 / subset.length, 0.25) + 0.12;
      if (subset.length > 1 && counts[i] && share > shareLimit) continue;
      const concentrationCost = isRareTradeItem(c.item) ? 90 : 55;
      const score = c.m.leg1ProfitPct - share * concentrationCost - (next / Math.max(1, limits[i])) * 12;
      if (score > bestScore) {
        best = i;
        bestScore = score;
      }
    }
    if (best < 0) break;
    used += cost(best, counts[best] + 1) - cost(best, counts[best]);
    counts[best]++;
    total++;
  }
  return subset.map((cand, i) => ({ cand, qty: counts[i] }));
}

// Grouped knapsack for mid-sized wallets. Keep the best candidate per spend
// band and product count. Bands prune the search, never round an actual order.
function entryFrontier(pool, budget, opts, maxQty, counts, totalLimit, conversion) {
  const slots = Math.max(...counts);
  const bins = 128;
  const states = Array.from({length: slots+1}, () => new Array(bins+1));
  states[0][0] = { spent:0, score:0, units:0 };
  const groups = new Map();
  for (const c of pool) {
    if (c.m.m1 * conversion <= 1) continue;
    const limit = Math.min(totalLimit, maxSafeQtyL1(c, budget, maxQty, opts.marketplace !== 'YOUPIN'));
    if (!limit) continue;
    const lots = [];
    let lastBand = -1;
    for (let qty = 1; qty <= limit; qty++) {
      const gross = qty * c.m.effBuy;
      const cost = gross + slipCost(gross, qty, c.qty, 1.8);
      const score = qty * c.m.netSteam * conversion - cost;
      if (score <= 0) continue;
      const band = Math.floor(cost * bins / budget);
      if (band === lastBand && qty > 2 && lots.length > 1) {
        if (lots.at(-1).score >= score) continue;
        lots.pop();
      }
      lots.push({c,qty,cost,score});
      lastBand = band;
    }
    if (!lots.length) continue;
    const key = bookKey(c.item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(...lots);
  }
  for (const lots of groups.values()) {
    for (let k = slots; k >= 1; k--) {
      for (const prev of states[k-1]) {
        if (!prev) continue;
        for (const lot of lots) {
          const spent = prev.spent + lot.cost;
          if (spent > budget || prev.units + lot.qty > totalLimit) continue;
          const band = Math.floor(spent * bins / budget);
          const score = prev.score + lot.score;
          if (states[k][band]?.score >= score) continue;
          states[k][band] = {prev,lot,spent,score,units:prev.units+lot.qty};
        }
      }
    }
  }
  const result = new Map();
  for (const k of counts) {
    const leaders = states[k].filter(Boolean).sort((a,b) => b.score - a.score).slice(0, 2);
    result.set(k,leaders.map(state => {
      const lines = [];
      for (let p = state; p.lot; p = p.prev) lines.push(buildLeg1Line(p.lot.c,p.lot.qty,opts));
      return lines.sort((a,b) => b.spentUsd-a.spentUsd);
    }));
  }
  return result;
}

function solveLeg1TopForCount(cands, cap, k, opts, effectiveMaxQ1, topN = 3, requiredName = null, totalQtyLimit = Infinity) {
  const isCSFloat = opts.marketplace !== 'YOUPIN';
  const top = cands.slice(0, cap >= DIVERSIFIED_BUDGET_USD ? 24 : 14);
  if (top.length < k) return [];

  const bestByKey = new Map();

  const tryLines = (rawPairs) => {
    const valid = rawPairs.filter((x) => x.qty > 0);
    if (new Set(valid.map(x => bookKey(x.cand.item))).size !== valid.length) return;
    if (valid.length !== k || (requiredName && !valid.some(({ cand }) => cand.item.n === requiredName))) return;
    if (valid.reduce((sum, { qty }) => sum + qty, 0) > totalQtyLimit) return;
    let spent = 0;
    for (const x of valid) spent += x.qty * x.cand.m.effBuy;
    if (spent > cap) return;
    const lines = valid.map((x) => buildLeg1Line(x.cand, x.qty, opts));
    if (spent + lines.reduce((sum, line) => sum + line.slippageUsd, 0) > cap) return;
    const sc = scoreLeg1Basket(lines, cap);
    const key = lines
      .map((l) => l.item.n)
      .sort()
      .join('|');
    const prev = bestByKey.get(key);
    if (!prev || sc > prev.score) {
      bestByKey.set(key, { lines, score: sc });
    }
  };

  if (cap >= DIVERSIFIED_BUDGET_USD || k > 3) {
    for (const subset of candidateSubsets(top, k, requiredName)) {
      const allocation = allocateEntrySubset(subset, cap, opts, effectiveMaxQ1, totalQtyLimit);
      if (allocation) tryLines(allocation);
    }
  } else if (k === 1) {
    for (const c of top) {
      const q = maxSafeQtyL1(c, cap, effectiveMaxQ1, isCSFloat);
      if (q > 0) tryLines([{ cand: c, qty: q }]);
    }
  } else if (k === 2) {
    const splits = [
      [1.0, 1.0],   // Knapsack remainder: fill A first, then deploy idle cash into B!
      [0.65, 0.35], // Core + secondary diversification
      [0.5, 0.5]    // Equal risk split
    ];
    for (let i = 0; i < top.length; i++) {
      for (let j = i + 1; j < top.length; j++) {
        const a = top[i];
        const b = top[j];
        for (const [wa, wb] of splits) {
          // Order A -> B
          const capA = wa === 1.0 ? cap : cap * wa;
          let qA = maxSafeQtyL1(a, capA, effectiveMaxQ1, isCSFloat);
          if (wa === 1.0 && qA > 0 && cap - qA * a.m.effBuy < b.m.effBuy && qA > 1) {
            qA -= 1;
          }
          if (qA > 0) {
            const rem = cap - qA * a.m.effBuy;
            const qB = maxSafeQtyL1(b, rem, effectiveMaxQ1, isCSFloat);
            if (qB > 0) tryLines([{ cand: a, qty: qA }, { cand: b, qty: qB }]);
          }
          // Order B -> A for Knapsack
          if (wa === 1.0) {
            let qB2 = maxSafeQtyL1(b, cap, effectiveMaxQ1, isCSFloat);
            if (qB2 > 0 && cap - qB2 * b.m.effBuy < a.m.effBuy && qB2 > 1) qB2 -= 1;
            if (qB2 > 0) {
              const rem2 = cap - qB2 * b.m.effBuy;
              const qA2 = maxSafeQtyL1(a, rem2, effectiveMaxQ1, isCSFloat);
              if (qA2 > 0) tryLines([{ cand: b, qty: qB2 }, { cand: a, qty: qA2 }]);
            }
          }
        }
      }
    }
  } else {
    // k === 3
    const top3 = top.slice(0, 10);
    const splits3 = [
      [1.0, 1.0, 1.0],   // Knapsack cascade
      [0.5, 0.3, 0.2],   // Tiered core-satellite
      [0.34, 0.33, 0.33] // Equal diversification
    ];
    for (let i = 0; i < top3.length; i++) {
      for (let j = i + 1; j < top3.length; j++) {
        for (let m = j + 1; m < top3.length; m++) {
          const triad = [top3[i], top3[j], top3[m]];
          for (const sp of splits3) {
            let rem = cap;
            const picks = [];
            for (let idx = 0; idx < 3; idx++) {
              const c = triad[idx];
              const minFutureCost = triad.slice(idx + 1).reduce((acc, x) => acc + x.m.effBuy, 0);
              const targetBudget = sp[0] === 1.0 ? Math.max(0, rem - minFutureCost) : Math.min(rem - minFutureCost, cap * sp[idx]);
              const q = maxSafeQtyL1(c, targetBudget, effectiveMaxQ1, isCSFloat);
              if (q <= 0) break;
              picks.push({ cand: c, qty: q });
              rem -= q * c.m.effBuy;
            }
            if (picks.length === 3) {
              for (const p of picks) {
                const extraCap = Math.max(0, Math.min(maxSafeQtyL1(p.cand, rem, effectiveMaxQ1 - p.qty, isCSFloat),
                  maxSafeQtyL1(p.cand, cap, effectiveMaxQ1, isCSFloat) - p.qty));
                if (extraCap > 0) {
                  p.qty += extraCap;
                  rem -= extraCap * p.cand.m.effBuy;
                }
              }
              tryLines(picks);
            }
          }
        }
      }
    }
  }

  const ranked = [...bestByKey.values()].sort((a,b) => b.score - a.score);
  const shortlist = new Set(ranked.slice(0, topN));
  // Keep dollar leaders even when a smaller allocation has a higher percentage.
  // Conversion assumptions only select candidates. Final ranking uses real exits.
  if (topN >= 4) {
    for (const conversion of [0.82, 0.91]) {
      let highest = -Infinity, leader;
      for (const candidate of ranked) {
        const value = candidate.lines.reduce((sum, line) =>
          sum + line.netSteamUsd * conversion - line.spentUsd - line.slippageUsd, 0);
        if (value > highest) { highest = value; leader = candidate; }
      }
      if (leader) shortlist.add(leader);
    }
  }
  return [...shortlist].map(x => x.lines);
}

/**
 * Marginal-Utility Integer Allocator for Leg 2 Parallel Cashout Basket:
 * Distributes Steam Wallet across subset `subset` unit-by-unit to balance:
 *   - Net Cash Return (72% Ask + 28% Instant Buy-Order Floor)
 *   - Concave Square-Root Market Impact (Almgren-Chriss)
 *   - Parallel Queue Clearing Time (keeps max(fillDays) minimized across all books!)
 *   - Concentration Guard (avoids dumping 95% into 1 skin when splitting across 2-4 skins)
 */
// Charge the rounded-up average across visible orders. Smaller fills can
// only cost less. Never extrapolate beyond the last captured price level.
export function depthExit(candidate, maxLoss) {
  const {item,m,capacity} = candidate;
  if (!hasCurrentSteamAsk(item) || !Array.isArray(item.stAskLevels) || item.stAskLevels.length < 2) return candidate;
  let total = 0, units = 0, previous = Math.round(item.stSellOrd * 100);
  for (const [price,count] of item.stAskLevels) {
    if (!Number.isSafeInteger(price) || !Number.isSafeInteger(count) || count < 1 ||
        price < previous || (!units && price !== previous) || price > item.stSellOrd * 108) break;
    const added = Math.min(count,capacity.qty-units);
    if (added <= 0) break;
    const average = Math.ceil((total + price * added)/(units+added))/100;
    if ((1-m.netSell/average)*100 > maxLoss) break;
    total += price*added;
    units += added;
    previous = price;
  }
  if (units <= item.stSellCnt) return candidate;
  const steamUsd = Math.ceil(total/units)/100;
  const m2 = m.netSell / steamUsd;
  return {...candidate, item:{...item,stSellCnt:units},m:{...m,steamUsd,m2,leg2LossPct:(1-m2)*100}};
}

function exitLimit(c, capacity, wallet, capital, isCSFloat) {
  return Math.max(0, Math.min(
    Math.floor((wallet + 1e-8) / Math.max(0.01, c.m.steamUsd)),
    isCSFloat && c.qty > 0 ? Math.max(6, Math.floor(c.qty * 0.55)) : 50,
    capacity.qty,
    hasCurrentSteamAsk(c.item) && c.item.stSellCnt > 0 ? Math.floor(c.item.stSellCnt) : Infinity,
    capital >= DIVERSIFIED_BUDGET_USD ? (capacity.daily >= 12 ? 100 : 50) : 35
  ));
}

// Reuse the residual wallet when replacing an exit. Keep all entry quantities,
// product counts and capacity limits fixed. Re-evaluate the complete cash ledger.
function improveExits(plan, pool, cap, opts) {
  const wallet = plan.totalNetSteamUsd;
  const lines = [...plan.leg2Lines];
  const used = new Set([...plan.leg1Lines, ...lines].map(l => bookKey(l.item)));
  const share = lines.length === 1 ? 1 : Math.max(0.2, 1 / lines.length + 0.14);
  let remaining = wallet - plan.totalSteamUsedUsd;
  let changed = false;
  for (const [index,line] of lines.entries()) {
    const funds = Math.min(wallet * share, remaining + line.steamCostUsd);
    let best = line.cashReturnUsd - line.slippageUsd;
    let next = null;
    const key = bookKey(line.item);
    used.delete(key);
    for (const c of pool) {
      if (c.m.steamUsd > funds || used.has(bookKey(c.item))) continue;
      const qty = exitLimit(c, c.capacity, funds, cap, opts.marketplace !== 'YOUPIN');
      const gross = qty * c.m.netSell;
      const net = gross - (opts.useBuyOrderForLeg2 ? 0 : slipCost(gross, qty, c.qty, 1.5));
      if (net > best + 0.005) {
        best = net;
        next = {c,qty};
      }
    }
    if (next) {
      lines[index] = buildLeg2Line(next.c, next.qty, opts);
      remaining += line.steamCostUsd - lines[index].steamCostUsd;
      changed = true;
    }
    used.add(bookKey(lines[index].item));
  }
  // Jointly replace two exits. For each affordable prefix keep the best two
  // distinct books so a tier cannot be spent twice by the same pair.
  if (lines.length >= 2 && pool.length <= 600) {
    const lots = [];
    for (const c of pool) {
      const key = bookKey(c.item);
      const limit = exitLimit(c, c.capacity, wallet * share, cap, opts.marketplace !== 'YOUPIN');
      for (let q=1; q<=limit; q++) {
        const gross = q * c.m.netSell;
        const net = gross - (opts.useBuyOrderForLeg2 ? 0 : slipCost(gross,q,c.qty,1.5));
        lots.push({key,c,q,net,cost:q*c.m.steamUsd});
      }
    }
    lots.sort((a,b)=>a.cost-b.cost);
    for (let i=0; i<lines.length-1; i++) {
      const j=i+1, a=lines[i], b=lines[j];
      const funds=remaining+a.steamCostUsd+b.steamCostUsd;
      used.delete(bookKey(a.item));
      used.delete(bookKey(b.item));
      let best=a.cashReturnUsd+b.cashReturnUsd-a.slippageUsd-b.slippageUsd+0.005;
      let first, second, pair, cursor=0;
      for (let n=lots.length-1;n>=0;n--) {
        const x=lots[n];
        if (used.has(x.key)) continue;
        while (cursor<lots.length && lots[cursor].cost+x.cost<=funds+1e-8) {
          const y=lots[cursor++];
          if (used.has(y.key)) continue;
          if (!first || y.net>first.net) {
            if (first?.key!==y.key) second=first;
            first=y;
          } else if (first.key!==y.key && (!second || y.net>second.net)) second=y;
        }
        const y=first?.key===x.key ? second : first;
        if (y && x.net+y.net>best) {best=x.net+y.net; pair=[x,y];}
      }
      if (pair) {
        lines[i]=buildLeg2Line(pair[0].c,pair[0].q,opts);
        lines[j]=buildLeg2Line(pair[1].c,pair[1].q,opts);
        remaining=funds-lines[i].steamCostUsd-lines[j].steamCostUsd;
        changed=true;
      }
      used.add(bookKey(lines[i].item));
      used.add(bookKey(lines[j].item));
    }
  }
  if (!changed) return null;
  const result = evaluateFullBasket(plan.leg1Lines, {lines}, cap, opts, plan.k1Requested, plan.k2Requested);
  return result.totalSteamUsedUsd <= wallet && result.cashOnlyProfitUsd > plan.cashOnlyProfitUsd ? result : null;
}

function allocateSteamAcrossSubset(subset, steamWalletUsd, opts, capitalUsd, allowPartial = false) {
  const k = subset.length;
  const isCSFloat = opts.marketplace !== 'YOUPIN';
  const qtys = new Array(k).fill(0);
  const capacities = subset.map(c => c.capacity || getSaleCapacity(c.item, opts.marketplace, 2));
  const maxQtys = subset.map((c, i) => exitLimit(c, capacities[i], steamWalletUsd, capitalUsd, isCSFloat));

  let rem = steamWalletUsd;

  // Step 1: Seed meaningful participation for every skin in the subset (prevents silly 1x 2% dust fillers!)
  const minSharePerSkin = k === 1 ? 1 : 0.48 / k;
  for (let i = 0; i < k; i++) {
    if (rem + 1e-8 < subset[i].m.steamUsd || maxQtys[i] < 1) {
      if (allowPartial) continue;
      return null;
    }
    qtys[i] = 1;
    rem -= subset[i].m.steamUsd;
  }
  if (k >= 2) {
    for (let i = 0; i < k; i++) {
      const c = subset[i];
      const targetMinUsd = steamWalletUsd * minSharePerSkin;
      while (qtys[i] * c.m.steamUsd < targetMinUsd && qtys[i] < maxQtys[i] && c.m.steamUsd <= rem + 1e-8) {
        // Don't force-seed into a skin if doing so already creates >4d queue wait
        const nextFill = estimateLeg2FillDays(c.item, c.vel, qtys[i] + 1, opts.useBuyOrderForLeg2, opts.marketplace, capacities[i]);
        if (nextFill > 4 && qtys[i] >= 2) break;
        qtys[i] += 1;
        rem -= c.m.steamUsd;
      }
    }
  }

  // Compute helper metrics for each skin (respects active marketplace instant Buy Order!)
  const unitInstM2 = subset.map((c) => {
    const instSell = c.m.cashBidUsd || 0;
    const instNet = calcNetSellUsd(instSell, opts.sellFeePct, opts.withdrawFeePct);
    return c.m.steamUsd > 0 ? instNet / c.m.steamUsd : 0;
  });
  const strictShares = capitalUsd >= DIVERSIFIED_BUDGET_USD || k > 4;
  const maxShareSoft = k === 1 ? 1
    : strictShares ? Math.max(0.2, 1 / k + 0.14) : [0, 1, 0.64, 0.48, 0.38][k];

  // Step 2: Marginal-utility unit-by-unit allocator (Almgren-Chriss + Parallel Queue Balancer)
  let guard = 0;
  const allocationLimit = maxQtys.reduce((sum, qty) => sum + qty, 0);
  while (guard < allocationLimit) {
    guard += 1;
    let curMaxFill = 0;
    for (let i = 0; i < k; i++) {
      const fd = estimateLeg2FillDays(subset[i].item, subset[i].vel, qtys[i], opts.useBuyOrderForLeg2, opts.marketplace, capacities[i]);
      if (fd > curMaxFill) curMaxFill = fd;
    }

    let bestIdx = -1;
    let bestMarg = -Infinity;

    for (let i = 0; i < k; i++) {
      const c = subset[i];
      if (qtys[i] >= maxQtys[i]) continue;
      if (c.m.steamUsd > rem + 1e-8) continue;

      const nextQ = qtys[i] + 1;
      const curSlip = opts.useBuyOrderForLeg2 ? 0 : calcSlipPct(qtys[i], c.qty, 1.5);
      const nextSlip = opts.useBuyOrderForLeg2 ? 0 : calcSlipPct(nextQ, c.qty, 1.5);
      const margSlipRate = ((nextQ * nextSlip - qtys[i] * curSlip) / 100);

      // Blended marginal return per Steam dollar (72% Ask net - slippage, 28% Instant Buy-Order Floor)
      const baseM2 = c.m.m2 * (1 - margSlipRate);
      const blendedM2 = baseM2 * 0.72 + unitInstM2[i] * 0.28;

      // Queue-bottleneck penalty: discourages overloading one skin beyond the parallel exit time
      const nextFill = estimateLeg2FillDays(c.item, c.vel, nextQ, opts.useBuyOrderForLeg2, opts.marketplace, capacities[i]);
      const bottleneckPen = nextFill > curMaxFill ? (nextFill - curMaxFill) * 0.022 : nextFill < curMaxFill ? -0.008 : 0;

      // Concentration guard: prevents 95%/5% lopsided splits when user wants real diversification
      const nextShare = (nextQ * c.m.steamUsd) / Math.max(1, steamWalletUsd);
      if (strictShares && k > 1 && qtys[i] > 0 && nextShare > maxShareSoft) continue;
      const concPen = nextShare > maxShareSoft ? (nextShare - maxShareSoft) * 0.085 : 0;

      // Velocity & turnover quality tie-breaker
      const speedEdge = (c.vel.tier === 'A' ? 0.006 : 0) + (c.vel.turnover30Pct >= 22 ? 0.004 : c.vel.turnover30Pct < 14 ? -0.008 : 0);

      const margUtility = blendedM2 - bottleneckPen - concPen + speedEdge;
      if (margUtility > bestMarg) {
        bestMarg = margUtility;
        bestIdx = i;
      }
    }

    if (bestIdx < 0) break;
    qtys[bestIdx] += 1;
    rem -= subset[bestIdx].m.steamUsd;
  }

  const lines = subset.map((c, i) => buildLeg2Line(c, qtys[i], opts));
  lines.sort((a, b) => b.steamCostUsd - a.steamCostUsd);
  return { lines, leftoverSteamUsd: Math.max(0, rem) };
}

function evaluateFullBasket(leg1Lines, leg2Alloc, capitalUsd, opts, k1Requested, k2Requested) {
  const leg2Lines = leg2Alloc.lines;
  const totalSpentUsd = leg1Lines.reduce((a, l) => a + l.spentUsd, 0);
  const idleCashUsd = Math.max(0, capitalUsd - totalSpentUsd);
  const totalNetSteamUsd = leg1Lines.reduce((a, l) => a + l.netSteamUsd, 0);
  const totalSteamUsedUsd = leg2Lines.reduce((a, l) => a + l.steamCostUsd, 0);
  const leftoverSteamUsd = Math.max(0, totalNetSteamUsd - totalSteamUsedUsd);

  const totalCashReturnUsd = leg2Lines.reduce((a, l) => a + l.cashReturnUsd, 0);
  const totalInstantCashUsd = leg2Lines.reduce((a, l) => a + l.instantCashUsd, 0);
  const weightedM2 = totalSteamUsedUsd > 0 ? totalCashReturnUsd / totalSteamUsedUsd : 0.85;
  const hasAllBids = leg2Lines.every((line) => line.unitInstantSellUsd > 0);


  const endCashEquivUsd = idleCashUsd + totalCashReturnUsd + leftoverSteamUsd * weightedM2;
  const netProfitUsd = Math.round((endCashEquivUsd - capitalUsd) * 100) / 100;
  const netRoiPct = capitalUsd > 0 ? (netProfitUsd / capitalUsd) * 100 : 0;

  const buyReserveUsd = leg1Lines.reduce((sum, line) => sum + line.slippageUsd, 0);
  const exitSlip = leg2Lines.reduce((sum, line) => sum + line.slippageUsd, 0);
  const { totalSlipUsd, entryCostUsd, exitProceedsUsd, cashOnlyProfitUsd, cashOnlyRoiPct } =
    cashResult(capitalUsd, totalSpentUsd, totalCashReturnUsd, buyReserveUsd, exitSlip);
  const totalSlippagePct = capitalUsd > 0 ? Math.round((totalSlipUsd / capitalUsd) * 10000) / 100 : 0;
  const slippageAdjProfitUsd = Math.round((netProfitUsd - totalSlipUsd) * 100) / 100;
  const slippageAdjRoiPct = capitalUsd > 0 ? (slippageAdjProfitUsd / capitalUsd) * 100 : 0;

  const instantEndUsd = idleCashUsd + totalInstantCashUsd;
  const instantFloorProfitUsd = hasAllBids
    ? Math.round((instantEndUsd - buyReserveUsd - capitalUsd) * 100) / 100
    : null;
  const execution = evaluateExecutionStress({
    entryLines: leg1Lines,
    exitLines: leg2Lines,
    capitalUsd,
    idleCashUsd,
    buyReserveUsd,
    marketplace: opts.marketplace,
    useBuyOrderForLeg2: opts.useBuyOrderForLeg2,
    netSteam: (price) => calcNetSteamUsd(price, opts.steamFeeMode, opts.steamCustomFeePct)
  });
  const stressProfitUsd = execution.cashProfitUsd;
  const instantFloorRoiPct = capitalUsd > 0 ? (instantFloorProfitUsd / capitalUsd) * 100 : 0;

  // PARALLEL QUEUE TIMELINE: items in the same leg sell simultaneously on separate order books!
  const extraLeg1Days = Math.max(...leg1Lines.map((l) => l.fillDays), 0);
  const extraLeg2Days = Math.max(...leg2Lines.map((l) => l.fillDays), 0);
  const totalExtra = extraLeg1Days + extraLeg2Days;
  const batchDelay = Math.max(0, Math.ceil(totalNetSteamUsd / 2000) - 1);
  const minDays = 14 + Math.floor(totalExtra * 0.5) + batchDelay;
  const maxDays = 14 + Math.max(totalExtra, 1) + batchDelay;
  const avgDays = (minDays + maxDays) / 2;

  const totalQ1 = leg1Lines.reduce((a, l) => a + l.qty, 0);
  const totalQ2 = leg2Lines.reduce((a, l) => a + l.qty, 0);
  const deployedCashPct = capitalUsd > 0 ? Math.min(100, (totalSpentUsd / capitalUsd) * 100) : 0;
  const steamUsedPct = totalNetSteamUsd > 0 ? Math.min(100, (totalSteamUsedUsd / totalNetSteamUsd) * 100) : 0;

  const risk = computePortfolioRisk(
    leg1Lines.map((l) => ({ weight: l.spentUsd, sigma: l.sigma7d })),
    leg2Lines.map((l) => ({ weight: l.steamCostUsd, sigma: l.sigma7d })),
    cashOnlyRoiPct,
    capitalUsd
  );

  // Institutional Risk-, Slippage-, Floor- & Time-Adjusted Utility Score
  const roiPer14d = cashOnlyRoiPct * (14 / Math.max(14, avgDays));
  const floorPer14d = instantFloorRoiPct * (14 / Math.max(14, avgDays));
  const stressPer14d = stressProfitUsd / capitalUsd * 100 * 14 / Math.max(14, avgDays);
  const blended14d = roiPer14d * 0.55 + stressPer14d * 0.35 + Math.min(roiPer14d, floorPer14d) * 0.10;

  const tierAShareL2 =
    leg2Lines.reduce((acc, l) => acc + (l.vel.tier === 'A' ? l.steamCostUsd : 0), 0) / Math.max(1, totalSteamUsedUsd);
  const avgTurnoverL2 =
    leg2Lines.reduce((acc, l) => acc + l.vel.turnover30Pct * l.steamCostUsd, 0) / Math.max(1, totalSteamUsedUsd);
  const l2QualityBonus = tierAShareL2 * 2.2 + (avgTurnoverL2 >= 22 ? 1.0 : avgTurnoverL2 < 14 && totalQ2 >= 12 ? -1.8 : 0);

  const riskBonus = -risk.sigma14dPct * 0.65 + (risk.popPct >= 95 ? 2.0 : 0);
  // Modest complexity hurdle so Auto only splits when splitting genuinely improves speed/risk/profit!
  const complexityCost = (leg1Lines.length - 1) * 0.9 + (leg2Lines.length - 1) * 0.75;
  const clickPen = totalQ2 > 16 ? (totalQ2 - 16) * 0.06 : 0;


  const basketScore =
    Math.round(
      (blended14d * 1.55 + steamUsedPct * 0.06 + deployedCashPct * 0.04 + l2QualityBonus + riskBonus - complexityCost - clickPen) *
      10
    ) / 10;

  // Annotate allocation % on each line
  const l1Annotated = leg1Lines.map((l) => ({
    ...l,
    sharePct: Math.round((l.spentUsd / Math.max(1, totalSpentUsd)) * 1000) / 10
  }));
  const l2Annotated = leg2Lines.map((l) => ({
    ...l,
    sharePct: Math.round((l.steamCostUsd / Math.max(1, totalSteamUsedUsd)) * 1000) / 10
  }));

  return {
    k1: l1Annotated.length,
    k2: l2Annotated.length,
    k1Requested,
    k2Requested,
    leg1Lines: l1Annotated,
    leg2Lines: l2Annotated,
    totalQ1,
    totalQ2,
    totalSpentUsd: Math.round(totalSpentUsd * 100) / 100,
    idleCashUsd: Math.round(idleCashUsd * 100) / 100,
    deployedCashPct: Math.round(deployedCashPct * 10) / 10,
    totalNetSteamUsd: Math.round(totalNetSteamUsd * 100) / 100,
    totalSteamUsedUsd: Math.round(totalSteamUsedUsd * 100) / 100,
    leftoverSteamUsd: Math.round(leftoverSteamUsd * 100) / 100,
    steamUsedPct: Math.round(steamUsedPct * 10) / 10,
    totalCashReturnUsd: Math.round(totalCashReturnUsd * 100) / 100,
    endCashEquivUsd: Math.round(endCashEquivUsd * 100) / 100,
    netProfitUsd,
    netRoiPct: Math.round(netRoiPct * 100) / 100,
    totalSlippagePct,
    slippageAdjProfitUsd,
    cashOnlyProfitUsd,
    cashOnlyRoiPct, entryCostUsd, exitProceedsUsd,
    totalSlipUsd: cents(totalSlipUsd),
    buyReserveUsd: cents(buyReserveUsd),
    slippageAdjRoiPct: Math.round(slippageAdjRoiPct * 100) / 100,
    instantFloorProfitUsd,
    stressProfitUsd,
    execution,
    instantFloorRoiPct: hasAllBids ? Math.round(instantFloorRoiPct * 100) / 100 : null,
    extraLeg1Days,
    extraLeg2Days,
    minDays,
    maxDays,
    avgDays,
    roiPerDay: Math.round((cashOnlyRoiPct / Math.max(14, avgDays)) * 100) / 100,
    risk,
    basketScore
  };
}

// If the exits cannot absorb the proceeds, remove whole entry units instead
// of paying for them and assuming the residual wallet can be cashed out.
function trimUnusedEntries(lines, alloc, opts) {
  let unspent = alloc.leftoverSteamUsd;
  let result = lines;
  for (let step = 0; step < lines.length; step++) {
    let best = null;
    for (const line of result) {
      const units = Math.min(line.qty - 1, Math.floor((unspent + 1e-8) / line.unitNetSteamUsd));
      if (!(units > 0)) continue;
      const saved = units * line.unitEffBuyUsd;
      if (!best || saved > best.saved) best = { line, saved, units };
    }
    if (!best) break;
    const { line, units } = best;
    unspent -= units * line.unitNetSteamUsd;
    const cand = { ...line, capacity: line.saleCapacity, qty: Number(line.item.q) || 0 };
    result = result.map(l => l === line ? buildLeg1Line(cand, l.qty - units, opts) : l);
  }
  return result;
}

function compareProfitPlans(a, b, objective) {
  const cash = b.cashOnlyProfitUsd - a.cashOnlyProfitUsd;
  const stress = b.stressProfitUsd - a.stressProfitUsd;
  return (objective === 'stress' ? stress || cash : cash || stress)
    || b.execution.coveragePct - a.execution.coveragePct || a.maxDays - b.maxDays || b.basketScore - a.basketScore;
}

function solveLeg2ForCount(l2Cands, leg1Lines, capitalUsd, k2, opts, k1Req, k2Req, profitSearch = false) {
  const totalNetSteamUsd = leg1Lines.reduce((a, l) => a + l.netSteamUsd, 0);
  const leg1Names = new Set(leg1Lines.map((l) => bookKey(l.item)));
  const eligible = l2Cands.filter((c) => !leg1Names.has(bookKey(c.item)) && c.m.steamUsd <= totalNetSteamUsd + 1e-8);
  if (eligible.length < k2) return null;

  const largeBudget = capitalUsd >= DIVERSIFIED_BUDGET_USD;
  let bestPlan = null;
  const trySubset = (subset) => {
    if (new Set(subset.map(c => bookKey(c.item))).size !== subset.length) return;
    const alloc = allocateSteamAcrossSubset(subset, totalNetSteamUsd, opts, capitalUsd);
    if (!alloc) return;
    const buyLines = opts.keepEntry ? leg1Lines : trimUnusedEntries(leg1Lines, alloc, opts);
    // Cut noncompetitive allocations before the expensive stress/volatility run.
    if (profitSearch) {
      const invested = buyLines.reduce((s, l) => s + l.spentUsd + l.slippageUsd, 0);
      const proceeds = alloc.lines.reduce((s, l) => s + l.cashReturnUsd - l.slippageUsd, 0);
      if (proceeds < invested - 0.01 || (profitSearch !== 'stress' && bestPlan && proceeds - invested < bestPlan.cashOnlyProfitUsd - 0.011)) return;
    }
    const plan = evaluateFullBasket(buyLines, alloc, capitalUsd, opts, k1Req, k2Req);
    if (!(plan.cashOnlyProfitUsd > 0) || plan.totalSteamUsedUsd > plan.totalNetSteamUsd) return;
    if (!bestPlan || (profitSearch ? compareProfitPlans(plan, bestPlan, profitSearch) < 0 : plan.basketScore > bestPlan.basketScore)) {
      bestPlan = plan;
    }
  };

  if (largeBudget || k2 > 4) {
    const best = eligible.slice(0, 22);
    const affordable = [...eligible].sort((a, b) => a.m.steamUsd - b.m.steamUsd);
    for (const subset of candidateSubsets(best, k2)) trySubset(subset);
    const affordableCore = affordable.slice(0, 7);
    const mixed = [...new Set([...affordableCore, ...best])];
    for (const subset of candidateSubsets(mixed, k2)) trySubset(subset);
  } else if (k2 === 1) {
    for (const c of eligible.slice(0, capitalUsd < 120 ? 30 : 14)) trySubset([c]);
  } else if (k2 === 2) {
    const pool = eligible.slice(0, capitalUsd < 120 ? 18 : 11);
    for (let i = 0; i < pool.length; i++) {
      for (let j = i + 1; j < pool.length; j++) trySubset([pool[i], pool[j]]);
    }
  } else if (k2 === 3) {
    const pool = eligible.slice(0, 10);
    for (let i = 0; i < pool.length; i++) {
      for (let j = i + 1; j < pool.length; j++) {
        for (let m = j + 1; m < pool.length; m++) trySubset([pool[i], pool[j], pool[m]]);
      }
    }
  } else {
    const pool = eligible.slice(0, 8);
    for (let i = 0; i < pool.length; i++) {
      for (let j = i + 1; j < pool.length; j++) {
        for (let m = j + 1; m < pool.length; m++) {
          for (let n = m + 1; n < pool.length; n++) trySubset([pool[i], pool[j], pool[m], pool[n]]);
        }
      }
    }
  }

  return bestPlan;
}

/**
 * Main SPREAD Agent V6 Entry Point: Multi-Item Split / Basket Portfolio Optimizer
 *
 * @param {Array} items - Full 4,500-item live catalog
 * @param {Object} opts - Marketplace & fee settings
 * @param {number} capitalUsd - Starting budget in USD
 * @param {Object} filters - Advisor filters + { buyCount: 0|1|2|3, sellCount: 0|1|2|3|4 } (0 = Agent Auto)
 */
export function optimizeMultiItemBasket(items, opts, capitalUsd = 200, filters = {}) {
  const cap = Number(capitalUsd);
  if (!Number.isFinite(cap) || cap < 1) return null;
  // Budget slices share exactly one quote evaluation per item for this run.
  if (!opts.metricCache) opts = { ...opts, metricCache: new Map() };
  const profitSearch = filters.objective === 'stress' ? 'stress' : true;
  // Reuse exact partial solves within this invocation only. Carry the entire
  // smaller winner (including its complement), not just its initial allocation.
  const solves = filters.partialSolves || new Map();
  const solve = (amount, rules) => {
    if (!solves.has(amount)) solves.set(amount, searchBasketAtBudget(items, opts, amount, rules, profitSearch));
    return solves.get(amount);
  };
  const full = solve(cap,filters);
  const verifiedSearch = filters.verifiedSearch && !filters.buyCount && !filters.sellCount;
  if (cap < (verifiedSearch ? 16 : DIVERSIFIED_BUDGET_USD) || filters.requiredLeg1Name) return full;

  // Compare executable allocations at smaller budgets on the same quotes.
  // Recompute metrics on the full balance so the unused cash is preserved.
  const budgets = new Set(verifiedSearch ? [] : [1000,2000]);
  if (cap >= 120) { budgets.add(Math.round(cap*0.45)); budgets.add(Math.round(cap*0.7)); }
  const checkpoint = verifiedSearch ? [2000,1500,900,500,300,150,100,50,15].find(amount => amount < cap) : null;
  if (checkpoint) budgets.add(checkpoint);
  const automatic = !filters.buyCount && !filters.sellCount;
  const partialFilters = automatic ? filters : { ...filters, requireMulti: true };
  let best = full;
  const cores = full ? [full.plan] : [];
  const compete = (plan, rationale) => {
    if (!best || compareProfitPlans(plan, best.plan, profitSearch) < 0) {
      best = { plan, rationale, vsSingle: null, baseline11: null, agentBetterAlt: null };
    }
  };
  const evaluate = (plan, extra = null) => evaluateFullBasket(
    extra ? [...plan.leg1Lines, ...extra.leg1Lines] : plan.leg1Lines,
    { lines: extra ? [...plan.leg2Lines, ...extra.leg2Lines] : plan.leg2Lines },
    cap, opts, plan.k1Requested, plan.k2Requested
  );

  // Separate order books preserve each route's quantity and liquidity limits.
  const extend = (core, spendingLimit) => {
    const openBuys = MAX_ENTRY_PRODUCTS - core.k1;
    const openExits = MAX_EXIT_PRODUCTS - core.k2;
    const committed = core.leg1Lines.reduce((sum, line) => sum + line.spentUsd + line.slippageUsd, 0);
    const available = spendingLimit - committed;
    if (openBuys <= 0 || openExits <= 0 || available < 25) return;
    const occupied = new Set([...core.leg1Lines, ...core.leg2Lines].map(({ item }) => bookKey(item)));
    const pool = items.filter(item => !occupied.has(bookKey(item)));
    const complement = searchBasketAtBudget(pool, opts, Math.min(available, 2000), {
      ...filters, onCandidates: null, complement: true, requireMulti: false,
      buyCount: 0, sellCount: 0, openBuys, openExits,
      totalBuyQtyLimit: (filters.style === 'LOW_QTY' ? 10 : filters.totalBuyQtyLimit || Infinity) - core.totalQ1
    }, profitSearch)?.plan;
    const limit = filters.style === 'LOW_QTY' ? 10 : filters.totalBuyQtyLimit || Infinity;
    if (complement && complement.entryCostUsd <= available + 1e-8 && core.totalQ1 + complement.totalQ1 <= limit) {
      compete(evaluate(core, complement), bi(
        'Two profitable allocations with separate order books share the budget.',
        'İki kârlı rota, aynı ürünlere yüklenmeden bütçeyi paylaşıyor.'
      ));
    }
  };

  for (const budget of budgets) {
    if (budget >= cap) continue;
    const result = automatic && (verifiedSearch ? budget === checkpoint : budget === 2000)
      ? optimizeMultiItemBasket(items, opts, budget, {...partialFilters,partialSolves:solves})
      : solve(budget,partialFilters);
    if (!result?.plan) continue;
    cores.push(result.plan);
    compete(evaluate(result.plan), bi(
      'A smaller allocation ranked higher. The rest stays in cash.',
      'Seçilen plan bütçenin bir kısmını kullanıyor. Kalan tutar nakitte.'
    ));
  }
  if (automatic && best?.plan) {
    const leaders = new Set([best.plan, ...cores.filter(p => p.k1 < MAX_ENTRY_PRODUCTS && p.k2 < MAX_EXIT_PRODUCTS)
      .sort((a,b) => b.cashOnlyProfitUsd / b.entryCostUsd - a.cashOnlyProfitUsd / a.entryCostUsd).slice(0, 2)]);
    for (const core of leaders) extend(core, cap);
  }
  return best;
}

// Reprice each shortlisted quantity mix on the same balance. Include both
// dollar leaders and stress leaders. Avoid simulating duplicate allocations.
export function compareBasketScenarios(items, opts, capitalUsd, filters = {}) {
  const candidates = new Map();
  const collect = plans => {
    for (const plan of plans) {
      const key = JSON.stringify([plan.leg1Lines, plan.leg2Lines].map(lines =>
        lines.map(l => [l.item.n, l.qty]).sort((a,b) => a[0].localeCompare(b[0]))));
      if (!candidates.has(key)) candidates.set(key, plan);
    }
  };
  const shared = { ...opts, metricCache: new Map() };
  for (const objective of ['cash', 'stress']) {
    const winner = optimizeMultiItemBasket(items, shared, capitalUsd,
      { ...filters, objective, onCandidates: collect })?.plan;
    if (winner) collect([winner]);
  }
  const ranked = [];
  for (const candidate of candidates.values()) {
    const plan = evaluateFullBasket(candidate.leg1Lines, { lines: candidate.leg2Lines },
      capitalUsd, opts, candidate.k1Requested, candidate.k2Requested);
    const model = runMonteCarloSimulation({
      leg1Lines: plan.leg1Lines, leg2Lines: plan.leg2Lines, capitalUsd,
      expectedProfitUsd: plan.cashOnlyProfitUsd, execution: plan.execution, marketplace: opts.marketplace
    });
    ranked.push({ plan, model });
  }
  ranked.sort((a,b) => b.model.evProfitUsd - a.model.evProfitUsd
    || b.model.cvar5ProfitUsd - a.model.cvar5ProfitUsd || compareProfitPlans(a.plan, b.plan));
  const defensive = [...ranked].sort((a,b) => compareProfitPlans(a.plan,b.plan,'stress'))[0];
  return { count: ranked.length, meanLeader: ranked[0], defensive };
}

export function optimizeParallelBaskets(items, opts, capitalUsd, filters = {}) {
  if (capitalUsd < DIVERSIFIED_BUDGET_USD) return null;
  const half = Math.floor(capitalUsd * 50) / 100;
  const budgets = [half, Math.round((capitalUsd - half) * 100) / 100];
  opts = { ...opts, metricCache: opts.metricCache || new Map() };
  const planAt = (pool, budget) => filters.directSplit
    ? searchBasketAtBudget(pool, opts, budget, { ...filters, requireMulti: true }, true)?.plan
    : optimizeMultiItemBasket(pool, opts, budget, { ...filters, requireMulti: true })?.plan;
  // Separate pools by the underlying market name, including phase aliases.
  const keyOf = bookKey;
  const first = planAt(items, budgets[0]);
  if (!first) return null;
  const occupied = new Set([...first.leg1Lines, ...first.leg2Lines].map(({ item }) => keyOf(item)));
  const second = planAt(items.filter((item) => !occupied.has(keyOf(item))), budgets[1]);
  if (!second) return null;

  const plans = [first, second];
  const sum = (field) => Math.round(plans.reduce((total, plan) => total + plan[field], 0) * 100) / 100;
  return {
    budgets, plans,
    profitUsd: sum('cashOnlyProfitUsd'),
    cashProfitUsd: sum('cashOnlyProfitUsd'),
    stressProfitUsd: sum('stressProfitUsd'),
    leftoverSteamUsd: sum('leftoverSteamUsd'),
    spentUsd: sum('entryCostUsd'),
    minDays: Math.max(first.minDays, second.minDays),
    maxDays: Math.max(first.maxDays, second.maxDays)
  };
}

function searchBasketAtBudget(items, opts, capitalUsd, filters, profitSearch) {
  const cap = Number(capitalUsd);
  if (!Number.isFinite(cap) || cap < 1) return null;
  const tier = getCapitalTierInfo(cap);
  const isCSFloat = opts.marketplace !== 'YOUPIN';

  const style = filters.style || 'ALL';
  const cleanOnly = filters.cleanOnly !== false;
  const requiredName = filters.requiredLeg1Name || null;
  const excludedExits = new Set(filters.excludedExitNames || []);
  const strictCounts = Boolean(requiredName || filters.requireMulti || cap >= DIVERSIFIED_BUDGET_USD || filters.buyCount > 3 || filters.sellCount > 4);
  const multiOnly = !filters.complement && strictCounts && (!Number(filters.buyCount) || !Number(filters.sellCount));
  let minSpeed = filters.minSpeed || 'FAST';
  if (style === 'FAST') minSpeed = 'ULTRA';
  if (style === 'PATIENT') minSpeed = 'MODERATE';

  const allowedTiers =
    minSpeed === 'ULTRA'
      ? new Set(['A'])
      : minSpeed === 'MODERATE'
        ? new Set(['A', 'B', 'C'])
        : new Set(['A', 'B']);

  const userMaxQty = Number(filters.maxQty) || 0;
  const effectiveMaxQ1 =
    style === 'LOW_QTY'
      ? Math.min(userMaxQty > 0 ? userMaxQty : 10, 10)
      : userMaxQty > 0
        ? userMaxQty
        : tier.defaultMaxQ1;

  const buyCountReq = Math.max(0, Math.min(MAX_ENTRY_PRODUCTS, Math.floor(Number(filters.buyCount)) || 0)); // 0 = Auto
  const sellCountReq = Math.max(0, Math.min(MAX_EXIT_PRODUCTS, Math.floor(Number(filters.sellCount)) || 0)); // 0 = Auto

  const leg1Pool = [];
  const leg2Pool = [];

  for (const item of items) {
    if (item.sEst || item.isCustom) continue;
    const qty = Number(item.q) || 0;
    if (isCSFloat && qty < 12) continue;
    if (cleanOnly) {
      if (item.st || item.sv) continue;
      if (item.c === 'Capsule' && (item.v7 || 0) < 35) continue;
    }

    let m = opts.metricCache.get(item);
    if (!m) {
      m = evaluateItemMetrics(item, opts);
      opts.metricCache.set(item, m);
    }
    if (!m.hasValidMarket || m.isSpiky) continue;
    const vel = m.velocity;
    const entryVel = computeVelocityProfile(item, opts.marketplace, 1);

    // Leg 1 pool
    const passCat = style === 'CASES' ? item.c === 'Case' : true;
    const passAnom = minSpeed === 'MODERATE' || !m.isAnomalySpread || m.supportedPremium;
    if (allowedTiers.has(entryVel.tier) && m.canRecommendSteamSale && passCat && passAnom && m.effBuy >= 0.35 && m.effBuy <= cap && m.leg1ProfitPct >= 2.0 && (m.leg1ProfitPct <= 64 || m.supportedPremium)) {
      const q1Est = Math.floor(cap / m.effBuy);
      const capacity = getSaleCapacity(item, opts.marketplace, 1);
      if (q1Est >= 1 && capacity.qty > 0) {
        leg1Pool.push({ item, m, capacity, vel: entryVel, qty, q1Est });
      }
    }

    // Leg 2 pool (high liquidity, low cashout loss, strong order-book turnover & Bid/Ask on active market)
    // CRITICAL V10 GUARD: NEVER buy Doppler Gems or overpay phases (Ruby/Sapphire/Emerald/BP/Phase 2) on Steam for Leg 2!
    const isUnsafeDopplerL2 = Boolean(item.isGem || item.phPrem);
    const bidAskOk = vel.bidAskPct === 0 || vel.bidAskPct >= (isCSFloat ? 85 : 88);
    const l2TierOk = allowedTiers.has(vel.tier) && (minSpeed === 'MODERATE' || vel.tier === 'A' || vel.tier === 'B');
    const l2NoKnife = !vel.isKnifeOrGlove || (cap >= 1500 && vel.sold7d >= 8 && qty >= 60);
    const l2MinPrice = filters.pairScreen || (filters.verifiedSearch && hasCurrentSteamAsk(item)) ? 0.5 : cap < 120 ? Math.max(0.5, cap / 40) : Math.max(tier.minL2Price * 0.7, cap / (cap >= DIVERSIFIED_BUDGET_USD ? 160 : 60), 4);
    const maxL2Loss = cap >= 1500 || minSpeed === 'MODERATE' ? 21 : 15.5;
    const l2NotAnom = m.leg2LossPct >= 3.0 || (vel.tier === 'A' && vel.mktVol >= 150 && m.leg2LossPct >= 0.5);

    if (
      !excludedExits.has(item.n) &&
      !isUnsafeDopplerL2 &&
      l2TierOk &&
      l2NoKnife &&
      bidAskOk &&
      l2NotAnom &&
      (vel.mktVol >= 20 || vel.weeklyUsd >= 500) &&
      m.steamUsd >= Math.min(l2MinPrice, cap * 0.35) &&
      m.steamUsd <= Math.max(tier.maxL2Price, cap * 1.1, 1400) &&
      m.leg2LossPct >= 0 &&
      m.leg2LossPct <= maxL2Loss
    ) {
      const capacity = getSaleCapacity(item, opts.marketplace, 2);
      if (capacity.qty > 0) leg2Pool.push({ item, m, capacity, vel: computeVelocityProfile(item, opts.marketplace, 2), qty });
    }
  }

  if (leg1Pool.length === 0 || leg2Pool.length === 0) return null;

  if (filters.pairScreen) {
    const affordable=leg2Pool.filter(c=>c.m.steamUsd<=cap*1.65).sort((a,b)=>b.m.m2-a.m.m2);
    const exits=[...new Set([...affordable.slice(0,80),...affordable.filter(x=>x.m.steamUsd<cap/6).slice(0,45)])];
    const entries = leg1Pool.sort((a,b)=>b.m.leg1ProfitPct-a.m.leg1ProfitPct).slice(0,48);
    for (const c of entries) {
      const max=maxSafeQtyL1(c,cap,effectiveMaxQ1,isCSFloat);
      for (let q=1;q<=max;q+=Math.max(1,Math.floor(max/32))) {
        const entry=buildLeg1Line(c,q,opts);
        for (const x of exits) {
          if (bookKey(c.item)===bookKey(x.item)) continue;
          const qty=exitLimit(x,x.capacity,entry.netSteamUsd,cap,isCSFloat);
          if (qty*x.m.netSell<=entry.spentUsd+entry.slippageUsd) continue;
          const out=buildLeg2Line(x,qty,opts);
          filters.pairScreen(evaluateFullBasket([entry],{lines:[out]},cap,opts,1,1));
        }
      }
    }
    return null;
  }

  // Curated diverse elite pools (include mid-price Knapsack complements + top-profit anchors)
  const l1ByAlpha = [...leg1Pool]
    .sort((a, b) => {
      const sa = a.m.leg1ProfitPct + (a.m.isBelowBuff ? 4 : 0) + (a.vel.tier === 'A' ? 3 : 0);
      const sb = b.m.leg1ProfitPct + (b.m.isBelowBuff ? 4 : 0) + (b.vel.tier === 'A' ? 3 : 0);
      return sb - sa;
    })
    .slice(0, 10);
  const l1MidFillers = [...leg1Pool]
    .filter((x) => x.m.effBuy <= cap * 0.42 && x.m.effBuy >= Math.max(3, cap * 0.04))
    .sort((a, b) => b.m.leg1ProfitPct + (b.vel.tier === 'A' ? 4 : 0) - (a.m.leg1ProfitPct + (a.vel.tier === 'A' ? 4 : 0)))
    .slice(0, 8);
  // Guarantee Single-Mode Champion's Leg 1 item is ALWAYS evaluated inside Basket Mode too!
  const anchorName = requiredName || filters.anchorLeg1Name;
  const anchorMatch = anchorName
    ? leg1Pool.find((x) => x.item.n.toLowerCase() === String(anchorName).toLowerCase())
    : null;
  if (requiredName && !anchorMatch) return null;
  const rankedEntryCapacity = cap >= DIVERSIFIED_BUDGET_USD
    ? leg1Pool.map((candidate) => ({
      candidate,
      score: Math.min(cap * 0.4, maxSafeQtyL1(candidate, cap, effectiveMaxQ1, isCSFloat) * candidate.m.effBuy)
        * Math.max(0.01, (candidate.m.leg1ProfitPct - 10) / 100)
    })).sort((a, b) => b.score - a.score).slice(0, 12).map(({ candidate }) => candidate)
    : [];
  const l1Cands = Array.from(
    new Map([...(anchorMatch ? [anchorMatch] : []), ...rankedEntryCapacity.slice(0, 8), ...l1ByAlpha, ...rankedEntryCapacity, ...l1MidFillers]
      .map((candidate) => [candidate.item.n, candidate])).values()
  );

  const deeper = leg2Pool.map(c => depthExit(c,cap >= 1500 || minSpeed === 'MODERATE' ? 21 : 15.5));
  const hasDepth = deeper.some((c,i)=>c!==leg2Pool[i]);
  const l2ByScore = [...leg2Pool]
    .sort((a, b) => {
      const sa = -a.m.leg2LossPct + (a.vel.tier === 'A' ? 2.6 : 0) + Math.min(2, a.vel.turnover30Pct / 20);
      const sb = -b.m.leg2LossPct + (b.vel.tier === 'A' ? 2.6 : 0) + Math.min(2, b.vel.turnover30Pct / 20);
      return sb - sa;
    })
    .slice(0, cap >= DIVERSIFIED_BUDGET_USD || sellCountReq > 4 ? 24 : 12);
  const l2LowClick = [...leg2Pool]
    .filter((x) => x.m.steamUsd >= Math.max(45, cap * 0.14))
    .sort((a, b) => a.m.leg2LossPct - b.m.leg2LossPct)
    .slice(0, 4);
  const rankedExitCapacity = cap >= DIVERSIFIED_BUDGET_USD
    ? leg2Pool.map((candidate) => ({
      candidate,
      score: Math.min(cap * 0.26, candidate.capacity.qty * candidate.m.steamUsd)
        * (1 - candidate.m.leg2LossPct / 100)
    })).sort((a, b) => b.score - a.score).slice(0, 12).map(({ candidate }) => candidate)
    : [];
  const affordableExits = cap >= DIVERSIFIED_BUDGET_USD || cap < 120
    ? [...leg2Pool].sort((a, b) => a.m.steamUsd - b.m.steamUsd).slice(0, 12)
    : [];
  const l2Cands = Array.from(new Map([...rankedExitCapacity.slice(0, 8), ...l2ByScore.slice(0, 10), ...rankedExitCapacity, ...l2ByScore, ...l2LowClick, ...affordableExits]
    .map((candidate) => [candidate.item.n, candidate])).values());

  const depthCands = hasDepth ? [...deeper].sort((a,b) => b.m.m2 - a.m.m2).slice(0,24) : [];
  const totalQtyLimit = Math.min(filters.totalBuyQtyLimit || Infinity, style === 'LOW_QTY' ? 10 : Infinity);
  const solveBuy = (count, topN) => solveLeg1TopForCount(
    l1Cands, cap, count, opts, effectiveMaxQ1, topN, requiredName, totalQtyLimit
  );
  const diversified = cap >= DIVERSIFIED_BUDGET_USD;
  const midWallet = cap >= 120 && cap < DIVERSIFIED_BUDGET_USD && !filters.complement && !requiredName;
  const k1List = filters.complement ? [1,2,3].filter(k => k <= filters.openBuys) : buyCountReq > 0 ? [buyCountReq]
    : diversified || midWallet ? [1, 2, 3, 4, 5] : cap < 120 ? (strictCounts ? [1, 2] : [1]) : cap < 350 ? [1, 2] : [1, 2, 3];
  const k2List = filters.complement ? [1,2,3,4].filter(k => k <= filters.openExits) : sellCountReq > 0 ? [sellCountReq]
    : diversified || (filters.verifiedSearch && cap >= 350) ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] : midWallet && cap >= 350 ? [1, 2, 3, 4, 5, 6] : cap < 280 ? [1, 2] : [1, 2, 3, 4];
  const l1ByK = Object.fromEntries([...new Set([1, 2, ...k1List])].map((count) => [
    count, solveBuy(count, profitSearch && !requiredName ? (cap < 120 ? 8 : 4) : count >= 3 ? 2 : 3)
  ]));

  if (midWallet && profitSearch) {
    const exits = [...leg2Pool].sort((a,b) => b.m.m2 - a.m.m2);
    const rate = exits[Math.min(4, exits.length - 1)].m.m2;
    const frontier = entryFrontier(leg1Pool, cap, opts, effectiveMaxQ1, k1List, totalQtyLimit, rate);
    for (const [k, rows] of frontier) l1ByK[k].push(...rows);
  }

  // Always compute best 1->1 single-pair baseline across top Leg 1 candidates for honest side-by-side proof
  let baseline11 = null;
  for (const l1Opt of l1ByK[1]) {
    const b11 = solveLeg2ForCount(l2Cands, l1Opt, cap, 1, opts, 1, 1);
    if (b11 && (!baseline11 || b11.basketScore > baseline11.basketScore)) baseline11 = b11;
  }

  // Evaluate requested grid across top Leg 1 candidates per k1
  const requestedCandidates = [];
  for (const k1 of k1List) {
    const l1Options = strictCounts ? l1ByK[k1] : l1ByK[k1]?.length > 0 ? l1ByK[k1] : l1ByK[Math.max(1, k1 - 1)]?.length > 0 ? l1ByK[Math.max(1, k1 - 1)] : l1ByK[1];
    if (!l1Options || l1Options.length === 0) continue;
    for (const k2 of k2List) {
      if (multiOnly && k1 === 1 && k2 === 1) continue;
      let bestForCell = null;
      for (const l1Lines of l1Options) {
        let plan = solveLeg2ForCount(l2Cands, l1Lines, cap, k2, opts, buyCountReq, sellCountReq, profitSearch);
        if (hasDepth && profitSearch && !filters.complement) {
          const deeperPlan = solveLeg2ForCount(depthCands, l1Lines, cap, k2, opts, buyCountReq, sellCountReq, profitSearch);
          if (deeperPlan && (!plan || compareProfitPlans(deeperPlan,plan,profitSearch)<0)) plan=deeperPlan;
        }
        if (plan && (!bestForCell || (profitSearch ? compareProfitPlans(plan, bestForCell, profitSearch) < 0 : plan.basketScore > bestForCell.basketScore))) {
          bestForCell = plan;
        }
      }
      if (bestForCell) requestedCandidates.push(bestForCell);
    }
  }

  // Match the actual wallet against the full eligible exit pool. The original
  // shortlist favors depth, which can displace better-priced liquid exits.
  if (profitSearch && !filters.complement) {
    const byRate = [...leg2Pool].sort((a,b) => b.m.m2 - a.m.m2);
    for (const k1 of k1List) {
      for (const buys of l1ByK[k1] || []) {
        const wallet = buys.reduce((sum,line) => sum + line.netSteamUsd, 0);
        const used = new Set(buys.map(line => bookKey(line.item)));
        const available = byRate.filter(c => c.m.steamUsd <= wallet && !used.has(bookKey(c.item)));
        for (const k2 of k2List) {
          if (multiOnly && k1 === 1 && k2 === 1) continue;
          const chosen = [];
          const books = new Set();
          // Reserve enough aggregate capacity without demanding equal quantities.
          for (const c of available) {
            const key = bookKey(c.item);
            if (books.has(key) || c.m.steamUsd > wallet * (k2 === 1 ? 1 : 1.6 / k2)) continue;
            const limit = Math.min(c.capacity.qty, isCSFloat ? Math.max(6, Math.floor(c.qty * 0.55)) : 50,
              cap < DIVERSIFIED_BUDGET_USD ? 35 : c.capacity.daily >= 12 ? 100 : 50);
            if (limit * c.m.steamUsd < wallet * 0.75 / k2) continue;
            chosen.push(c);
            books.add(key);
            if (chosen.length === k2) break;
          }
          if (chosen.length !== k2) continue;
          const allocation = allocateSteamAcrossSubset(chosen, wallet, opts, cap);
          if (!allocation) continue;
          const entries = opts.keepEntry ? buys : trimUnusedEntries(buys, allocation, opts);
          if (entries.length !== k1) continue;
          const route = evaluateFullBasket(entries, allocation, cap, opts, buyCountReq, sellCountReq);
          if (route.cashOnlyProfitUsd > 0 && route.entryCostUsd <= cap && route.totalSteamUsedUsd <= route.totalNetSteamUsd)
            requestedCandidates.push(route);
        }
      }
    }
  }

  // Graceful fallback if strict manual count couldn't be formed on small budget
  if (!strictCounts && requestedCandidates.length === 0 && baseline11) {
    requestedCandidates.push(baseline11);
  }
  if (requestedCandidates.length === 0) return null;

  requestedCandidates.sort(profitSearch ? (a, b) => compareProfitPlans(a, b, profitSearch) : (a, b) => b.basketScore - a.basketScore);
  if (profitSearch && profitSearch !== 'stress') {
    const allExits = hasDepth ? [...leg2Pool,...deeper.filter((c,i)=>c!==leg2Pool[i])] : leg2Pool;
    for (const plan of requestedCandidates.slice(0, 8)) {
      const improved = improveExits(plan, allExits, cap, opts);
      if (improved) requestedCandidates.push(improved);
    }
    requestedCandidates.sort((a,b) => compareProfitPlans(a,b,profitSearch));
  }
  const selected = requestedCandidates[0];
  if (filters.onCandidates) filters.onCandidates(requestedCandidates);

  if (requiredName) return { plan: selected };

  // Also compute Agent's unconstrained AUTO optimum (for the same buyCount if user fixed buyCount, or full global)
  let agentBetterAlt = null;
  if (buyCountReq > 0 || sellCountReq > 0) {
    const autoK1s = buyCountReq > 0 ? [buyCountReq] : cap < 120 ? [1] : [1, 2];
    const autoK2s = cap < 280 ? [1, 2] : [1, 2, 3];
    let bestAuto = null;
    for (const k1 of autoK1s) {
      const l1Options = l1ByK[k1] || [];
      for (const l1Lines of l1Options) {
        for (const k2 of autoK2s) {
          if (k1 === selected.k1 && k2 === selected.k2) continue;
          const alt = solveLeg2ForCount(l2Cands, l1Lines, cap, k2, opts, 0, 0);
          if (alt && (!bestAuto || alt.basketScore > bestAuto.basketScore)) {
            bestAuto = alt;
          }
        }
      }
    }
    if (bestAuto && bestAuto.basketScore > selected.basketScore + 0.65) {
      const profitDiff = Math.round((bestAuto.cashOnlyProfitUsd - selected.cashOnlyProfitUsd) * 100) / 100;
      const daysDiff = selected.maxDays - bestAuto.maxDays;
      let reason = '';
      if (profitDiff >= 1.5 && daysDiff >= 0) {
        reason = bi(
          `Agent Tip: Using ${bestAuto.k2} exit item(s) instead of ${selected.k2} earns +$${profitDiff.toFixed(2)} more with ${daysDiff > 0 ? `${daysDiff}d faster exit` : 'same speed'}.`,
          `Agent Önerisi: ${selected.k2} yerine ${bestAuto.k2} farklı çıkış seçmek +$${profitDiff.toFixed(2)} daha kârlı${daysDiff > 0 ? ` ve ${daysDiff}G daha hızlı` : ' ve aynı hızda'}.`
        );
      } else if (daysDiff >= 1) {
        reason = bi(
          `Agent Tip: Switching to ${bestAuto.k1} Buy → ${bestAuto.k2} Sell cuts sell wait by ${daysDiff}d and improves cashflow speed.`,
          `Agent Önerisi: ${bestAuto.k1} Al → ${bestAuto.k2} Sat dağılımına geçmek çıkış süresini ${daysDiff} gün kısaltır.`
        );
      } else if (bestAuto.k2 < selected.k2 && profitDiff >= -1.0) {
        reason = bi(
          `Agent Tip: ${bestAuto.k2} exit skins beat ${selected.k2} here — cleaner execution with ${profitDiff >= 0 ? `+$${profitDiff.toFixed(2)} higher profit` : 'virtually identical return'}.`,
          `Agent Önerisi: Bu bütçede ${selected.k2} yerine ${bestAuto.k2} farklı çıkış daha temiz${profitDiff >= 0 ? ` ve +$${profitDiff.toFixed(2)} daha kârlı` : ' ve aynı kârda'}.`
        );
      } else {
        reason = bi(
          `Agent Tip: ${bestAuto.k1} Buy → ${bestAuto.k2} Sell gives a stronger risk-adjusted return (+$${bestAuto.cashOnlyProfitUsd.toFixed(2)}).`,
          `Agent Önerisi: ${bestAuto.k1} Al → ${bestAuto.k2} Sat dağılımı risk-ayarlı olarak daha verimli (+$${bestAuto.cashOnlyProfitUsd.toFixed(2)}).`
        );
      }
      agentBetterAlt = {
        k1: bestAuto.k1,
        k2: bestAuto.k2,
        netProfitUsd: bestAuto.cashOnlyProfitUsd,
        profitDiff,
        daysDiff,
        reason
      };
    }
  }

  // Head-to-head proof vs 1->1 single-pair baseline (separates Leg 2 exit time from Leg 1!)
  let vsSingle = null;
  if (baseline11 && (selected.k1 > 1 || selected.k2 > 1)) {
    const profitDelta = Math.round((selected.cashOnlyProfitUsd - baseline11.cashOnlyProfitUsd) * 100) / 100;
    const daysSaved = Math.max(0, baseline11.maxDays - selected.maxDays);
    const exitDaysSaved = Math.max(0, baseline11.extraLeg2Days - selected.extraLeg2Days);
    const slipSavedPct =
      baseline11.totalSlippagePct > 0
        ? Math.max(0, Math.round((1 - selected.totalSlippagePct / baseline11.totalSlippagePct) * 100))
        : 0;
    const riskReductionPct =
      baseline11.risk.sigma14dPct > 0
        ? Math.max(0, Math.round((1 - selected.risk.sigma14dPct / baseline11.risk.sigma14dPct) * 100))
        : 0;
    vsSingle = {
      singleQ2: baseline11.totalQ2,
      singleProfitUsd: baseline11.cashOnlyProfitUsd,
      profitDelta,
      daysSaved,
      exitDaysSaved,
      slipSavedPct,
      riskReductionPct
    };
  }

  const rationale = filters.objective === 'stress'
    ? bi('Ranked by cash remaining under price stress.', 'Sıralamada fiyat düşüşü sonrası nakit sonucu esas alındı.')
    : bi('Ranked by estimated cash profit after fees and slippage.', 'Sıralamada komisyon ve fiyat kayması sonrası nakit kâr esas alındı.');

  return {
    plan: selected,
    baseline11,
    vsSingle,
    agentBetterAlt,
    rationale
  };
}

/**
 * SPREAD Agent V9 — Head-to-Head Single vs. Multi-Item Basket Meta-Arbitrator!
 *
 * Always evaluates BOTH Single Mode (1 -> 1) and Basket Mode (Multi-Item) side-by-side using
 * exact Profit, 500-Trial EV, CVaR 5% Crash Floor, Directional Liquidity Velocity, and
 * Order-Book Absorption (days of total market volume) so the Agent can honestly tell the trader:
 *   - 'PREFER_SINGLE': Single beats Basket by a significant margin AND both legs are genuinely fast/high-volume!
 *   - 'PREFER_BASKET': Basket beats Single via idle-cash deployment, order-book queue rescue, or crash protection!
 *   - 'BALANCED_TRADEOFF': Both are close; shows transparent side-by-side pros/cons with zero nagging!
 *   - 'SINGLE_ONLY': Budget or market naturally favors 1 -> 1 (no multi-item basket formed).
 */
export function evaluateModeArbitration(singlePair, basketRes, singleMc, basketMc, capitalUsd, opts = {}, formatMoneyFn = null) {
  const cap = Number(capitalUsd);
  if (!Number.isFinite(cap) || cap < 1) return null;
  const fmtUsd =
    typeof formatMoneyFn === 'function'
      ? formatMoneyFn
      : (v, withSign = false) => `${withSign ? (v >= 0 ? '+' : '-') : v < 0 ? '-' : ''}$${Math.abs(v).toFixed(2)}`;

  if (!singlePair || !basketRes || !basketRes.plan) {
    return {
      verdict: 'SINGLE_ONLY',
      profitGapUsd: 0,
      profitGapPct: 0,
      singleBanner: null,
      basketBanner: null,
      togglePill: '',
      togglePillCls: ''
    };
  }

  const bp = basketRes.plan;
  if (bp.k1 <= 1 && bp.k2 <= 1) {
    return {
      verdict: 'SINGLE_ONLY',
      profitGapUsd: 0,
      profitGapPct: 0,
      singleBanner: null,
      basketBanner: null,
      togglePill: '',
      togglePillCls: ''
    };
  }

  const isCSFloat = opts.marketplace !== 'YOUPIN';
  const l1Item = singlePair.leg1.item;
  const l2Item = singlePair.leg2.item;
  const l1Vel = singlePair.leg1.vel;
  const l2Vel = singlePair.leg2.vel;
  const q1 = singlePair.c1.q1;
  const q2 = singlePair.c1.q2;

  // 1. Exact Leg 1 Steam Liquidity Clearance Audit (V11.1 Real Steam 7d/30d History Aware)
  const isL1SteamZeroTrap = Boolean(
    l1Item?.stHist
      ? (Number(l1Vel?.st7 ?? l1Item.st7) || 0) <= 4 && (l1Vel?.steamBidAskPct || 0) < 94
      : l1Item?.st24Checked && Number(l1Item.st24) === 0 && (l1Vel?.steamBidAskPct || 0) < 92
  );
  const l1Daily = l1Item?.stHist
    ? Math.max(0.08, ((Number(l1Vel?.st7 ?? l1Item.st7) || 0) / 7) * 0.65 + ((Number(l1Vel?.st30 ?? l1Item.st30) || 0) / 30) * 0.35)
    : l1Item?.st24Checked
      ? Math.max(0.15, Number(l1Item.st24) || 0)
      : Math.max(0.3, Number(l1Vel?.estDailySales) || 0.5);
  const l1DaysOfVol = Math.round((q1 / Math.max(0.15, l1Daily)) * 10) / 10;
  const l1Fast =
    !isL1SteamZeroTrap &&
    (l1Vel?.tier === 'A' || l1Vel?.tier === 'B') &&
    (q1 <= 2 || l1DaysOfVol <= 2.6 || (l1Daily >= 4 && l1DaysOfVol <= 3.0));

  // 2. Exact Leg 2 Cashout Market Absorption Audit (e.g. 24x-32x on a 100+/wk, 20+/day skin = ultra-liquid!)
  const l2Sold7d =
    isCSFloat && l2Item?.cfLive
      ? Number(l2Item.cf7) || 0
      : Math.max(Number(l2Vel?.sold7d) || 0, Math.round((Number(l2Vel?.estDailySales) || 0) * 7));
  const l2Daily =
    isCSFloat && l2Item?.cfLive
      ? Math.max(0.35, Number(l2Item.cf24) || 0, (Number(l2Item.cf7) || 0) / 7)
      : Math.max(0.35, Number(l2Vel?.estDailySales) || 0.5, l2Sold7d / 7);
  const l2DaysOfVol = Math.round((q2 / Math.max(0.35, l2Daily)) * 10) / 10;
  const l2SuperLiquid =
    (l2Vel?.tier === 'A' || (l2Vel?.tier === 'B' && l2Sold7d >= 55)) &&
    (q2 <= 10 || (l2Sold7d >= 65 && l2DaysOfVol <= 2.8) || (l2Daily >= 12 && l2DaysOfVol <= 2.8));
  const l2Congested = !l2SuperLiquid && (q2 >= 14 || l2DaysOfVol >= 3.2);

  // 3. Head-to-Head Quantitative Deltas (+ = Single leads, - = Basket leads)
  const singleProfitUsd = Math.round((singlePair.c1.cashOnlyProfitUsd ?? singlePair.c1.netProfit ?? 0) * 100) / 100;
  const basketProfitUsd = Math.round((bp.cashOnlyProfitUsd ?? bp.netProfitUsd ?? 0) * 100) / 100;
  const profitGapUsd = Math.round((singleProfitUsd - basketProfitUsd) * 100) / 100;
  const profitGapPct = Math.round(((profitGapUsd / cap) * 100) * 10) / 10;

  const evSingle = singleMc?.evProfitUsd ?? singleProfitUsd;
  const evBasket = basketMc?.evProfitUsd ?? basketProfitUsd;
  const evGapUsd = Math.round((evSingle - evBasket) * 100) / 100;

  const cvarSingle = singleMc?.cvar5ProfitUsd ?? 0;
  const cvarBasket = basketMc?.cvar5ProfitUsd ?? 0;
  const cvarGapUsd = Math.round((cvarSingle - cvarBasket) * 100) / 100;

  const floorSingle = singlePair.instantFloorProfit ?? 0;
  const floorBasket = bp.instantFloorProfitUsd ?? 0;
  const floorGapUsd = Math.round((floorSingle - floorBasket) * 100) / 100;

  const singleMaxDays = singlePair.reality?.maxDays || 16;
  const basketMaxDays = bp.maxDays || 16;
  const daysSavedByBasket = singleMaxDays - basketMaxDays;

  const singleSigma = singleMc?.sigma14dPct || 8;
  const basketSigma = basketMc?.sigma14dPct || bp.risk?.sigma14dPct || 8;
  const volCutPct = singleSigma > 0 ? Math.max(0, Math.round((1 - basketSigma / singleSigma) * 100)) : 0;
  const idleCashSavedUsd = Math.round(((singlePair.c1.cashLeftAfterLeg1 || 0) - (bp.idleCashUsd || 0)) * 100) / 100;

  // 4. High-Signal Arbitrator Decision Logic (Strict thresholds -> Zero Spam, Maximum Trust!)
  const sigProfitThreshold = Math.max(12, cap * 0.018); // e.g. $12 on $200-$650, $16.20 on $900, $27 on $1500
  const sigEvThreshold = Math.max(8, cap * 0.012);
  const basketProfitWinThresh = Math.max(10, cap * 0.015);

  const l2PaceStr = bi(
    `${Math.round(l2Sold7d)}/wk (~${Math.round(l2Daily)}/day)`,
    `haftada ${Math.round(l2Sold7d)} (~${Math.round(l2Daily)}/gün)`
  );

  let verdict = 'BALANCED_TRADEOFF';
  let singleBanner = null;
  let basketBanner = null;
  let togglePill = '';
  let togglePillCls = 'is-balanced';

  const singleStrictlyDominates =
    profitGapUsd >= sigProfitThreshold &&
    evGapUsd >= sigEvThreshold &&
    l1Fast &&
    l2SuperLiquid &&
    daysSavedByBasket <= 3;

  const basketProfitWin = profitGapUsd <= -basketProfitWinThresh;
  const basketQueueRescue =
    (l2Congested || !l1Fast) &&
    daysSavedByBasket >= 2 &&
    profitGapUsd <= Math.max(18, cap * 0.025);
  const basketCrashShield =
    (cvarGapUsd <= -Math.max(15, cap * 0.02) || volCutPct >= 18) &&
    profitGapUsd <= Math.max(10, cap * 0.015);

  if (singleStrictlyDominates) {
    verdict = 'PREFER_SINGLE';
    togglePill = bi(
      `⚡ Agent: Single Mode (${fmtUsd(profitGapUsd, true)})`,
      `⚡ Agent: Tekli Mod (${fmtUsd(profitGapUsd, true)})`
    );
    togglePillCls = 'is-single';

    const l1Note =
      q1 <= 2
        ? bi(`${q1}x ${l1Item.n} sells fast on Steam`, `${q1}x ${l1Item.n} Steam'de hızlı satılıyor`)
        : bi(`${q1}x ${l1Item.n} clears in ~${l1DaysOfVol}d on Steam`, `${q1}x ${l1Item.n} Steam'de ~${l1DaysOfVol}G hacimde eriyor`);

    basketBanner = {
      tone: 'is-single-win',
      title: bi(
        `Agent Advice: Closing Basket Mode earns ${fmtUsd(profitGapUsd, true)} (+${profitGapPct.toFixed(1)}% ROI) more!`,
        `SPREAD Agent Tavsiyesi: Sepeti kapatıp Tekli Moda geçmek ${fmtUsd(profitGapUsd, true)} (+%${profitGapPct.toFixed(1)} ROI) daha kârlı!`
      ),
      detail: bi(
        `${l1Note}, and Step 2 (${q2}x ${l2Item.n}) moves ${l2PaceStr} (~${l2DaysOfVol}d volume) — no need to split and sacrifice profit.`,
        `${l1Note} ve 2. adımdaki ${q2}x ${l2Item.n} ${l2PaceStr} satılan (~${l2DaysOfVol}G hacim) çok popüler bir eşya; kârdan feragat edip sepet bölmeye gerek yok.`
      ),
      ctaLabel: bi(
        `Switch to Single Mode (${fmtUsd(singleProfitUsd, true)}) →`,
        `Tekli Moda Geç (${fmtUsd(singleProfitUsd, true)}) →`
      ),
      targetSplitMode: false
    };

    singleBanner = {
      tone: 'is-confirmed',
      title: bi(
        `Smart Mode Verified: Single Mode beats Basket by ${fmtUsd(profitGapUsd, true)} here — no split needed.`,
        `Akıllı Mod Onayı: Tekli Mod şu an Sepet Modu'ndan ${fmtUsd(profitGapUsd, true)} daha kârlı — sepete gerek yok.`
      ),
      detail: bi(
        `Exit skin (${q2}x ${l2Item.n}) sells ${l2PaceStr} (~${l2DaysOfVol}d volume), so 1 clean exit clears fast without diluting profit.`,
        `Çıkış eşyası (${q2}x ${l2Item.n}) ${l2PaceStr} satıldığı için (~${l2DaysOfVol}G hacim) kârı düşürmeden tek eşyada hızla nakde döner.`
      ),
      ctaLabel: bi(`Compare Basket (${fmtUsd(basketProfitUsd, true)})`, `Sepeti Gör (${fmtUsd(basketProfitUsd, true)})`),
      targetSplitMode: true
    };
  } else if (basketProfitWin || basketQueueRescue || basketCrashShield) {
    verdict = 'PREFER_BASKET';
    const extraUsd = Math.abs(profitGapUsd);
    togglePill = basketProfitWin
      ? bi(`⚡ Agent: Basket (${fmtUsd(extraUsd, true)})`, `⚡ Agent: Sepet (${fmtUsd(extraUsd, true)})`)
      : daysSavedByBasket >= 2
        ? bi(`⚡ Agent: Basket (-${daysSavedByBasket}d faster)`, `⚡ Agent: Sepet (-${daysSavedByBasket}G hızlı)`)
        : bi(`⚡ Agent: Basket (-${volCutPct}% risk)`, `⚡ Agent: Sepet (-%${volCutPct} risk)`);
    togglePillCls = 'is-basket';

    const whyParts = [];
    if (basketProfitWin) {
      whyParts.push(
        bi(
          `earns ${fmtUsd(extraUsd, true)} more${idleCashSavedUsd >= 20 ? ` by deploying ${fmtUsd(idleCashSavedUsd)} idle cash` : ''}`,
          `${idleCashSavedUsd >= 20 ? `boşta kalan ${fmtUsd(idleCashSavedUsd)} nakdi değerlendirip ` : ''}${fmtUsd(extraUsd, true)} daha fazla kâr üretir`
        )
      );
    }
    if (daysSavedByBasket >= 2) {
      whyParts.push(
        bi(
          `cuts sell wait by ${daysSavedByBasket}d via ${bp.k2} parallel books`,
          `${bp.k2} paralel çıkışla bekleme süresini ${daysSavedByBasket} gün kısaltır`
        )
      );
    }
    if (l2Congested) {
      whyParts.push(
        bi(
          `avoids dumping ${q2}x into one skin (${l2DaysOfVol}d of volume)`,
          `tek skine ${q2}x yığmayı (${l2DaysOfVol}G piyasa hacmi) önler`
        )
      );
    }
    if (volCutPct >= 15) {
      whyParts.push(bi(`lowers 7D hold risk by ${volCutPct}%`, `7G fiyat riskini %${volCutPct} azaltır`));
    }
    if (cvarGapUsd <= -15) {
      whyParts.push(
        bi(`lifts worst-5% CVaR floor by ${fmtUsd(Math.abs(cvarGapUsd), true)}`, `en kötü %5 CVaR tabanını ${fmtUsd(Math.abs(cvarGapUsd), true)} güçlendirir`)
      );
    }

    singleBanner = {
      tone: 'is-basket-win',
      title: bi(
        `Agent Advice: Multi-Item Basket (${bp.k1} → ${bp.k2}) is stronger at this budget!`,
        `SPREAD Agent Tavsiyesi: Bu bütçede Sepet Modu (${bp.k1} Al → ${bp.k2} Sat) daha mantıklı!`
      ),
      detail: bi(
        `Basket Mode (${fmtUsd(basketProfitUsd, true)}): ${whyParts.join(' • ')}.`,
        `Sepet Modu (${fmtUsd(basketProfitUsd, true)}): ${whyParts.join(' • ')}.`
      ),
      ctaLabel: bi(
        `Open Basket Mode (${fmtUsd(basketProfitUsd, true)}) →`,
        `Sepet Modunu Aç (${fmtUsd(basketProfitUsd, true)}) →`
      ),
      targetSplitMode: true
    };

    basketBanner = {
      tone: 'is-confirmed',
      title: bi(
        `Smart Mode Verified: Basket Mode (${bp.k1} → ${bp.k2}) outperforms Single Mode here.`,
        `Akıllı Mod Onayı: Sepet Modu (${bp.k1} Al → ${bp.k2} Sat) şu an Tekli Moddan daha avantajlı.`
      ),
      detail: bi(
        `vs Single Mode (${fmtUsd(singleProfitUsd, true)}): ${whyParts.join(' • ')}.`,
        `Tekli Moda göre (${fmtUsd(singleProfitUsd, true)}): ${whyParts.join(' • ')}.`
      ),
      ctaLabel: bi(`Compare Single (${fmtUsd(singleProfitUsd, true)})`, `Tekliyi Gör (${fmtUsd(singleProfitUsd, true)})`),
      targetSplitMode: false
    };
  } else {
    verdict = 'BALANCED_TRADEOFF';
    togglePill = bi('⚖ Single ≈ Basket', '⚖ Tekli ≈ Sepet');
    togglePillCls = 'is-balanced';

    const singleDetail =
      profitGapUsd > 0
        ? bi(
          `Basket (${bp.k1} → ${bp.k2}) returns ${fmtUsd(basketProfitUsd, true)} (${fmtUsd(-profitGapUsd, true)} vs Single)${volCutPct >= 8 ? ` with ${volCutPct}% lower 7D risk` : ''}${daysSavedByBasket >= 1 ? ` & ${daysSavedByBasket}d faster exit` : ''}.`,
          `Sepet (${bp.k1} Al → ${bp.k2} Sat) ${fmtUsd(basketProfitUsd, true)} verir (${fmtUsd(-profitGapUsd, true)} fark)${volCutPct >= 8 ? ` • 7G riski %${volCutPct} daha düşük` : ''}${daysSavedByBasket >= 1 ? ` • ${daysSavedByBasket}G daha hızlı` : ''}.`
        )
        : bi(
          `Basket (${bp.k1} → ${bp.k2}) returns ${fmtUsd(basketProfitUsd, true)} (${fmtUsd(Math.abs(profitGapUsd), true)} extra) with parallel diversification.`,
          `Sepet (${bp.k1} Al → ${bp.k2} Sat) paralel bölünmeyle ${fmtUsd(basketProfitUsd, true)} (${fmtUsd(Math.abs(profitGapUsd), true)} ek kâr) sunuyor.`
        );

    const basketDetail =
      profitGapUsd > 0
        ? bi(
          `Single Mode (${q1}x → ${q2}x) returns ${fmtUsd(singleProfitUsd, true)} (${fmtUsd(profitGapUsd, true)} higher), while Basket reduces concentration & slippage.`,
          `Tekli Mod (${q1}x → ${q2}x) ${fmtUsd(singleProfitUsd, true)} (${fmtUsd(profitGapUsd, true)} daha yüksek) sunar; Sepet Modu ise riski ve kaymayı böler.`
        )
        : bi(
          `Single Mode returns ${fmtUsd(singleProfitUsd, true)} in 1 clean pair; Basket spreads risk across ${bp.k1 + bp.k2} skins.`,
          `Tekli Mod tek çiftte ${fmtUsd(singleProfitUsd, true)} sunar; Sepet Modu riski ${bp.k1 + bp.k2} farklı skine yayar.`
        );

    singleBanner = {
      tone: 'is-tradeoff',
      title: bi('Head-to-Head Mode Check (Balanced)', 'Tekli vs. Sepet Kıyaslaması (Dengeli)'),
      detail: singleDetail,
      ctaLabel: bi(`Inspect Basket (${fmtUsd(basketProfitUsd, true)}) →`, `Sepette Gör (${fmtUsd(basketProfitUsd, true)}) →`),
      targetSplitMode: true
    };
    basketBanner = {
      tone: 'is-tradeoff',
      title: bi('Head-to-Head Mode Check (Balanced)', 'Tekli vs. Sepet Kıyaslaması (Dengeli)'),
      detail: basketDetail,
      ctaLabel: bi(`Inspect Single (${fmtUsd(singleProfitUsd, true)}) →`, `Teklide Gör (${fmtUsd(singleProfitUsd, true)}) →`),
      targetSplitMode: false
    };
  }

  return {
    verdict,
    profitGapUsd,
    profitGapPct,
    evGapUsd,
    cvarGapUsd,
    floorGapUsd,
    daysSavedByBasket,
    volCutPct,
    idleCashSavedUsd,
    l1Fast,
    l2SuperLiquid,
    l2Congested,
    l1Daily: Math.round(l1Daily * 10) / 10,
    l2Daily: Math.round(l2Daily * 10) / 10,
    l2Sold7d: Math.round(l2Sold7d),
    l1DaysOfVol,
    l2DaysOfVol,
    singleProfitUsd,
    basketProfitUsd,
    singleBanner,
    basketBanner,
    togglePill,
    togglePillCls
  };
}

/**
 * V6.1 Full Native Multi-Item Basket Trade Desk Calculator:
 * Produces the exact same metrics shape as computeLoopMetrics() for Hero Strip,
 * 14-Day Timeline, Leg 1/2 Breakdowns, 12-Cycle Compounding Chart/Table, and Heatmap!
 */
export function computeBasketLoopMetrics(params) {
  const {
    capitalUsd = 200,
    leg1Lines = [],
    leg2Lines = [],
    buyFeePct = 0,
    sellFeePct = 2.0,
    withdrawFeePct = 0,
    steamFeeMode = 'EXACT_VALVE',
    steamCustomFeePct = 13.04
  } = params;

  const cap0 = Math.max(0, Number(capitalUsd) || 0);

  const l1Eval = leg1Lines.map((line) => {
    const qty = Math.max(0, Math.floor(Number(line.qty) || 0));
    const marketUsd = Math.max(0, Number(line.marketUsd) || 0);
    const steamUsd = Math.max(0, Number(line.steamUsd) || 0);
    const effBuy = calcEffectiveBuyUsd(marketUsd, buyFeePct);
    const netSteam = calcNetSteamUsd(steamUsd, steamFeeMode, steamCustomFeePct);
    const exactFee = calcExactValveSteamFee(steamUsd);
    const spentUsd = qty * effBuy;
    const grossSteamUsd = qty * steamUsd;
    const steamEarnedUsd = qty * netSteam;
    const m1Line = effBuy > 0 ? netSteam / effBuy : 0;
    return {
      ...line,
      qty,
      marketUsd,
      steamUsd,
      effBuy,
      netSteam,
      exactFee,
      spentUsd,
      grossSteamUsd,
      steamEarnedUsd,
      m1: m1Line,
      profitPct: m1Line > 0 ? (m1Line - 1) * 100 : -100
    };
  });

  const l2Eval = leg2Lines.map((line) => {
    const qty = Math.max(0, Math.floor(Number(line.qty) || 0));
    const steamUsd = Math.max(0, Number(line.steamUsd) || 0);
    const marketUsd = Math.max(0, Number(line.marketUsd) || 0);
    const netSell = calcNetSellUsd(marketUsd, sellFeePct, withdrawFeePct);
    const steamSpentUsd = qty * steamUsd;
    const cashReturnUsd = qty * netSell;
    const m2Line = steamUsd > 0 ? netSell / steamUsd : 0;
    return {
      ...line,
      qty,
      steamUsd,
      marketUsd,
      netSell,
      steamSpentUsd,
      cashReturnUsd,
      m2: m2Line,
      lossPct: m2Line > 0 ? (1 - m2Line) * 100 : 100
    };
  });

  const totalQ1 = l1Eval.reduce((a, l) => a + l.qty, 0);
  const totalSpent1 = l1Eval.reduce((a, l) => a + l.spentUsd, 0);
  const totalGrossSteam1 = l1Eval.reduce((a, l) => a + l.grossSteamUsd, 0);
  const totalSteamEarned1 = l1Eval.reduce((a, l) => a + l.steamEarnedUsd, 0);
  const totalSteamFeeUsd = Math.max(0, totalGrossSteam1 - totalSteamEarned1);
  const weightedSteamFeePct = totalGrossSteam1 > 0 ? (totalSteamFeeUsd / totalGrossSteam1) * 100 : 13.04;
  const anyMinFeeTrap = l1Eval.some((l) => l.qty > 0 && l.exactFee.isMinFeeTrap);

  const totalQ2 = l2Eval.reduce((a, l) => a + l.qty, 0);
  const totalSteamSpent2 = l2Eval.reduce((a, l) => a + l.steamSpentUsd, 0);
  const totalCashReturn2 = l2Eval.reduce((a, l) => a + l.cashReturnUsd, 0);

  const m1 = totalSpent1 > 0 ? totalSteamEarned1 / totalSpent1 : 0;
  const leg1ProfitPct = m1 > 0 ? (m1 - 1) * 100 : 0;
  const m2 = totalSteamSpent2 > 0 ? totalCashReturn2 / totalSteamSpent2 : 0;
  const conversionLossPct = m2 > 0 ? (1 - m2) * 100 : 100;

  const mCycle = m1 * m2;
  const netCycleRoiPct = (mCycle - 1) * 100;
  const breakEvenLossLimitPct = m1 > 0 ? (1 - 1 / m1) * 100 : 0;
  const marginOfSafetyPct = breakEvenLossLimitPct - conversionLossPct;

  // Weighted representative unit prices for sensitivity heatmap compatibility
  const pM1Usd = totalQ1 > 0 ? totalSpent1 / totalQ1 / (1 + buyFeePct / 100) : 0;
  const pS1Usd = totalQ1 > 0 ? totalGrossSteam1 / totalQ1 : 0;
  const pS2Usd = totalQ2 > 0 ? totalSteamSpent2 / totalQ2 : 0;
  const sellFactor = (1 - sellFeePct / 100) * (1 - withdrawFeePct / 100);
  const pM2Usd = totalQ2 > 0 && sellFactor > 0 ? totalCashReturn2 / totalQ2 / sellFactor : 0;

  const reserve = l1Eval.reduce((sum, l) => sum + slipCost(l.spentUsd, l.qty, l.depth, 1.8), 0);
  const exitSlip = params.useBuyOrderForLeg2 ? 0 : l2Eval.reduce((sum, l) => sum + slipCost(l.cashReturnUsd, l.qty, l.depth, 1.5), 0);
  const settlement = cashResult(cap0, totalSpent1, totalCashReturn2, reserve, exitSlip);
  const overBudgetUsd = Math.max(0, cents(totalSpent1 + reserve - cap0));
  const overSteamUsd = Math.max(0, cents(totalSteamSpent2 - totalSteamEarned1));

  // Cycle 1 exact + Cycles 2..12 realistic proportional integer basket compounding
  const realisticCycles = [];
  let cashWallet = cap0;
  let steamWallet = 0;

  for (let k = 1; k <= 12; k++) {
    let q1Cycle = 0;
    let spentM1 = 0;
    let steamEarned = 0;
    let q2Cycle = 0;
    let spentS2 = 0;
    let cashReturnM2 = 0;

    if (k === 1) {
      q1Cycle = totalQ1;
      spentM1 = totalSpent1;
      steamEarned = totalSteamEarned1;
      cashWallet -= spentM1;
      const cashLeftAfterLeg1 = cashWallet;
      steamWallet += steamEarned;
      const steamAfterLeg1 = steamWallet;

      q2Cycle = totalQ2;
      spentS2 = totalSteamSpent2;
      cashReturnM2 = totalCashReturn2;
      steamWallet -= spentS2;
      cashWallet += cashReturnM2;

      const steamCashEquiv = steamWallet * (m2 > 0 ? m2 : 0);
      const cashEquivPortfolio = cashWallet + steamCashEquiv;
      const netProfit = cashEquivPortfolio - cap0;
      const netRoiPct = cap0 > 0 ? (netProfit / cap0) * 100 : 0;
      const theoMult = Math.pow(Math.max(0, mCycle), k);
      const theoPortfolio = cap0 * theoMult;

      realisticCycles.push({
        ...settlement,
        cycle: k,
        days: 14,
        weeks: 2,
        q1: q1Cycle,
        spentM1,
        cashLeftAfterLeg1,
        steamAfterLeg1,
        q2: q2Cycle,
        spentS2,
        cashReturnM2,
        cashWallet,
        steamWallet,
        steamCashEquiv,
        cashEquivPortfolio,
        nominalPortfolio: cashWallet + steamWallet,
        netProfit,
        netRoiPct,
        theoMult,
        theoPortfolio,
        theoProfit: theoPortfolio - cap0,
        theoRoiPct: cap0 > 0 ? ((theoPortfolio - cap0) / cap0) * 100 : 0
      });
    } else {
      const availCash = Math.max(0, cashWallet);
      const l1Weights = l1Eval.map((l) => (totalSpent1 > 0 ? l.spentUsd / totalSpent1 : 1 / Math.max(1, l1Eval.length)));
      let remC = availCash;
      for (let i = 0; i < l1Eval.length; i++) {
        const l = l1Eval[i];
        if (l.effBuy <= 0) continue;
        const target = Math.min(remC, availCash * l1Weights[i]);
        const q = Math.floor(target / l.effBuy);
        q1Cycle += q;
        spentM1 += q * l.effBuy;
        steamEarned += q * l.netSteam;
        remC -= q * l.effBuy;
      }
      // Greedy pack leftover cash into cheapest affordable Leg 1 item
      const l1Cheap = [...l1Eval].filter((l) => l.effBuy > 0).sort((a, b) => a.effBuy - b.effBuy);
      for (const l of l1Cheap) {
        const extra = Math.floor(remC / l.effBuy);
        if (extra > 0) {
          q1Cycle += extra;
          spentM1 += extra * l.effBuy;
          steamEarned += extra * l.netSteam;
          remC -= extra * l.effBuy;
        }
      }
      cashWallet -= spentM1;
      const cashLeftAfterLeg1 = cashWallet;
      steamWallet += steamEarned;
      const steamAfterLeg1 = steamWallet;

      const availSteam = Math.max(0, steamWallet);
      const l2Weights = l2Eval.map((l) => (totalSteamSpent2 > 0 ? l.steamSpentUsd / totalSteamSpent2 : 1 / Math.max(1, l2Eval.length)));
      let remS = availSteam;
      for (let j = 0; j < l2Eval.length; j++) {
        const l = l2Eval[j];
        if (l.steamUsd <= 0) continue;
        const target = Math.min(remS, availSteam * l2Weights[j]);
        const q = Math.floor(target / l.steamUsd);
        q2Cycle += q;
        spentS2 += q * l.steamUsd;
        cashReturnM2 += q * l.netSell;
        remS -= q * l.steamUsd;
      }
      const l2Cheap = [...l2Eval].filter((l) => l.steamUsd > 0).sort((a, b) => a.steamUsd - b.steamUsd);
      for (const l of l2Cheap) {
        const extra = Math.floor(remS / l.steamUsd);
        if (extra > 0) {
          q2Cycle += extra;
          spentS2 += extra * l.steamUsd;
          cashReturnM2 += extra * l.netSell;
          remS -= extra * l.steamUsd;
        }
      }
      steamWallet -= spentS2;
      cashWallet += cashReturnM2;

      const steamCashEquiv = steamWallet * (m2 > 0 ? m2 : 0);
      const cashEquivPortfolio = cashWallet + steamCashEquiv;
      const netProfit = cashEquivPortfolio - cap0;
      const netRoiPct = cap0 > 0 ? (netProfit / cap0) * 100 : 0;
      const theoMult = Math.pow(Math.max(0, mCycle), k);
      const theoPortfolio = cap0 * theoMult;

      realisticCycles.push({
        cycle: k,
        days: k * 14,
        weeks: k * 2,
        q1: q1Cycle,
        spentM1,
        cashLeftAfterLeg1,
        steamAfterLeg1,
        q2: q2Cycle,
        spentS2,
        cashReturnM2,
        cashWallet,
        steamWallet,
        steamCashEquiv,
        cashEquivPortfolio,
        nominalPortfolio: cashWallet + steamWallet,
        netProfit,
        netRoiPct,
        theoMult,
        theoPortfolio,
        theoProfit: theoPortfolio - cap0,
        theoRoiPct: cap0 > 0 ? ((theoPortfolio - cap0) / cap0) * 100 : 0
      });
    }
  }

  return {
    isBasket: true,
    capitalUsd: cap0,
    pM1Usd,
    effPM1: calcEffectiveBuyUsd(pM1Usd, buyFeePct),
    pS1Usd,
    netS1: totalQ1 > 0 ? totalSteamEarned1 / totalQ1 : 0,
    exactSteamDetail: {
      buyerUsd: pS1Usd,
      netUsd: totalQ1 > 0 ? totalSteamEarned1 / totalQ1 : 0,
      totalFeeUsd: totalSteamFeeUsd,
      effectiveFeePct: weightedSteamFeePct,
      isMinFeeTrap: anyMinFeeTrap
    },
    m1,
    leg1ProfitPct,
    pS2Usd,
    pM2Usd,
    netM2: totalQ2 > 0 ? totalCashReturn2 / totalQ2 : 0,
    m2,
    conversionLossPct,
    mCycle,
    netCycleRoiPct,
    breakEvenLossLimitPct,
    marginOfSafetyPct,
    firstCycle: realisticCycles[0],
    realisticCycles,
    basketDetail: {
      leg1: l1Eval,
      leg2: l2Eval,
      totalSpent1,
      totalSteamEarned1,
      totalSteamSpent2,
      totalCashReturn2,
      overBudgetUsd,
      overSteamUsd
    }
  };
}

/**
 * Parallel Execution Reality & Risk Profiler for an Active Multi-Item Desk Basket
 */
export function estimateBasketReality(basketMetrics, leg1ItemsMap, leg2ItemsMap, opts = {}) {
  const bd = basketMetrics.basketDetail;
  const reasons = [];
  let maxExtraL1 = 0;
  let maxExtraL2 = 0;
  const l1RiskW = [];
  const l2RiskW = [];

  for (const line of bd.leg1) {
    const it = leg1ItemsMap.get(line.name.toLowerCase()) || null;
    const vel = computeVelocityProfile(it, opts.marketplace, 1);
    const fd = estimateLeg1FillDays(it, vel, line.qty);
    if (fd > maxExtraL1) maxExtraL1 = fd;
    if (it && (vel.tier === 'C' || vel.tier === 'D')) {
      reasons.push(
        bi(`Step 1 (${line.name}): ${vel.slowWarning || 'Moderate/slow Steam demand.'}`, `1. Adım (${line.name}): ${vel.slowWarning || 'Steam satış hızı orta/yavaş.'}`)
      );
    }
    l1RiskW.push({ weight: line.spentUsd, sigma: computeItemVolatility7d(it) });
  }

  for (const line of bd.leg2) {
    const it = leg2ItemsMap.get(line.name.toLowerCase()) || null;
    const vel = computeVelocityProfile(it, opts.marketplace, 2);
    const fd = estimateLeg2FillDays(it, vel, line.qty, opts.useBuyOrderForLeg2, opts.marketplace);
    if (fd > maxExtraL2) maxExtraL2 = fd;
    if (it && (vel.tier === 'C' || vel.tier === 'D')) {
      reasons.push(
        bi(`Step 2 (${line.name}): ${vel.slowWarning || 'Cashout may take extra days.'}`, `2. Adım (${line.name}): ${vel.slowWarning || 'Nakit dönüşü uzayabilir.'}`)
      );
    }
    l2RiskW.push({ weight: line.steamSpentUsd, sigma: computeItemVolatility7d(it) });
  }

  if (bd.overBudgetUsd > 0) {
    reasons.unshift(
      bi(
        `Basket buy cost exceeds budget by $${bd.overBudgetUsd.toFixed(2)} — raise budget or lower Step 1 qty.`,
        `Sepet alış tutarı bütçeyi $${bd.overBudgetUsd.toFixed(2)} aşıyor — bütçeyi artırın veya 1. adım adedini azaltın.`
      )
    );
  }
  if (bd.overSteamUsd > 0) {
    reasons.unshift(
      bi(
        `Step 2 exit basket costs $${bd.overSteamUsd.toFixed(2)} more than Step 1 Steam balance — reduce Step 2 qty.`,
        `2. Adım sepeti Steam bakiyesini $${bd.overSteamUsd.toFixed(2)} aşıyor — 2. adım adedini azaltın.`
      )
    );
  }

  const totalExtra = maxExtraL1 + maxExtraL2;
  const batchDelay = Math.max(0, Math.ceil(bd.totalSteamEarned1 / 2000) - 1);
  const minDays = 14 + Math.floor(totalExtra * 0.5) + batchDelay;
  const maxDays = 14 + Math.max(totalExtra, 1) + batchDelay;
  const risk = computePortfolioRisk(l1RiskW, l2RiskW, basketMetrics.firstCycle.cashOnlyRoiPct, basketMetrics.capitalUsd);

  let level = 'smooth';
  let pillCls = 'pill-mint';
  const k2Count = bd.leg2.length;
  let label = bi(
    `Parallel (~${minDays}–${maxDays}d • ${k2Count} Exits)`,
    `Paralel (~${minDays}–${maxDays}G • ${k2Count} Çıkış)`
  );

  if (bd.overBudgetUsd > 0 || bd.overSteamUsd > 0 || maxDays >= 28) {
    level = 'impractical';
    pillCls = 'pill-crimson';
    label = bi(`Check Basket (~${minDays}–${maxDays}d)`, `Sepeti Kontrol Et (~${minDays}–${maxDays}G)`);
  } else if (maxDays >= 20) {
    level = 'slow';
    pillCls = 'pill-amber';
    label = bi(`Extended (~${minDays}–${maxDays}d)`, `Süre Uzar (~${minDays}–${maxDays}G)`);
  } else if (totalExtra >= 2) {
    level = 'moderate';
    pillCls = 'pill-gold';
  }

  return {
    level,
    label,
    pillCls,
    minDays,
    maxDays,
    extraDays: totalExtra,
    estFillDays1: maxExtraL1,
    estFillDays2: maxExtraL2,
    storageUnits: 0,
    bookRatio1: 0,
    risk,
    reasons,
    needsUpperTierSuggestion: level === 'impractical' || level === 'slow'
  };
}

/**
 * SPREAD Agent V7 — Deterministic 500-Scenario Fat-Tail Correlated Monte Carlo Risk Engine
 *
 * Models real-world CS2 7+7D trade-hold risks that naive calculators ignore:
 *  - Fat-tail crash shocks (Student-t / negative skew for sudden Valve Armory / Major sale dips)
 *  - Cross-leg market correlation (rho = 0.45 between Step 1 Steam hold & Step 2 CSFloat hold)
 *  - Buff163 global mean-reversion drift (undervalued vs Buff -> positive drift; overpriced -> negative drift)
 *  - 30d momentum drift (penalizes falling items)
 *  - CSFloat Buy-Order floor cushion + Half-Kelly position sizing + Steam Buy-Gap / Craft-Skew warnings
 */
export function runMonteCarloSimulation({
  leg1Lines = [],
  leg2Lines = [],
  expectedProfitUsd = 0,
  capitalUsd = 200,
  execution = null,
  marketplace = 'CSFLOAT',
  trials = 500
}) {
  const cap = Math.max(1, Number(capitalUsd) || 200);
  // Idle cash is not exposed to price changes. Reusing a plan with a larger
  // reserve must not create a different dollar distribution.
  const invested = leg1Lines.reduce((sum, l) => sum + (l.spentUsd || 0) + (l.slippageUsd || 0), 0);
  const exposure = Math.min(cap, invested || cap);
  const baseRoiPct = (expectedProfitUsd / exposure) * 100;

  const l1W = leg1Lines.map((l) => ({
    weight: Math.max(0.01, l.spentUsd || 1),
    sigma: computeItemVolatility7d(l.item, l.m),
    item: l.item,
    m: l.m
  }));
  const l2W = leg2Lines.map((l) => ({
    weight: Math.max(0.01, l.steamCostUsd || l.steamSpentUsd || 1),
    sigma: computeItemVolatility7d(l.item, l.m),
    item: l.item,
    m: l.m
  }));

  const baseRisk = computePortfolioRisk(l1W, l2W, baseRoiPct, cap);
  let sig1 = Math.max(1.8, baseRisk.sigma1Pct);
  const sig2 = Math.max(1.8, baseRisk.sigma2Pct);

  // V8 Directional Risk + Steam Ask-Illusion + Buff163 Mean-Reversion Drift
  let driftPct = 0;
  const warnings = [];
  const totalW1 = l1W.reduce((a, x) => a + x.weight, 0) || 1;
  for (const x of l1W) {
    const w = x.weight / totalW1;
    const vsBuff = x.m?.vsBuffPct;
    if (vsBuff !== null && vsBuff !== undefined) {
      if (vsBuff <= -2) driftPct += Math.min(2.2, Math.abs(vsBuff) * 0.22) * w;
      else if (vsBuff >= 8) driftPct -= Math.min(4.5, (vsBuff - 4) * 0.35) * w;
    }
    if (x.m?.trendStatus === 'FALLING') driftPct -= 2.4 * w;
    if (x.item?.stHist) {
      const st7 = Number(x.item.st7) || 0;
      const st30 = Number(x.item.st30) || 0;
      const stLast = Number(x.item.stLast) || 0;
      const stReal = Number(x.item.stReal) || 0;
      const askRef = Number(x.item.stSellOrd) || Number(x.item.s) || 0;
      const askGap = stReal > 0 && askRef > stReal ? ((askRef - stReal) / stReal) * 100 : 0;
      if (st7 <= 4) {
        sig1 *= 1 + 0.28 * w;
        warnings.push(
          bi(
            `${x.item.n}: Real Steam 7d has only ${st7} sales (30d: ${st30})${stLast > 0 ? ` — last sale $${stLast.toFixed(2)}` : ''}${askGap >= 4 ? ` vs lowest ask $${askRef.toFixed(2)} (+${askGap.toFixed(1)}%)` : ''}; list near realistic clearing price ($${stReal.toFixed(2)}).`,
            `${x.item.n}: Gerçek Steam 7g sadece ${st7} satış (30g: ${st30})${stLast > 0 ? ` — son satış $${stLast.toFixed(2)}` : ''}${askGap >= 4 ? ` (en düşük ilan $${askRef.toFixed(2)}, +%${askGap.toFixed(1)} pahalı)` : ''}; gerçekçi satış ($${stReal.toFixed(2)}) hedefle.`
          )
        );
      } else if (askGap >= 5.5) {
        warnings.push(
          bi(
            `${x.item.n}: Steam lowest ask ($${askRef.toFixed(2)}) is +${askGap.toFixed(1)}% above real recent sales ($${stReal.toFixed(2)}); SPREAD priced Leg 1 at realistic clearing value.`,
            `${x.item.n}: Steam en düşük ilan ($${askRef.toFixed(2)}) gerçek son satışların ($${stReal.toFixed(2)}) +%${askGap.toFixed(1)} üstünde; SPREAD 1. adımı gerçekçi satıştan hesapladı.`
          )
        );
      }
    } else if (x.item?.st24Checked && x.item.st24 === 0) {
      sig1 *= 1 + 0.25 * w;
      const bo = Number(x.item.stBuyOrd) || 0;
      warnings.push(
        bi(
          `${x.item.n}: 0 Steam sales in last 24h${bo > 0 ? ` — instant Steam Buy Order is $${bo.toFixed(2)}` : ''}; expect extra Steam sell wait.`,
          `${x.item.n}: Steam'de son 24s'te 0 satış${bo > 0 ? ` — anında Steam alım emri $${bo.toFixed(2)}` : ''}; Steam satış beklemesi uzayabilir.`
        )
      );
    }
    if (marketplace !== 'YOUPIN' && x.item?.cfAvg7 > 0 && x.item?.cf > 0 && x.item.cfAvg7 > x.item.cf * 1.4) {
      warnings.push(
        bi(
          `${x.item.n}: CSFloat 7d avg ($${x.item.cfAvg7}) > floor ($${x.item.cf}) — sticker/float crafts present; buy clean floor.`,
          `${x.item.n}: CSFloat 7g ort ($${x.item.cfAvg7}) tabandan ($${x.item.cf}) yüksek — sticker/float craft yoğun, temiz taban ilan al.`
        )
      );
    }
    if (marketplace === 'YOUPIN' && x.item?.ypo > 0 && x.item?.yp > 0 && ((x.item.yp - x.item.ypo) / x.item.yp) * 100 > 8) {
      const sp = (((x.item.yp - x.item.ypo) / x.item.yp) * 100).toFixed(1);
      warnings.push(
        bi(
          `${x.item.n}: Youpin898 Ask/Bid gap is ${sp}% — consider placing a Youpin buy order instead of paying instant ask.`,
          `${x.item.n}: Youpin898 Ask/Bid farkı %${sp} — direkt ilan almak yerine Youpin alım emri (buy order) bırakabilirsin.`
        )
      );
    }
  }

  const totalW2 = l2W.reduce((a, x) => a + x.weight, 0) || 1;
  for (const x of l2W) {
    const w = x.weight / totalW2;
    if (x.m?.trendStatus === 'FALLING') driftPct -= 1.8 * w;
    const sRaw = Number(x.item?.s) || 0;
    const sUsed = Number(x.m?.steamUsd) || sRaw;
    const stBo = Number(x.item?.stBuyOrd) || 0;
    if (stBo > 0 && sUsed > 0 && ((sUsed - stBo) / sUsed) * 100 >= 2.5) {
      const savePct = (((sUsed - stBo) / sUsed) * 100).toFixed(1);
      warnings.push(
        bi(
          `${x.item.n}: Steam Buy Order ($${stBo.toFixed(2)}) is ${savePct}% cheaper than ask — place a Step 2 Buy Order for extra profit!`,
          `${x.item.n}: Steam Alım Emri ($${stBo.toFixed(2)}) ilandan %${savePct} ucuz — 2. adımda Emirle Al ile ekstra kâr yakala!`
        )
      );
    } else if (sRaw > 0 && sUsed > 0 && ((sRaw - sUsed) / sUsed) * 100 > 6.5) {
      const gap = (((sRaw - sUsed) / sUsed) * 100).toFixed(1);
      warnings.push(
        bi(
          `${x.item.n}: Instant Steam ask is +${gap}% above 7d avg — place a Steam Buy Order in Step 2.`,
          `${x.item.n}: Steam anlık fiyatı 7g ortalamadan +%${gap} yüksek — 2. adımda Steam Buy Order (alım emri) ile al.`
        )
      );
    }
  }

  // Seeded deterministic PRNG (Mulberry32) so numbers stay rock-steady on UI re-renders
  let seed = (Math.round(exposure * 100) ^ Math.round(sig1 * 1000) ^ (Math.round(sig2 * 1000) << 7) ^ 0x9e3779b9) >>> 0;
  const nextRand = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const randNormal = () => {
    const u1 = Math.max(1e-7, nextRand());
    const u2 = nextRand();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };

  const RHO_CROSS = 0.45;
  const sqrtOneMinusRho2 = Math.sqrt(1 - RHO_CROSS * RHO_CROSS);
  const outcomes = new Array(trials);
  let wins = 0;
  let sumProfit = 0;

  // Every tenth trial starts from the explicit execution stress scenario.
  // Its frequency is a scenario assumption, not an observed market probability.
  const stressedProfit = execution?.cashProfitUsd ?? execution?.profitUsd ?? expectedProfitUsd;

  for (let i = 0; i < trials; i++) {
    const z1 = randNormal();
    const z2 = RHO_CROSS * z1 + sqrtOneMinusRho2 * randNormal();
    // Fat-tail negative skew: 10% chance of market-wide Valve/Major shock (1.55x shock multiplier)
    const isTailEvent = i % 10 === 0;
    const tailScale = isTailEvent ? 1.55 : 0.94;
    const shock1 = z1 * sig1 * tailScale * (z1 < 0 ? 1.12 : 0.92);
    const shock2 = z2 * sig2 * tailScale * (z2 < 0 ? 1.1 : 0.94);

    const scenarioBase = isTailEvent ? Math.min(expectedProfitUsd, stressedProfit) : expectedProfitUsd;
    const simProfitUsd = Math.max(-exposure, scenarioBase + exposure * (driftPct + shock1 + shock2) / 100);
    outcomes[i] = simProfitUsd;
    sumProfit += simProfitUsd;
    if (simProfitUsd > 0) wins += 1;
  }

  outcomes.sort((a, b) => a - b);
  const evProfitUsd = Math.round((sumProfit / trials) * 100) / 100;
  const evRoiPct = Math.round(((evProfitUsd / cap) * 100) * 100) / 100;
  const popPct = Math.round(((wins / trials) * 100) * 10) / 10;

  // Expected Shortfall (CVaR 5%: average of the worst 5% crash trials)
  const tailN = Math.max(1, Math.floor(trials * 0.05));
  let tailSum = 0;
  for (let i = 0; i < tailN; i++) tailSum += outcomes[i];
  const cvar5ProfitUsd = Math.round((tailSum / tailN) * 100) / 100;
  const p90ProfitUsd = Math.round(outcomes[Math.min(trials - 1, Math.floor(trials * 0.9))] * 100) / 100;

  // Half-Kelly uses conditional win/loss magnitudes. An unobserved loss
  // in a finite simulation still gets one capital-loss stress observation.
  const gains = outcomes.reduce((sum, profit) => sum + Math.max(0, profit), 0);
  const losses = outcomes.reduce((sum, profit) => sum + Math.max(0, -profit), 0);
  const avgWin = wins > 0 ? gains / wins : 0;
  const avgLoss = (losses + exposure) / (trials - wins + 1);
  const pWin = wins / (trials + 1);
  const rawKelly = avgWin > 0 ? pWin - (1 - pWin) * avgLoss / avgWin : 0;
  const kellyPct = Math.round(Math.max(0, rawKelly) * 50);

  // Plain Risk Grade (A+ -> C)
  let riskGrade = 'B';
  let riskCls = 'pill-gold';
  let riskLabel = bi('Balanced Risk', 'Dengeli Risk');
  const strongEvidence = execution?.coveragePct >= 80 && execution?.cashCoveragePct >= 80 && stressedProfit > 0;
  if (strongEvidence && popPct >= 97 && cvar5ProfitUsd >= 0 && baseRisk.sigma14dPct <= 8.5) {
    riskGrade = 'A+';
    riskCls = 'pill-mint';
    riskLabel = bi('Resilient in model', 'Modelde dayanıklı');
  } else if (strongEvidence && popPct >= 92 && cvar5ProfitUsd >= -cap * 0.03) {
    riskGrade = 'A';
    riskCls = 'pill-mint';
    riskLabel = bi('Positive stress result', 'Pozitif stres sonucu');
  } else if (popPct >= 82) {
    riskGrade = 'B+';
    riskCls = 'pill-ice';
    riskLabel = stressedProfit <= 0 ? bi('Stress indicates loss', 'Streste zarar') : bi('Sensitive to prices', 'Fiyata duyarlı');
  } else if (popPct < 65) {
    riskGrade = 'C';
    riskCls = 'pill-amber';
    riskLabel = bi('Elevated Volatility', 'Yüksek Oynaklık');
  }

  return {
    trials,
    coveragePct: execution?.coveragePct ?? null,
    popPct,
    evProfitUsd,
    evRoiPct,
    cvar5ProfitUsd,
    p90ProfitUsd,
    sigma14dPct: baseRisk.sigma14dPct,
    driftPct: Math.round(driftPct * 100) / 100,
    kellyPct,
    riskGrade,
    riskCls,
    riskLabel,
    warnings: warnings.slice(0, 2)
  };
}

/**
 * SPREAD Agent V14 — Proportional Auto-Rebalancer for Active Multi-Item Desk Baskets!
 * When the user removes or adds a skin on the Trade Desk, scales the remaining items
 * PROPORTIONALLY according to their current spend shares to fill the freed budget (Leg 1)
 * or freed Steam Wallet (Leg 2), strictly respecting real liquidity capacity and zero budget/Steam overrun!
 */
export function rebalanceBasketLeg(leg1Lines, leg2Lines, targetLegNum, capitalUsd, opts, findItemFn) {
  const cap = Math.max(1, Number(capitalUsd) || 200);
  const fillRemaining = Boolean(opts?.fillRemainingBudget);
  const INTERACTIVE_MAX_QTY = 950;

  if (targetLegNum === 2) {
    if (!Array.isArray(leg2Lines) || leg2Lines.length === 0) return leg2Lines;
    let totalSteamUsd = 0;
    for (const l1 of leg1Lines || []) {
      const q = Math.max(0, Math.floor(Number(l1.qty) || 0));
      const netS = calcNetSteamUsd(Number(l1.steamUsd) || 0, opts.steamFeeMode, opts.steamCustomFeePct);
      totalSteamUsd += q * netS;
    }
    if (totalSteamUsd <= 0) return leg2Lines;

    const k = leg2Lines.length;
    const meta = leg2Lines.map((line) => {
      const catalogItem = typeof findItemFn === 'function' ? findItemFn(line.name) : null;
      const synthItem = catalogItem || { n: line.name, s: line.steamUsd, cf: line.marketUsd, yp: line.marketUsd, q: 120, v7: 15, v30: 60, mv: 60 };
      const safeCap = Math.max(0, getSaleCapacity(synthItem, opts.marketplace, 2).qty);
      const steamUsd = Math.max(0.01, Number(line.steamUsd) || 0.01);
      const netSell = calcNetSellUsd(Number(line.marketUsd) || 0, opts.sellFeePct, opts.withdrawFeePct);
      const m2 = steamUsd > 0 ? netSell / steamUsd : 0;
      const prevQty = Math.max(0, Math.floor(Number(line.qty) || 0));
      const prevSpend = (fillRemaining && prevQty === 0 ? 1 : prevQty) * steamUsd;
      return { line, steamUsd, capLimit: safeCap, safeCap, m2, prevSpend };
    });

    const sumPrev = meta.reduce((acc, x) => acc + x.prevSpend, 0);
    const shares = meta.map((x) => (sumPrev > 0 ? x.prevSpend / sumPrev : 1 / k));

    // Phase 1: Scale proportionally to each remaining item's target share of totalSteamUsd (within safe liquidity first)
    const qtys = meta.map((x, i) => {
      if (x.capLimit <= 0 || x.steamUsd > totalSteamUsd + 1e-8) return 0;
      return Math.min(x.capLimit, Math.floor((totalSteamUsd * shares[i] + 1e-8) / x.steamUsd));
    });

    let usedSteam = meta.reduce((acc, x, i) => acc + qtys[i] * x.steamUsd, 0);

    // Ensure every affordable item gets at least 1 unit if space allows
    for (let i = 0; i < k; i++) {
      if (qtys[i] === 0 && meta[i].capLimit >= 1 && usedSteam + meta[i].steamUsd <= totalSteamUsd + 1e-8) {
        qtys[i] = 1;
        usedSteam += meta[i].steamUsd;
      }
    }

    // Safety trim if floating-point rounding ever exceeded totalSteamUsd
    while (usedSteam > totalSteamUsd + 1e-8) {
      let dropIdx = -1;
      let maxOver = -Infinity;
      for (let i = 0; i < k; i++) {
        if (qtys[i] <= 0) continue;
        const over = (qtys[i] * meta[i].steamUsd) / totalSteamUsd - shares[i];
        if (over > maxOver) {
          maxOver = over;
          dropIdx = i;
        }
      }
      if (dropIdx < 0) break;
      qtys[dropIdx] -= 1;
      usedSteam -= meta[dropIdx].steamUsd;
    }

    const fillPassLeg2 = (limitFn) => {
      // Fast proportional jump for large leftover pools before unit-by-unit greedy fill
      const remStart = totalSteamUsd - usedSteam;
      if (remStart > 0.01) {
        for (let i = 0; i < k; i++) {
          const lim = limitFn(i);
          if (qtys[i] >= lim) continue;
          const targetTotal = Math.min(lim, Math.floor((totalSteamUsd * shares[i] + 1e-8) / meta[i].steamUsd));
          if (targetTotal > qtys[i]) {
            const maxAfford = Math.floor((totalSteamUsd - usedSteam + 1e-8) / meta[i].steamUsd);
            const add = Math.min(targetTotal - qtys[i], maxAfford);
            if (add > 0) {
              qtys[i] += add;
              usedSteam += add * meta[i].steamUsd;
            }
          }
        }
      }

      const maxIter = Math.min(2000, meta.reduce((acc, _, i) => acc + limitFn(i), 0) + 16);
      for (let iter = 0; iter < maxIter; iter++) {
        const rem = totalSteamUsd - usedSteam;
        let bestIdx = -1;
        let bestDeficit = Infinity;
        let bestM2 = -Infinity;
        for (let i = 0; i < k; i++) {
          if (qtys[i] >= limitFn(i)) continue;
          if (meta[i].steamUsd > rem + 1e-8) continue;
          const nextShare = ((qtys[i] + 1) * meta[i].steamUsd) / totalSteamUsd;
          const deficit = nextShare - shares[i];
          if (deficit < bestDeficit - 1e-6 || (Math.abs(deficit - bestDeficit) <= 1e-6 && meta[i].m2 > bestM2)) {
            bestDeficit = deficit;
            bestM2 = meta[i].m2;
            bestIdx = i;
          }
        }
        if (bestIdx < 0) break;
        qtys[bestIdx] += 1;
        usedSteam += meta[bestIdx].steamUsd;
      }
    };

    // Phase 2A: Fill within strict safe sale capacity first
    fillPassLeg2((i) => meta[i].safeCap);

    // Phase 2B (Interactive Trade Desk only): If Steam wallet still has freed room because all active items
    // already hit their strict 3-day cap, proportionally scale active items up to fill the wallet cleanly!
    if (fillRemaining) {
      for (let i = 0; i < k; i++) {
        if (qtys[i] === 0 && usedSteam + meta[i].steamUsd <= totalSteamUsd + 1e-8) {
          qtys[i] = 1;
          usedSteam += meta[i].steamUsd;
        }
      }
      fillPassLeg2(() => INTERACTIVE_MAX_QTY);
    }

    return leg2Lines.map((line, i) => ({ ...line, qty: qtys[i] }));
  }

  // Leg 1: Proportional cash budget scaling with exact slippage reserve guard
  if (!Array.isArray(leg1Lines) || leg1Lines.length === 0) return leg1Lines;
  const k = leg1Lines.length;
  const meta = leg1Lines.map((line) => {
    const found = typeof findItemFn === 'function' ? findItemFn(line.name) : null;
    const item = found || { n: line.name, q: 120, v7: 25, v30: 100, mv: 100 };
    const effBuy = Math.max(0.01, calcEffectiveBuyUsd(Number(line.marketUsd) || 0.01, opts.buyFeePct));
    const netSteam = calcNetSteamUsd(Number(line.steamUsd) || 0, opts.steamFeeMode, opts.steamCustomFeePct);
    const leg1ProfitPct = effBuy > 0 ? 100 * (netSteam / effBuy - 1) : -100;
    const depth = Number(item.q) || 0;
    const saleCap = Math.max(1, getSaleCapacity(item, opts.marketplace, 1).qty);
    const prevQty = Math.max(0, Math.floor(Number(line.qty) || 0));
    const safeCap = Math.min(INTERACTIVE_MAX_QTY, saleCap);
    const prevSpend = (fillRemaining ? Math.max(1, prevQty) : Math.min(prevQty, safeCap)) * effBuy;
    return { line, effBuy, leg1ProfitPct, depth, capLimit: safeCap, safeCap, prevSpend };
  });

  const lineTotalCost = (i, q) => {
    if (q <= 0) return 0;
    const spent = q * meta[i].effBuy;
    return spent + slipCost(spent, q, meta[i].depth, 1.8);
  };

  const sumPrev = meta.reduce((acc, x) => acc + x.prevSpend, 0);
  const shares = meta.map((x) => (sumPrev > 0 ? x.prevSpend / sumPrev : 1 / k));

  // Phase 1: Proportional target quantities per remaining item (within safe liquidity first)
  const qtys = meta.map((x, i) => {
    const targetUsd = cap * shares[i];
    let q = Math.min(x.safeCap, Math.floor((targetUsd + 1e-8) / x.effBuy));
    while (q > 0 && lineTotalCost(i, q) > targetUsd + 1e-8) q -= 1;
    return Math.max(0, q);
  });

  let usedCash = meta.reduce((acc, _, i) => acc + lineTotalCost(i, qtys[i]), 0);

  // Trim if combined slippage pushed total slightly over cap
  while (usedCash > cap + 1e-8) {
    let dropIdx = -1;
    let maxOver = -Infinity;
    for (let i = 0; i < k; i++) {
      if (qtys[i] <= 0) continue;
      const over = lineTotalCost(i, qtys[i]) / cap - shares[i];
      if (over > maxOver) {
        maxOver = over;
        dropIdx = i;
      }
    }
    if (dropIdx < 0) break;
    const before = lineTotalCost(dropIdx, qtys[dropIdx]);
    qtys[dropIdx] -= 1;
    usedCash -= before - lineTotalCost(dropIdx, qtys[dropIdx]);
  }

  // Ensure every affordable item gets at least 1 unit
  for (let i = 0; i < k; i++) {
    if (qtys[i] === 0 && (fillRemaining || meta[i].safeCap >= 1)) {
      const c1 = lineTotalCost(i, 1);
      if (usedCash + c1 <= cap + 1e-8) {
        qtys[i] = 1;
        usedCash += c1;
      }
    }
  }

  const fillPassLeg1 = (limitFn) => {
    const maxIter = Math.min(2000, meta.reduce((acc, _, i) => acc + limitFn(i), 0) + 16);
    for (let iter = 0; iter < maxIter; iter++) {
      const rem = cap - usedCash;
      let bestIdx = -1;
      let bestDeficit = Infinity;
      let bestPct = -Infinity;
      let bestDelta = 0;
      for (let i = 0; i < k; i++) {
        if (qtys[i] >= limitFn(i)) continue;
        const curCost = lineTotalCost(i, qtys[i]);
        const nextCost = lineTotalCost(i, qtys[i] + 1);
        const delta = nextCost - curCost;
        if (delta > rem + 1e-8) continue;
        const deficit = nextCost / cap - shares[i];
        if (deficit < bestDeficit - 1e-6 || (Math.abs(deficit - bestDeficit) <= 1e-6 && meta[i].leg1ProfitPct > bestPct)) {
          bestDeficit = deficit;
          bestPct = meta[i].leg1ProfitPct;
          bestIdx = i;
          bestDelta = delta;
        }
      }
      if (bestIdx < 0) break;
      qtys[bestIdx] += 1;
      usedCash += bestDelta;
    }
  };

  // Phase 2A: Proportional fill within strict safe sale capacity first
  fillPassLeg1((i) => meta[i].safeCap);

  // Phase 2B (Interactive Trade Desk only): If freed budget still remains because active items hit strict cap,
  // continue proportionally scaling active items up until cash budget (incl. slippage reserve) is cleanly utilized!
  if (fillRemaining) {
    fillPassLeg1(() => INTERACTIVE_MAX_QTY);
  }

  return leg1Lines.map((line, i) => ({ ...line, qty: qtys[i] }));
}

/**
 * SPREAD Agent V14 — Smart Replacement / Addition Suggester for Active Desk Baskets!
 * Recommends the top 4 liquid, high-margin replacement skins/cases for either Step 1 or Step 2,
 * strictly excluding items already on the desk AND any item the user just removed.
 */
export function suggestDeskReplacementItems(items, leg1Lines, leg2Lines, targetLegNum, capitalUsd, opts, excludeNames = []) {
  if (!Array.isArray(items) || !items.length) return [];
  const cap = Math.max(1, Number(capitalUsd) || 200);
  const isCSFloat = opts.marketplace !== 'YOUPIN';

  const blockedKeys = new Set();
  for (const row of [...(leg1Lines || []), ...(leg2Lines || [])]) {
    if (row?.name) blockedKeys.add(String(row.name).trim().toLowerCase());
  }
  for (const name of excludeNames || []) {
    if (name) blockedKeys.add(String(name).trim().toLowerCase());
  }

  let totalSteamEarned1 = 0;
  let currentLeg1Spent = 0;
  for (const l1 of leg1Lines || []) {
    const q = Math.max(0, Math.floor(Number(l1.qty) || 0));
    currentLeg1Spent += q * calcEffectiveBuyUsd(Number(l1.marketUsd) || 0, opts.buyFeePct);
    totalSteamEarned1 += q * calcNetSteamUsd(Number(l1.steamUsd) || 0, opts.steamFeeMode, opts.steamCustomFeePct);
  }
  let currentLeg2Spent = 0;
  for (const l2 of leg2Lines || []) {
    currentLeg2Spent += Math.max(0, Math.floor(Number(l2.qty) || 0)) * (Number(l2.steamUsd) || 0);
  }

  const basisUsd = targetLegNum === 1 ? cap : Math.max(totalSteamEarned1, cap);
  const freeUsd = targetLegNum === 1 ? Math.max(0, cap - currentLeg1Spent) : Math.max(0, totalSteamEarned1 - currentLeg2Spent);
  const curCount = targetLegNum === 1 ? (leg1Lines?.length || 1) : (leg2Lines?.length || 1);
  const targetSliceUsd = freeUsd >= Math.max(2, basisUsd * 0.14) ? freeUsd : basisUsd / Math.max(2, curCount + 1);
  const minUnitUsd = targetLegNum === 1
    ? (cap >= 400 ? 1.0 : cap >= 100 ? 0.25 : 0.08)
    : (basisUsd >= 400 ? 4.0 : basisUsd >= 100 ? 1.0 : 0.35);

  const scored = [];
  for (const item of items) {
    if (!item || item.sEst || item.st || item.sv || item.isGem || item.phPrem) continue;
    const key = bookKey(item);
    if (blockedKeys.has(key) || blockedKeys.has(String(item.n || '').trim().toLowerCase())) continue;
    const qDepth = Number(item.q) || 0;
    if (isCSFloat && qDepth < 15) continue;

    const m = evaluateItemMetrics(item, opts);
    if (!m.hasValidMarket || m.isSpiky || m.isAnomalySpread) continue;
    const vel = computeVelocityProfile(item, opts.marketplace, targetLegNum);
    if (vel.tier === 'D') continue;
    if (item.c === 'Capsule' && (item.v7 || 0) < 25 && (item.st7 || 0) < 25) continue;

    const saleCap = getSaleCapacity(item, opts.marketplace, targetLegNum);
    if (saleCap.qty <= 0) continue;

    if (targetLegNum === 1) {
      if (!m.canRecommendSteamSale) continue;
      if (m.leg1ProfitPct < 8 || m.leg1ProfitPct > 55) continue;
      if (m.effBuy < minUnitUsd || m.effBuy > Math.max(targetSliceUsd, cap * 0.65)) continue;
      const qty = Math.max(1, Math.min(saleCap.qty, Math.floor(targetSliceUsd / m.effBuy)));
      const fitCostUsd = qty * m.effBuy;
      const tierBonus = vel.tier === 'A' ? 12 : vel.tier === 'B' ? 6 : 0;
      const verifiedBonus = m.hasExactRecentSteamSale ? 5 : 0;
      const utilBonus = Math.min(8, (fitCostUsd / Math.max(1, targetSliceUsd)) * 8);
      const score = m.leg1ProfitPct + tierBonus + verifiedBonus + utilBonus;
      scored.push({
        item,
        m,
        vel,
        score,
        suggestedQty: qty,
        unitBuyUsd: cents(m.marketBuyUsd),
        unitSteamUsd: cents(m.steamSellUsd || m.steamUsd),
        unitSellUsd: cents(m.marketSellUsd),
        spreadPct: Math.round(m.leg1ProfitPct * 100) / 100,
        fitCostUsd: cents(fitCostUsd),
        category: item.c || 'Skin'
      });
    } else {
      if (vel.tier !== 'A' && vel.tier !== 'B') continue;
      if (vel.bidAskPct > 0 && vel.bidAskPct < (isCSFloat ? 86 : 88)) continue;
      if (m.leg2LossPct < 1.0 || m.leg2LossPct > 15.5) continue;
      if (m.steamUsd < minUnitUsd || m.steamUsd > Math.max(targetSliceUsd, basisUsd * 0.7)) continue;
      if (isRareTradeItem(item) && (basisUsd < 900 || saleCap.daily < 1)) continue;
      const qty = Math.max(1, Math.min(saleCap.qty, Math.floor(targetSliceUsd / m.steamUsd)));
      const fitCostUsd = qty * m.steamUsd;
      const tierBonus = vel.tier === 'A' ? 4.5 : 1.5;
      const utilBonus = Math.min(3.5, (fitCostUsd / Math.max(1, targetSliceUsd)) * 3.5);
      const score = -m.leg2LossPct + tierBonus + utilBonus + (vel.bidAskPct >= 92 ? 1.5 : 0);
      scored.push({
        item,
        m,
        vel,
        score,
        suggestedQty: qty,
        unitBuyUsd: cents(m.marketBuyUsd),
        unitSteamUsd: cents(m.steamUsd),
        unitSellUsd: cents(m.marketSellUsd),
        spreadPct: Math.round(m.leg2LossPct * 100) / 100,
        fitCostUsd: cents(fitCostUsd),
        category: item.c || 'Skin'
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);

  // Pick top 4 diverse suggestions (max 2 per category so user sees varied choices!)
  const picks = [];
  const catCount = new Map();
  for (const cand of scored) {
    if (picks.length >= 4) break;
    const c = catCount.get(cand.category) || 0;
    if (c >= 2 && scored.length > 6) continue;
    catCount.set(cand.category, c + 1);
    picks.push(cand);
  }
  return picks;
}

/**
 * SPREAD Agent V7 — Fixed / Owned Leg 1 Arbitrage Optimizer!
 * Given ANY custom Leg 1 skin(s) the user places on Step 1 (e.g. an owned ★ Karambit | Doppler FN),
 * computes the optimal single exit, parallel multi-skin exit basket (2-3 skins), and low-click exit,
 * complete with Direct CSFloat vs Steam Arbitrage check & 500-scenario Monte Carlo risk metrics!
 */
export function optimizeArbitrageForOwnedLeg1(items, leg1DeskLines, opts, capitalUsd, findItemFn) {
  if (!Array.isArray(items) || !Array.isArray(leg1DeskLines) || leg1DeskLines.length === 0) return null;
  const isCSFloat = opts.marketplace !== 'YOUPIN';

  opts = { ...opts, keepEntry: true };
  // Build exact Leg 1 lines preserving user's chosen skin(s), qty & prices
  const leg1Lines = leg1DeskLines
    .map((row) => {
      const q = Math.max(1, Math.floor(Number(row.qty) || 1));
      const buyUsd = Math.max(0.01, Number(row.marketUsd) || 0);
      const steamUsd = Math.max(0.03, Number(row.steamUsd) || 0);
      const found = typeof findItemFn === 'function' ? findItemFn(row.name) : null;
      const itemObj = found || {
        n: row.name,
        c: inferCatFallback(row.name),
        w: '',
        r: 'Covert',
        rc: '#eb4b4b',
        s: steamUsd,
        s7: steamUsd,
        s30: steamUsd,
        s90: steamUsd,
        cf: buyUsd,
        cfo: buyUsd * 0.93,
        q: 40,
        v7: 5,
        v30: 20,
        mv: 20
      };
      const effBuy = calcEffectiveBuyUsd(buyUsd, opts.buyFeePct);
      const netSteam = calcNetSteamUsd(steamUsd, opts.steamFeeMode, opts.steamCustomFeePct);
      const m1 = effBuy > 0 ? netSteam / effBuy : 0;
      const vel = computeVelocityProfile(itemObj, opts.marketplace, 1);
      const m = {
        ...(found ? evaluateItemMetrics(found, opts) : {}),
        marketBuyUsd: buyUsd,
        effBuy,
        steamUsd,
        steamSellUsd: steamUsd,
        netSteam,
        m1,
        leg1ProfitPct: (m1 - 1) * 100
      };
      return buildLeg1Line({ item: itemObj, m, vel, qty: Number(itemObj.q) || 40 }, q, opts);
    })
    .filter((l) => l.spentUsd > 0 && l.netSteamUsd > 0);

  if (leg1Lines.length === 0) return null;

  const totalSpent1 = leg1Lines.reduce((a, l) => a + l.spentUsd, 0);
  const effectiveCap = Math.max(Number(capitalUsd) || 0, totalSpent1 + leg1Lines.reduce((a, l) => a + l.slippageUsd, 0));
  const totalNetSteamUsd = leg1Lines.reduce((a, l) => a + l.netSteamUsd, 0);
  const directSellNetUsd = leg1Lines.reduce(
    (a, l) => a + l.qty * calcNetSellUsd(l.unitBuyUsd, opts.sellFeePct, opts.withdrawFeePct),
    0
  );

  // Gather eligible high-liquidity Leg 2 exit candidates (excluding estimated-Steam items!)
  const leg1Names = new Set(leg1Lines.map((l) => bookKey(l.item)));
  const tier = getCapitalTierInfo(effectiveCap);
  const l2Pool = [];
  for (const item of items) {
    if (item.sEst || item.st || item.sv || item.isGem || item.phPrem) continue;
    if (leg1Names.has(bookKey(item))) continue;
    const qty = Number(item.q) || 0;
    if (isCSFloat && qty < 14) continue;
    if (item.c === 'Capsule' && (item.v7 || 0) < 35) continue;

    const m = evaluateItemMetrics(item, opts);
    if (!m.hasValidMarket || m.isSpiky) continue;
    const vel = m.velocity;
    if (vel.tier !== 'A' && vel.tier !== 'B') continue;
    if (vel.isKnifeOrGlove && !(effectiveCap >= 1200 && vel.sold7d >= 6 && qty >= 45)) continue;
    if (vel.bidAskPct > 0 && vel.bidAskPct < (isCSFloat ? 86 : 88)) continue;
    if (m.leg2LossPct < 3.0 && !(vel.tier === 'A' && vel.mktVol >= 150 && m.leg2LossPct >= 0.5)) continue;
    if (m.leg2LossPct > 16.5) continue;
    if (m.steamUsd < Math.min(Math.max(tier.minL2Price * 0.65, totalNetSteamUsd / 55, 5), totalNetSteamUsd * 0.45)) continue;
    if (m.steamUsd > totalNetSteamUsd) continue;
    l2Pool.push({ item, m, vel: computeVelocityProfile(item, opts.marketplace, 2), qty });
  }

  if (l2Pool.length === 0) return null;

  const byLiquidity = [...l2Pool].map(x => ({ x, value: Math.min(totalNetSteamUsd, getSaleCapacity(x.item, opts.marketplace, 2).qty * x.m.steamUsd) * x.m.m2 }))
    .sort((a,b) => b.value - a.value).slice(0, 6).map(x => x.x);
  const byMargin = [...l2Pool]
    .sort((a, b) => {
      const sa = -a.m.leg2LossPct + (a.vel.tier === 'A' ? 2.6 : 0) + Math.min(2, a.vel.turnover30Pct / 20);
      const sb = -b.m.leg2LossPct + (b.vel.tier === 'A' ? 2.6 : 0) + Math.min(2, b.vel.turnover30Pct / 20);
      return sb - sa;
    })
    .slice(0, 14);

  const l2Ranked = [...new Set([...byLiquidity, ...byMargin])];
  const l2LowClickPool = [...l2Pool]
    .filter((x) => x.m.steamUsd >= Math.max(45, totalNetSteamUsd / 10))
    .sort((a, b) => a.m.leg2LossPct - b.m.leg2LossPct)
    .slice(0, 10);

  const plan1 = solveLeg2ForCount(l2Ranked, leg1Lines, effectiveCap, 1, opts, leg1Lines.length, 1);
  const plan2 = totalNetSteamUsd >= 80 ? solveLeg2ForCount(l2Ranked, leg1Lines, effectiveCap, 2, opts, leg1Lines.length, 2) : null;
  const plan3 = totalNetSteamUsd >= 220 ? solveLeg2ForCount(l2Ranked, leg1Lines, effectiveCap, 3, opts, leg1Lines.length, 3) : null;
  const lowClickPlan =
    l2LowClickPool.length > 0
      ? solveLeg2ForCount(l2LowClickPool, leg1Lines, effectiveCap, totalNetSteamUsd >= 500 && l2LowClickPool.length >= 2 ? 2 : 1, opts, leg1Lines.length, 0)
      : null;

  const attachMc = (plan, id, tag, title) => {
    if (!plan) return null;
    const mc = runMonteCarloSimulation({
      leg1Lines: plan.leg1Lines,
      leg2Lines: plan.leg2Lines,
      expectedProfitUsd: plan.cashOnlyProfitUsd,
      capitalUsd: effectiveCap,
      execution: plan.execution,
      marketplace: opts.marketplace
    });
    const extraVsDirectUsd = Math.round((plan.cashOnlyProfitUsd + totalSpent1 - directSellNetUsd) * 100) / 100;
    return { id, tag, title, plan, mc, extraVsDirectUsd };
  };

  // Pick best parallel split between k2=2 and k2=3
  const bestSplitRaw =
    plan2 && plan3 ? (plan3.basketScore > plan2.basketScore ? plan3 : plan2) : plan2 || plan3 || plan1;

  const options = [];
  const seenKeys = new Set();
  const pushOpt = (opt) => {
    if (!opt) return;
    const key = opt.plan.leg2Lines.map((l) => `${l.item.n}:${l.qty}`).join('|');
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    options.push(opt);
  };

  pushOpt(
    attachMc(
      bestSplitRaw,
      'AUTO_PARALLEL',
      bi(`AGENT PICK • ${bestSplitRaw?.k2 || 1} EXITS`, `AGENT ÖNERİSİ • ${bestSplitRaw?.k2 || 1} ÇIKIŞ`),
      bi('Optimal Parallel Cashout Plan', 'En Dengeli Paralel Çıkış Planı')
    )
  );
  pushOpt(
    attachMc(
      plan1,
      'SINGLE_BEST',
      bi('SINGLE EXIT', 'TEKLİ ÇIKIŞ'),
      bi('Simplest 1-Skin Cashout', 'Tek Skinle En Temiz Çıkış')
    )
  );
  if (lowClickPlan && lowClickPlan.totalQ2 <= 10) {
    pushOpt(
      attachMc(
        lowClickPlan,
        'LOW_CLICK',
        bi(`FEW ITEMS (${lowClickPlan.totalQ2}x)`, `AZ ADET (${lowClickPlan.totalQ2}x)`),
        bi('Minimal Trades / High-Ticket Exits', 'Az Tık · Üst Bant Çıkış')
      )
    );
  }

  if (options.length === 0) return null;
  const topOpt = options[0];

  return {
    effectiveCap,
    totalSpent1: Math.round(totalSpent1 * 100) / 100,
    totalNetSteamUsd: Math.round(totalNetSteamUsd * 100) / 100,
    directSellNetUsd: Math.round(directSellNetUsd * 100) / 100,
    beatsDirectSell: topOpt.extraVsDirectUsd > 0,
    topExtraVsDirectUsd: topOpt.extraVsDirectUsd,
    options
  };
}

function inferCatFallback(name) {
  if (String(name || '').startsWith('★') && /Gloves|Wraps/i.test(name)) return 'Gloves';
  if (String(name || '').startsWith('★')) return 'Knives';
  return 'Skin';
}

/**
 * SPREAD V14.2 — Auto-fit an existing Step 2 exit list into an updated Steam wallet balance
 * (e.g. after partial-fill reduction on Step 1). Scales quantities proportionally, drops
 * unaffordable items (qty === 0), and guarantees zero Steam overrun.
 */
export function autoFitLeg2ToSteamWallet(leg2Lines, targetSteamUsd, opts, findItemFn) {
  const wallet = Math.max(0, Number(targetSteamUsd) || 0);
  if (!Array.isArray(leg2Lines) || leg2Lines.length === 0 || wallet <= 0) {
    return {
      kept: [],
      dropped: Array.isArray(leg2Lines) ? leg2Lines.map((x) => ({ ...x })) : [],
      usedSteamUsd: 0,
      leftoverSteamUsd: cents(wallet),
      totalCashReturnUsd: 0
    };
  }

  const sellFee = Number(opts?.sellFeePct) || 0;
  const withdrawFee = Number(opts?.withdrawFeePct) || 0;

  // Separate immediately unaffordable items (> entire wallet) from affordable items
  const affordable = [];
  const dropped = [];
  for (const row of leg2Lines) {
    const sUsd = Math.max(0.01, Number(row.steamUsd) || 0);
    if (sUsd > wallet + 1e-8) {
      dropped.push({ ...row });
    } else {
      affordable.push({ ...row, steamUsd: sUsd, marketUsd: Math.max(0.01, Number(row.marketUsd) || 0.01) });
    }
  }

  if (affordable.length === 0) {
    return { kept: [], dropped, usedSteamUsd: 0, leftoverSteamUsd: cents(wallet), totalCashReturnUsd: 0 };
  }

  // Use a synthetic single-line Leg 1 whose exact net Steam equals `wallet` so rebalanceBasketLeg runs identically
  const synthL1 = [{ name: '__wallet__', qty: 1, marketUsd: 1, steamUsd: wallet }];
  const fakeOpts = { ...opts, steamFeeMode: 'CUSTOM', steamCustomFeePct: 0, fillRemainingBudget: true };
  let scaled = rebalanceBasketLeg(synthL1, affordable, 2, Math.max(1, wallet), fakeOpts, findItemFn);

  // Move any item that ended up at qty === 0 to dropped and refill remaining items cleanly
  const stillZero = scaled.filter((x) => (Number(x.qty) || 0) <= 0);
  if (stillZero.length > 0 && stillZero.length < scaled.length) {
    for (const z of stillZero) dropped.push(z);
    const survivors = scaled.filter((x) => (Number(x.qty) || 0) > 0);
    scaled = rebalanceBasketLeg(synthL1, survivors, 2, Math.max(1, wallet), fakeOpts, findItemFn);
  }

  const kept = scaled.filter((x) => (Number(x.qty) || 0) > 0);
  if (kept.length === 0) {
    // Fallback: buy as many units as fit of the cheapest affordable item
    const cheapest = [...affordable].sort((a, b) => a.steamUsd - b.steamUsd)[0];
    const q = Math.floor((wallet + 1e-8) / cheapest.steamUsd);
    if (q >= 1) {
      kept.push({ ...cheapest, qty: q });
      for (const a of affordable) {
        if (a !== cheapest) dropped.push(a);
      }
    }
  }

  let usedSteamUsd = 0;
  let totalCashReturnUsd = 0;
  for (const row of kept) {
    usedSteamUsd += row.qty * row.steamUsd;
    totalCashReturnUsd += row.qty * calcNetSellUsd(row.marketUsd, sellFee, withdrawFee);
  }

  return {
    kept,
    dropped,
    usedSteamUsd: cents(usedSteamUsd),
    leftoverSteamUsd: cents(Math.max(0, wallet - usedSteamUsd)),
    totalCashReturnUsd: cents(totalCashReturnUsd)
  };
}

/**
 * SPREAD V14.2 — Live Steam-Wallet Exit Recommender (Today's Economy Advisor)
 * Given ANY exact Steam Wallet balance (e.g. $16.85 after selling Step 1 on Steam),
 * returns up to 3 distinct, actionable live exit plans (Best Cash Mix, Single Clean Exit, Fastest Tier-A).
 */
export function recommendLiveExitsForSteamWallet(items, steamWalletUsd, opts, excludeNames = []) {
  const wallet = Number(steamWalletUsd) || 0;
  if (!Array.isArray(items) || items.length === 0 || wallet < 0.5) return [];

  const isCSFloat = opts?.marketplace !== 'YOUPIN';
  const sellFee = Number(opts?.sellFeePct) || (isCSFloat ? 2 : 1);
  const withdrawFee = Number(opts?.withdrawFeePct) || 0;
  const blocked = new Set((excludeNames || []).map((n) => String(n || '').trim().toLowerCase()));

  const minUnitUsd = wallet >= 400 ? 3.5 : wallet >= 80 ? 1.0 : wallet >= 20 ? 0.45 : 0.15;
  const pool = [];

  for (const item of items) {
    if (!item || item.sEst || item.st || item.sv || item.isGem || item.phPrem) continue;
    const key = bookKey(item);
    if (blocked.has(key) || blocked.has(String(item.n || '').trim().toLowerCase())) continue;
    const qDepth = Number(item.q) || 0;
    if (isCSFloat && qDepth < 12) continue;
    if (item.c === 'Capsule' && (item.v7 || 0) < 30 && (item.st7 || 0) < 30) continue;

    const m = evaluateItemMetrics(item, opts);
    if (!m.hasValidMarket || m.isSpiky) continue;
    const vel = computeVelocityProfile(item, opts?.marketplace || 'CSFLOAT', 2);
    if (vel.tier !== 'A' && vel.tier !== 'B') continue;
    if (isRareTradeItem(item) && (wallet < 900 || vel.sold7d < 6)) continue;
    if (vel.bidAskPct > 0 && vel.bidAskPct < (isCSFloat ? 85 : 88)) continue;
    if (m.leg2LossPct < 0.5 || m.leg2LossPct > 18.0) continue;
    if (m.steamUsd < minUnitUsd || m.steamUsd > wallet + 1e-8) continue;

    const saleCap = getSaleCapacity(item, opts?.marketplace || 'CSFLOAT', 2);
    if (saleCap.qty <= 0) continue;

    const netSellUsd = calcNetSellUsd(m.marketSellUsd, sellFee, withdrawFee);
    if (netSellUsd <= 0) continue;

    pool.push({
      item,
      m,
      vel,
      steamUsd: cents(m.steamUsd),
      marketUsd: cents(m.marketSellUsd),
      netSellUsd,
      lossPct: Math.round(m.leg2LossPct * 100) / 100,
      maxQty: Math.min(saleCap.qty, Math.floor((wallet + 1e-8) / m.steamUsd)),
      score: -m.leg2LossPct + (vel.tier === 'A' ? 2.4 : 0) + (vel.bidAskPct >= 92 ? 1.2 : 0)
    });
  }

  if (pool.length === 0) return [];

  const packPlan = (id, tag, title, pickedLines) => {
    const lines = pickedLines.filter((l) => l.qty > 0).map((l) => ({
      name: l.item.n,
      qty: l.qty,
      steamUsd: l.steamUsd,
      marketUsd: l.marketUsd,
      img: l.item.img || '',
      lossPct: l.lossPct,
      netSellUsd: l.netSellUsd,
      spentSteamUsd: cents(l.qty * l.steamUsd),
      cashReturnUsd: cents(l.qty * l.netSellUsd),
      vel: l.vel
    }));
    if (lines.length === 0) return null;
    const totalSteamSpentUsd = cents(lines.reduce((a, l) => a + l.spentSteamUsd, 0));
    const totalCashReturnUsd = cents(lines.reduce((a, l) => a + l.cashReturnUsd, 0));
    const totalQty = lines.reduce((a, l) => a + l.qty, 0);
    const leftoverSteamUsd = cents(Math.max(0, wallet - totalSteamSpentUsd));
    const avgLossPct = totalSteamSpentUsd > 0 ? Math.round((1 - totalCashReturnUsd / totalSteamSpentUsd) * 10000) / 100 : 100;
    return {
      id,
      tag,
      title,
      lines,
      totalQty,
      totalSteamSpentUsd,
      leftoverSteamUsd,
      totalCashReturnUsd,
      avgLossPct
    };
  };

  // Strategy 1: Best Cash Return Multi-Item Mix (up to 3 distinct items greedily filling Steam wallet)
  const byBestYield = [...pool].sort((a, b) => b.score - a.score);
  let rem1 = wallet;
  const mixPicked = [];
  const usedMixNames = new Set();
  for (let slot = 0; slot < 3 && rem1 >= minUnitUsd; slot++) {
    // Pick candidate maximizing net cash from remaining wallet (preferring low loss & high utilization)
    let bestCand = null;
    let bestVal = -Infinity;
    for (const c of byBestYield.slice(0, 45)) {
      if (usedMixNames.has(c.item.n)) continue;
      if (c.steamUsd > rem1 + 1e-8) continue;
      const capQ = Math.min(c.maxQty, Math.floor((rem1 + 1e-8) / c.steamUsd));
      if (capQ <= 0) continue;
      const targetQ = slot === 0 && wallet >= 40 ? Math.max(1, Math.min(capQ, Math.floor((rem1 * 0.65) / c.steamUsd) || capQ)) : capQ;
      const cashGain = targetQ * c.netSellUsd;
      const val = cashGain * (1 - c.lossPct / 100) + (c.vel.tier === 'A' ? 0.08 * rem1 : 0);
      if (val > bestVal) {
        bestVal = val;
        bestCand = { ...c, qty: targetQ };
      }
    }
    if (!bestCand) break;
    usedMixNames.add(bestCand.item.n);
    mixPicked.push(bestCand);
    rem1 = Math.max(0, rem1 - bestCand.qty * bestCand.steamUsd);
  }
  // Top off remaining pennies/dollars across already picked mix items if space left
  for (const row of mixPicked) {
    while (row.qty < row.maxQty && row.steamUsd <= rem1 + 1e-8) {
      row.qty += 1;
      rem1 -= row.steamUsd;
    }
  }

  // Strategy 2: Single Clean Exit (1 skin, highest cash return)
  let bestSingle = null;
  let bestSingleCash = -1;
  for (const c of byBestYield.slice(0, 50)) {
    const q = Math.min(c.maxQty, Math.floor((wallet + 1e-8) / c.steamUsd));
    if (q <= 0) continue;
    const cash = q * c.netSellUsd;
    if (cash > bestSingleCash) {
      bestSingleCash = cash;
      bestSingle = { ...c, qty: q };
    }
  }

  // Strategy 3: Fastest Tier-A Liquidity Exit
  const tierAPool = pool
    .filter((c) => c.vel.tier === 'A')
    .sort((a, b) => (b.vel.mktVol || 0) - (a.vel.mktVol || 0) || a.lossPct - b.lossPct);
  let rem3 = wallet;
  const fastPicked = [];
  const usedFast = new Set();
  for (let slot = 0; slot < 2 && rem3 >= minUnitUsd; slot++) {
    let pick = null;
    let bestFastScore = -Infinity;
    for (const c of tierAPool.slice(0, 35)) {
      if (usedFast.has(c.item.n)) continue;
      if (c.steamUsd > rem3 + 1e-8) continue;
      const q = Math.min(c.maxQty, Math.floor((rem3 + 1e-8) / c.steamUsd));
      if (q <= 0) continue;
      const util = (q * c.steamUsd) / Math.max(0.01, rem3);
      const sc = util * 10 - c.lossPct * 0.65 + Math.log10(Math.max(10, c.vel.mktVol || 10)) * 2;
      if (sc > bestFastScore) {
        bestFastScore = sc;
        pick = { ...c, qty: q };
      }
    }
    if (!pick) break;
    usedFast.add(pick.item.n);
    fastPicked.push(pick);
    rem3 = Math.max(0, rem3 - pick.qty * pick.steamUsd);
  }

  const results = [];
  const seen = new Set();
  const push = (plan) => {
    if (!plan) return;
    const sig = plan.lines.map((l) => `${l.name}:${l.qty}`).sort().join('|');
    if (seen.has(sig)) return;
    seen.add(sig);
    results.push(plan);
  };

  push(packPlan(
    'BEST_MIX',
    bi('BEST LIVE CASHOUT', 'EN YÜKSEK NAKİT'),
    bi('Highest net cash return at today’s live prices', 'Bugünün canlı ekonomisinde en yüksek nakit dönüşü'),
    mixPicked
  ));
  if (bestSingle) {
    push(packPlan(
      'SINGLE_CLEAN',
      bi('SINGLE SKIN EXIT', 'TEKLİ TEMİZ ÇIKIŞ'),
      bi('Minimal clicks — 1 liquid skin exit', 'Tek ürünle en sade nakit çıkışı'),
      [bestSingle]
    ));
  }
  push(packPlan(
    'FAST_LIQUID',
    bi('FASTEST TIER-A', 'EN HIZLI SATIŞ (TİER A)'),
    bi('Highest 24h/7d sales velocity for rapid cashout', 'En hızlı nakde dönen yüksek hacimli çıkış'),
    fastPicked
  ));

  return results;
}

export function scanCashPairs(items,opts,cap,filters,accept) {
  searchBasketAtBudget(items,opts,cap,{...filters,pairScreen:accept},true);
}
