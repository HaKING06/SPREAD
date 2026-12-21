import { getSaleCapacity, hasCurrentFloatHistory, hasCurrentSteamHistory } from './sale-capacity.js';
import { evaluateExecutionStress, hasCurrentSteamAsk } from './execution-stress.js';
/**
 * SPREAD (spread.haking.tr) — Quantitative CS2 Arbitrage, Sales Velocity & Confidence Engine
 *
 * V2 Quant Upgrades:
 *  1. Exact Valve cent-by-cent Steam fee solver ($0.01 + $0.01 min fee trap detector)
 *  2. True cash-equivalent portfolio valuation (cashWallet + steamWallet * M2)
 *  3. Real Sales Velocity Profiler (24h/7d/30d Skinport + Market.CSGO + CSFloat Bid/Ask)
 *  4. Pattern/Float Overpay Anomaly Guard (Doppler/Crimson Web/Fade/Case Hardened + 30d cap)
 *  5. Pair Confidence Score (0-100%) + Honest Dynamic Tagging + Bilingual (EN/TR) Insights
 */

import { isTr } from './i18n.js';

const PATTERN_SENSITIVE_RE =
  /\b(Crimson Web|Case Hardened|Doppler|Gamma Doppler|Marble Fade|Slaughter|Blue Phosphor|Fade|Tiger Tooth)\b/i;

const bi = (en, tr) => (isTr() ? tr : en);
const cent = (amount) => Math.round(amount * 100) / 100;
const positive = (value) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0;
// A wallet can land a few floating point ulps short of an exact unit price.
const wholeUnits = (wallet, price) => price > 0 ? Math.floor((wallet + 1e-8) / price) : 0;

export function calcExactValveSteamFee(buyerUsd) {
  const cents = Math.round(positive(buyerUsd) * 100);
  const buyerCents = Number.isSafeInteger(cents) ? cents : 0;
  if (buyerCents < 3) {
    return {
      buyerUsd: buyerCents / 100,
      netUsd: 0,
      steamFeeUsd: 0,
      cs2FeeUsd: 0,
      totalFeeUsd: buyerCents / 100,
      effectiveFeePct: buyerCents > 0 ? 100 : 0,
      isMinFeeTrap: buyerCents > 0
    };
  }

  const totalForSeller = (r) => {
    const steamFee = Math.max(1, Math.floor(r * 0.05));
    const cs2Fee = Math.max(1, Math.floor(r * 0.10));
    return { total: r + steamFee + cs2Fee, steamFee, cs2Fee };
  };

  let r = Math.max(1, Math.floor(buyerCents / 1.15));
  while (totalForSeller(r + 1).total <= buyerCents) r += 1;
  while (r > 1 && totalForSeller(r).total > buyerCents) r -= 1;

  const { cs2Fee } = totalForSeller(r);
  const totalFeeCents = buyerCents - r;
  // A buyer price can sit between two valid seller increments.
  const steamFee = totalFeeCents - cs2Fee;
  const effectiveFeePct = (totalFeeCents / buyerCents) * 100;

  return {
    buyerUsd: buyerCents / 100,
    netUsd: r / 100,
    steamFeeUsd: steamFee / 100,
    cs2FeeUsd: cs2Fee / 100,
    totalFeeUsd: totalFeeCents / 100,
    effectiveFeePct,
    isMinFeeTrap: buyerCents <= 25 || effectiveFeePct > 14.5
  };
}

export function calcNetSteamUsd(grossSteamUsd, steamFeeMode = 'EXACT_VALVE', customFeePct = 13.04) {
  const p = positive(grossSteamUsd);
  if (p <= 0) return 0;
  if (steamFeeMode === 'EXACT_VALVE') return calcExactValveSteamFee(p).netUsd;
  if (steamFeeMode === 'DIV_115') return p / 1.15;
  const fee = Math.max(0, Math.min(99, Number(customFeePct) || 0));
  return p * (1 - fee / 100);
}

export function calcEffectiveBuyUsd(grossMarketUsd, buyFeePct = 0) {
  const p = positive(grossMarketUsd);
  const fee = Math.max(0, Math.min(50, Number(buyFeePct) || 0));
  return p * (1 + fee / 100);
}

export function calcNetSellUsd(grossMarketUsd, sellFeePct = 2.0, withdrawFeePct = 0) {
  const p = positive(grossMarketUsd);
  const sFee = Math.max(0, Math.min(50, Number(sellFeePct) || 0));
  const wFee = Math.max(0, Math.min(50, Number(withdrawFeePct) || 0));
  return p * (1 - sFee / 100) * (1 - wFee / 100);
}

/**
 * Real-World Directional Sales Velocity, Dollar Liquidity & Fill-Time Profiler (V8.0)
 *   - legRole === 1 : Evaluates STEAM SELL liquidity (you SELL on Steam in Step 1!)
 *   - legRole === 2 : Evaluates ACTIVE CASHOUT MARKET (CSFloat or Youpin898) liquidity!
 *   - legRole === 'ALL' : General marketplace view (Scanner / Command Search)
 */
export function computeVelocityProfile(item, marketplace = 'CSFLOAT', legRole = 'ALL') {
  if (!item) {
    return {
      tier: 'C',
      score: 45,
      label: bi('Unknown', 'Bilinmiyor'),
      shortLabel: bi('Unknown', 'Belirsiz'),
      pillCls: 'pill-muted',
      sold24h: 0,
      sold7d: 0,
      sold30d: 0,
      volSource: 'NONE',
      mktVol: 0,
      weeklyUsd: 0,
      estDailySales: 0.5,
      turnover30Pct: 0,
      bidAskPct: 0,
      steamBidAskPct: 0,
      st24: 0,
      st24Checked: false,
      stBuyOrd: 0,
      stSellCnt: 0,
      estWeeklyCap: 20,
      extraSellDays: 2,
      slowWarning: '',
      volText: bi('No volume data', 'Hacim verisi yok'),
      isKnifeOrGlove: false,
      isPatternSensitive: false,
      isLiquidHighTicket: false
    };
  }

  const isLeg1Steam = legRole === 1;
  const isYoupin = marketplace === 'YOUPIN';
  const useLiveCf = !isLeg1Steam && !isYoupin && (hasCurrentFloatHistory(item)
    || (item.cfVerifiedAt == null && (item.cf7 > 0 || item.cf30 > 0)));
  const cf24 = useLiveCf ? Number(item.cf24) || 0 : 0;
  const cf7 = useLiveCf ? Number(item.cf7) || 0 : 0;
  const cf30 = useLiveCf ? Number(item.cf30) || 0 : 0;

  const stHist = hasCurrentSteamHistory(item);
  const stSales = stHist && Array.isArray(item.stSales) ? item.stSales : [];
  const nowSecVel = Math.floor(Date.now() / 1000);
  let tape24 = 0;
  let tape7 = 0;
  let tape30 = 0;
  for (const r of stSales) {
    const tSec = Number(r?.t) || 0;
    if (tSec > nowSecVel || !(r?.p > 0)) continue;
    const qRow = Math.max(1, Number(r?.q) || 1);
    if (tSec >= nowSecVel - 86400) tape24 += qRow;
    if (tSec >= nowSecVel - 7 * 86400) tape7 += qRow;
    if (tSec >= nowSecVel - 30 * 86400) tape30 += qRow;
  }
  const st24 = Math.max(Number(item.st24) || 0, tape24);
  const st24Checked = (Boolean(item.st24Checked) && (!item.stHist || item.st24VerifiedAt > Date.now() - 900000)) || stHist;
  const st7 = stHist ? Math.max(Number(item.st7) || 0, tape7, st24) : 0;
  const st30 = stHist ? Math.max(Number(item.st30) || 0, tape30, st7) : 0;
  const lastTapeEntry = stSales.length > 0 ? stSales[stSales.length - 1] : null;
  const stLast = Number(item.stLast) || (lastTapeEntry ? Number(lastTapeEntry.p) || 0 : 0);
  const stLastH =
    lastTapeEntry && Number(lastTapeEntry.t) > 0
      ? Math.max(0, Math.round((nowSecVel - Number(lastTapeEntry.t)) / 3600))
      : Number(item.stLastH) || 0;
  const stAvg7 = Number(item.stAvg7) || 0;
  const stAvg30 = Number(item.stAvg30) || 0;
  const stReal = Number(item.stReal) || 0;
  const stSellOrd = hasCurrentSteamAsk(item) ? positive(item.stSellOrd) : 0;
  const stBuyOrd = Number(item.stBuyOrd) || 0;
  const stSellCnt = Number(item.stSellCnt) || 0;

  const v24 = Number(item.v24) || 0;
  const v7 = Number(item.v7) || 0;
  const v30 = Number(item.v30) || 0;
  const mv = Number(item.mv) || 0;
  const q = Number(item.q) || 0;
  const cf = Number(item.cf) || 0;
  const cfo = Number(item.cfo) || 0;
  const yp = Number(item.yp) || 0;
  const ypo = Number(item.ypo) || 0;
  const steamUsd = Number(item.s) || 0;
  const askRef = stSellOrd > 0 ? stSellOrd : steamUsd;
  const askOverSalePct =
    stHist && stReal > 0 && askRef > stReal ? Math.round(((askRef - stReal) / stReal) * 1000) / 10 : 0;
  const priceRef = Math.max(isYoupin ? yp : cf, stReal > 0 ? stReal : steamUsd);

  const steamBidAskPct = askRef > 0 && stBuyOrd > 0 ? Math.round((stBuyOrd / askRef) * 1000) / 10 : 0;
  const marketBidAskPct = isYoupin
    ? yp > 0 && ypo > 0
      ? Math.round((ypo / yp) * 1000) / 10
      : 0
    : cf > 0 && cfo > 0
      ? Math.round((cfo / cf) * 1000) / 10
      : 0;
  const bidAskPct = isLeg1Steam && (stHist || stSellOrd > 0) ? steamBidAskPct : marketBidAskPct;

  const disp24 = isLeg1Steam ? (stHist || st24Checked ? st24 : v24) : useLiveCf ? cf24 : v24;
  const disp7 = isLeg1Steam
    ? stHist
      ? st7
      : st24Checked && st24 > 0
        ? Math.max(v7, st24 * 5)
        : v7
    : useLiveCf
      ? cf7
      : v7;
  const disp30 = isLeg1Steam && stHist ? st30 : useLiveCf ? cf30 : v30;
  const sp7 = Math.max(v7, Math.round(v30 / 4.3));
  const effSp7 = isLeg1Steam && stHist ? st7 : useLiveCf ? cf7 : sp7;
  const eff7 =
    isLeg1Steam && stHist
      ? st7
      : useLiveCf
        ? cf7
        : isLeg1Steam && st24Checked
          ? Math.max(st24 * 5, Math.min(sp7, st24 === 0 ? 4 : sp7))
          : sp7;
  const weeklyUsd = Math.round(eff7 * priceRef);

  const rate30 = (useLiveCf ? cf30 : v30) / 30;
  const rate7 = (useLiveCf ? cf7 : v7) / 7;
  const rate24Capped = Math.min(disp24, Math.max(rate7, rate30, 0.5) * 1.65 + 1);
  const primaryDaily = rate30 * 0.45 + rate7 * 0.40 + rate24Capped * 0.15;
  const mcsDaily = mv / 14;
  const turnover30Pct =
    !isYoupin && q > 0
      ? Math.round((((useLiveCf ? cf30 : v30 + mv * 0.35) / Math.max(20, q)) * 1000)) / 10
      : 0;
  const bidAskBoost = bidAskPct >= 95 ? 1.2 : bidAskPct >= 92 ? 1.12 : bidAskPct >= 89 ? 1.0 : bidAskPct > 0 && bidAskPct < 85 ? 0.72 : 0.9;

  const steamHistDaily = stHist
    ? st7 > 0
      ? (st7 / 7) * 0.65 + (st30 / 30) * 0.35
      : Math.max(0.05, (st30 / 30) * 0.5)
    : 0;

  let estDailySales = Math.max(
    0.05,
    Math.round(
      (isLeg1Steam && stHist
        ? steamHistDaily
        : isLeg1Steam && st24Checked
          ? st24 > 0
            ? Math.max(st24 * 0.9, primaryDaily * 0.65)
            : Math.min(0.45, Math.max(0.12, primaryDaily * 0.35))
          : useLiveCf
            ? primaryDaily
            : isYoupin
              ? primaryDaily * 2.5 + mcsDaily * 0.6
              : primaryDaily * 2.35 + mcsDaily * 0.55) *
      (isLeg1Steam && stHist ? 1 : bidAskBoost) *
      100
    ) / 100
  );

  const hasLocalHistory = (isLeg1Steam && stHist) || useLiveCf;
  if (hasLocalHistory) {
    const capacity = getSaleCapacity(isLeg1Steam ? { ...item, st24, st7, st30 } : item, marketplace, isLeg1Steam ? 1 : 2);
    if (capacity.observed) estDailySales = Math.min(estDailySales, capacity.daily);
  }
  const isKnifeOrGlove = item.c === 'Knives' || item.c === 'Gloves';
  const isCapsule = item.c === 'Capsule';
  const isStatTrak = Boolean(item.st);
  const isSouvenir = Boolean(item.sv);
  const isPatternSensitive = PATTERN_SENSITIVE_RE.test(item.n || '');

  const isLiquidHighTicket =
    priceRef >= 60 &&
    (hasLocalHistory ? disp7 >= 6 || (disp7 > 0 && disp30 >= 30) : sp7 >= 5 || v30 >= 22) &&
    (isYoupin ? marketBidAskPct >= 90 || ypo > 0 : q >= 40) &&
    (bidAskPct === 0 || bidAskPct >= 88);

  let score = 0;
  score += Math.min(42, Math.log10(effSp7 + 1) * 25);
  score += Math.min(26, Math.log10((hasLocalHistory ? disp30 : mv) + 1) * 12);
  if (weeklyUsd >= 3000) score += 18;
  else if (weeklyUsd >= 1200) score += 14;
  else if (weeklyUsd >= 500) score += 9;
  else if (weeklyUsd >= 150) score += 4;
  if (!isYoupin) {
    if (q >= 150) score += 8;
    else if (q >= 60) score += 5;
    else if (q >= 25) score += 2;
  } else if (marketBidAskPct >= 95) {
    score += 8;
  } else if (marketBidAskPct >= 91) {
    score += 5;
  }
  if (disp24 >= 5) score += 6;
  else if (disp24 >= 1) score += 3;
  if (bidAskPct >= 92) score += 8;
  else if (bidAskPct >= 88) score += 5;
  else if (bidAskPct > 0 && bidAskPct < 80) score -= 18;

  if (isLeg1Steam && stHist) {
    if (st7 >= 35) score += 10;
    else if (st7 >= 12) score += 5;
    else if (st7 <= 4 && st30 >= 12) score -= 6;
    else if (st7 <= 4) score -= 22;
    else if (st7 <= 7) score -= 8;
    if (askOverSalePct >= 6) score -= 5;
  } else if (isLeg1Steam && st24Checked) {
    if (st24 >= 20) score += 10;
    else if (st24 >= 5) score += 5;
    else if (st24 === 0 && steamBidAskPct < 92) score -= 22;
  }

  if (isCapsule && effSp7 < 25) score -= 30;
  if (isSouvenir && effSp7 < 20) score -= 28;
  if (isStatTrak && effSp7 < 15 && mv < 90) score -= 22;
  if (isKnifeOrGlove && effSp7 < 4 && !(isLeg1Steam && stHist && st30 >= 12)) score -= 16;
  if (steamUsd >= 200 && effSp7 < 3 && q < 25) score -= 14;

  score = Math.max(0, Math.min(100, Math.round(score)));

  let tier = 'D';
  let label = bi('Illiquid', 'Zor Satılır');
  let shortLabel = bi('Slow', 'Yavaş');
  let pillCls = 'pill-crimson';
  let extraSellDays = 8;
  let slowWarning = '';

  const activeVolume = hasLocalHistory ? disp30 : mv;
  if (!isKnifeOrGlove && score >= 76 && (effSp7 >= 18 || (!hasLocalHistory && mv >= 200)) && (activeVolume >= 30 || weeklyUsd >= 800)) {
    tier = 'A';
    label = bi('Sells Instantly', 'Çok Hızlı');
    shortLabel = bi('Ultra Fast', 'Çok Hızlı');
    pillCls = 'pill-mint';
    extraSellDays = 0;
  } else if (
    (score >= 58 && (effSp7 >= 7 || (!hasLocalHistory && mv >= 65)) && (activeVolume >= 25 || weeklyUsd >= 450)) ||
    (isLiquidHighTicket && score >= 60)
  ) {
    tier = 'B';
    label = bi('Fast', 'Hızlı');
    shortLabel = bi('Fast', 'Hızlı');
    pillCls = 'pill-ice';
    extraSellDays = 1;
    if (isKnifeOrGlove && effSp7 < 7) {
      slowWarning = bi(
        `7d: ${disp7} sales (~${estDailySales.toFixed(1)}/day) • Liquid knife/glove; 1 unit typically sells in 1–3 days`,
        `7g: ${disp7} satış (günde ~${estDailySales.toFixed(1)}) • Popüler bıçak/eldiven; 1 adet genelde 1–3 günde satılır`
      );
    }
  } else if (score >= 38 && (effSp7 >= 3 || (!hasLocalHistory && mv >= 25) || (isKnifeOrGlove && effSp7 >= 2 && (isYoupin || q >= 25)))) {
    tier = 'C';
    label = bi('Moderate', 'Orta Hız');
    shortLabel = bi('Moderate', 'Orta');
    pillCls = 'pill-amber';
    extraSellDays = isKnifeOrGlove || steamUsd >= 180 ? 5 : 3;
    slowWarning = isKnifeOrGlove
      ? bi(
        `7d: ${disp7} sales • High margin, but selling on Steam may take a few extra days`,
        `7g: ${disp7} satış • Yüksek kâr, ancak Steam satışı birkaç gün uzayabilir`
      )
      : bi(
        `7d: ${disp7} sales • Moderate demand; allow a few extra days to sell`,
        `7g: ${disp7} satış • Satış hızı orta, birkaç gün bekletebilir`
      );
  } else {
    tier = 'D';
    label = bi('Illiquid', 'Zor Satılır');
    shortLabel = bi('Trap', 'Tuzak');
    pillCls = 'pill-crimson';
    extraSellDays = 14;
    slowWarning = bi(
      `7d: ${disp7} sales • Very low demand, high risk of getting stuck`,
      `7g: ${disp7} satış • Çok düşük talep, elinde kalma riski yüksek`
    );
  }

  // V11 Real Steam 7d Sales History Guard on Leg 1: never falsely badge a 3-sale/week Steam skin as "Fast"!
  if (isLeg1Steam && stHist) {
    if (st7 <= 4 && steamBidAskPct < 94) {
      if (tier === 'A' || tier === 'B' || tier === 'C') {
        tier = 'C';
        label = bi('Slow on Steam', 'Steam Yavaş');
        shortLabel = bi('Slow Steam', 'Steam Yavaş');
        pillCls = 'pill-amber';
      }
      extraSellDays = Math.max(extraSellDays, st7 <= 2 ? 5 : 4);
      slowWarning = bi(
        `Real Steam 7d: only ${st7} sold (30d: ${st30})${stLast > 0 ? ` • Last sale $${stLast.toFixed(2)}` : ''}${askOverSalePct >= 4 ? ` — Lowest Ask is +${askOverSalePct.toFixed(1)}% above realistic clearing price` : ''}.`,
        `Gerçek Steam 7g: sadece ${st7} satış (30g: ${st30})${stLast > 0 ? ` • Son satış $${stLast.toFixed(2)}` : ''}${askOverSalePct >= 4 ? ` — En düşük ilan gerçekçi satışın +%${askOverSalePct.toFixed(1)} üstünde` : ''}.`
      );
    } else if (st24 === 0 && st7 < 10 && steamBidAskPct < 92) {
      if (tier === 'A') {
        tier = 'B';
        label = bi('Fast', 'Hızlı');
        shortLabel = bi('Fast', 'Hızlı');
        pillCls = 'pill-ice';
      }
      extraSellDays = Math.max(extraSellDays, 2);
    }
  } else if (isLeg1Steam && st24Checked && st24 === 0 && steamBidAskPct < 92) {
    // Real Steam 24h = 0 override when full history isn't loaded yet
    if (tier === 'A' || tier === 'B') {
      tier = 'C';
      label = bi('Slow on Steam', 'Steam Yavaş');
      shortLabel = bi('Slow Steam', 'Steam Yavaş');
      pillCls = 'pill-amber';
    }
    extraSellDays = Math.max(extraSellDays, isKnifeOrGlove ? 4 : 3);
    slowWarning = bi(
      `0 Steam sales in last 24h${stBuyOrd > 0 ? ` — instant Steam Buy Order is $${stBuyOrd.toFixed(2)}` : ''}; listing at ask may take a few days.`,
      `Steam'de son 24s'te 0 satış${stBuyOrd > 0 ? ` — anında Steam alım emri $${stBuyOrd.toFixed(2)}` : ''}; liste fiyatından satılması birkaç gün sürebilir.`
    );
  }

  if (hasLocalHistory && (disp7 <= 0 || estDailySales <= 0)) {
    tier = 'D';
    score = Math.min(score, 30);
    label = bi('Unconfirmed demand', 'Talep doğrulanamadı');
    shortLabel = bi('Low demand', 'Düşük talep');
    pillCls = 'pill-crimson';
    extraSellDays = Math.max(extraSellDays, 14);
    slowWarning = bi('No sustained sales in the last week.', 'Son hafta düzenli satış görülmedi.');
  }
  const estWeeklyCap = hasLocalHistory
    ? Math.min(disp7, Math.ceil(estDailySales * 7))
    : Math.max(4, Math.round(effSp7 * 3.5 + mv * 0.45 + (item.c === 'Case' && mv > 500 ? mv * 0.5 : 0)));

  let volSource = 'SKINPORT';
  let volText = '';

  if (isLeg1Steam) {
    if (stHist) {
      volSource = 'STEAM_HISTORY';
      volText =
        st24 > 0
          ? bi(`Steam 7d: ${st7} • 24h: ${st24} • 30d: ${st30}`, `Steam 7g: ${st7} satış • 24s: ${st24} • 30g: ${st30}`)
          : bi(`Steam 7d: ${st7} • 30d: ${st30} (24h: 0)`, `Steam 7g: ${st7} satış • 30g: ${st30} (24s: 0)`);
    } else if (st24Checked) {
      volSource = 'STEAM_LIVE';
      volText =
        stSellCnt > 0
          ? bi(`Steam 24h: ${st24} sold • ${stSellCnt} listed`, `Steam 24s: ${st24} satış • ${stSellCnt} ilan`)
          : bi(`Steam 24h: ${st24} sold`, `Steam 24s: ${st24} satış`);
    } else if (v7 > 0) {
      volSource = 'STEAM_EST';
      volText = bi(`Est. Steam 7d: ~${v7} • 30d: ${v30}`, `Steam Tahm. 7g: ~${v7} • 30g: ${v30}`);
    } else if (mv > 0) {
      volSource = 'STEAM_EST';
      volText = bi(`Global Vol: ${mv}`, `Global Hacim: ${mv}`);
    } else {
      volSource = 'STEAM_EST';
      volText = bi('Checking Steam...', 'Steam doğrulanıyor...');
    }
  } else if (isYoupin) {
    volSource = marketBidAskPct > 0 ? 'YOUPIN_OB' : 'GLOBAL';
    if (marketBidAskPct > 0 && v24 > 0 && v7 > 0) {
      volText = bi(
        `YP Bid ${marketBidAskPct.toFixed(1)}% • P2P 24h: ${v24} • 7d: ${v7}`,
        `YP Bid %${marketBidAskPct.toFixed(1)} • P2P 24s: ${v24} • 7g: ${v7}`
      );
    } else if (marketBidAskPct > 0 && v7 > 0) {
      volText = bi(
        `YP Bid ${marketBidAskPct.toFixed(1)}% • P2P 7d: ${v7} • 30d: ${v30}`,
        `YP Bid %${marketBidAskPct.toFixed(1)} • P2P 7g: ${v7} • 30g: ${v30}`
      );
    } else if (marketBidAskPct > 0) {
      volText = bi(`YP Bid ${marketBidAskPct.toFixed(1)}% • Vol: ${mv}`, `YP Bid %${marketBidAskPct.toFixed(1)} • Hacim: ${mv}`);
    } else if (v7 > 0) {
      volText = bi(`P2P 24h: ${v24} • 7d: ${v7}`, `P2P 24s: ${v24} • 7g: ${v7}`);
    } else {
      volText = mv > 0 ? bi(`Global Vol: ${mv}`, `Global Hacim: ${mv}`) : bi('Low volume', 'Düşük hacim');
    }
  } else {
    volSource = useLiveCf ? 'CSFLOAT' : 'SKINPORT';
    if (useLiveCf) {
      volText = bi(`CSFloat 24h: ~${cf24} • 7d: ${cf7}`, `CSFloat 24s: ~${cf24} • 7g: ${cf7}`);
    } else if (v7 > 0) {
      volText = bi(`P2P 7d: ${v7} • 30d: ${v30}`, `P2P 7g: ${v7} • 30g: ${v30}`);
    } else if (v24 > 0) {
      volText = bi(`P2P 24h: ${v24} • 7d: ${v7}`, `P2P 24s: ${v24} • 7g: ${v7}`);
    } else {
      volText = mv > 0 ? bi(`Vol: ${mv} • 30d: ${v30}`, `Hacim: ${mv} • 30g: ${v30}`) : bi('Low volume', 'Düşük hacim');
    }
  }

  return {
    tier,
    score,
    label,
    shortLabel,
    pillCls,
    sold24h: disp24,
    sold7d: disp7,
    sold30d: disp30,
    volSource,
    mktVol: mv,
    weeklyUsd,
    estDailySales,
    turnover30Pct,
    bidAskPct: marketBidAskPct,
    steamBidAskPct,
    stHist,
    st24,
    st24Checked,
    st7,
    st30,
    stLast,
    stLastH,
    stAvg7,
    stAvg30,
    stReal,
    stSellOrd,
    stBuyOrd,
    stSellCnt,
    askOverSalePct,
    stSales,
    estWeeklyCap,
    extraSellDays,
    slowWarning,
    volText,
    isKnifeOrGlove,
    isPatternSensitive,
    isLiquidHighTicket
  };
}

export function evaluateItemMetrics(item, opts) {
  const {
    marketplace = 'CSFLOAT',
    buyFeePct = 0,
    sellFeePct = 2.0,
    withdrawFeePct = 0,
    steamFeeMode = 'EXACT_VALVE',
    steamCustomFeePct = 13.04,
    useBuyOrderForLeg2 = false,
    conservativeSteamPrice = true
  } = opts;

  const steamRaw = positive(item.s);
  const steam7 = positive(item.s7) || steamRaw;
  const steam30 = positive(item.s30) || steam7;
  const steam90 = positive(item.s90) || steam30;

  // Keep acquisition and liquidation independent. A lower historical sale
  // can cap the proceeds but cannot make an exit cheaper to buy today.
  const now = Date.now();
  const currentAsk = hasCurrentSteamAsk(item, now) ? positive(item.stSellOrd) : 0;
  const waxSteam = positive(item.waxSteam);
  const waxBuyGuard = !currentAsk && waxSteam > 0 && steamRaw > 0 && waxSteam <= steamRaw * 1.35 ? waxSteam : 0;
  const steamUsd = currentAsk || Math.max(steamRaw, waxBuyGuard);
  const steamAskUsd = steamUsd;
  const freshHistory = hasCurrentSteamHistory(item, now);
  const stReal = freshHistory ? positive(item.stReal) : 0;
  const stLast = freshHistory ? positive(item.stLast) : 0;
  const lastTrade = Array.isArray(item.stSales) ? item.stSales.at(-1) : null;
  const tradeAge = now - Number(lastTrade?.t) * 1000;
  const hasExactRecentSteamSale = freshHistory && item.stHistoryScope === 'exact-usd'
    && tradeAge >= 0 && tradeAge <= 7 * 86400000 && positive(lastTrade?.p) > 0;
  const hasRealSteamSales = hasExactRecentSteamSale || stReal > 0;
  const saleBaseline = hasExactRecentSteamSale
    ? Math.min(stReal || stLast || lastTrade.p, lastTrade.p, positive(item.stMedian30) || positive(item.stAvg30) || Infinity)
    : stReal;
  const historyReference = Math.min(steam7 || Infinity, steam30 || Infinity);
  const unsupportedJump = Number.isFinite(historyReference) && steamRaw > historyReference * 1.12;
  const fallbackSaleUsd = Math.min(steamRaw || steamUsd,
    unsupportedJump ? historyReference : Infinity,
    conservativeSteamPrice && steam7 > 0 ? steam7 : Infinity,
    conservativeSteamPrice && steam30 > 0 ? steam30 * 1.12 : Infinity);
  const steamSellUsd = Math.min(currentAsk || Infinity, saleBaseline || Infinity,
    hasRealSteamSales && !conservativeSteamPrice ? Infinity : fallbackSaleUsd);
  const askOverSalePct = hasRealSteamSales && steamAskUsd > saleBaseline
    ? Math.round((steamAskUsd / saleBaseline - 1) * 1000) / 10
    : 0;

  const marketBuyUsd = positive(marketplace === 'YOUPIN' ? item.yp : item.cf);
  const bid = positive(marketplace === 'YOUPIN' ? item.ypo : item.cfo);
  const cashBidUsd = bid <= marketBuyUsd ? bid : 0;
  const recentCashSale = marketplace !== 'YOUPIN' && hasCurrentFloatHistory(item, now) && item.cf7 > 0
    ? positive(item.cfAvg7) : 0;
  const marketSellUsd = useBuyOrderForLeg2 ? cashBidUsd
    : recentCashSale ? Math.min(marketBuyUsd, Math.max(cashBidUsd, recentCashSale)) : marketBuyUsd;

  // Buff163 Global Cash Anchor (undervalued vs global benchmark detection)
  const buff163Usd = Number(item.b) || 0;
  const buff163OrderUsd = Number(item.bo) || 0;
  const vsBuffPct = buff163Usd > 0 && marketBuyUsd > 0 ? ((marketBuyUsd - buff163Usd) / buff163Usd) * 100 : null;
  const isBelowBuff = vsBuffPct !== null && vsBuffPct <= 2.5;
  const isOverBuff = vsBuffPct !== null && vsBuffPct > 12;

  // 90d -> 30d -> 7d Trend Momentum & Crash-Trap Shield
  const trendPct30 = steam30 > 0 ? ((steam7 - steam30) / steam30) * 100 : 0;
  const trendPct90 = steam90 > 0 ? ((steam30 - steam90) / steam90) * 100 : 0;
  let trendStatus = 'STABLE';
  if (trendPct30 < -11 || (trendPct30 < -7 && trendPct90 < -14)) {
    trendStatus = 'FALLING';
  } else if (trendPct30 > 20) {
    trendStatus = 'SPIKING';
  } else if (trendPct30 > 7) {
    trendStatus = 'RISING';
  }

  const effBuy = calcEffectiveBuyUsd(marketBuyUsd, buyFeePct);
  const netSteam = calcNetSteamUsd(steamSellUsd, steamFeeMode, steamCustomFeePct);
  const m1 = effBuy > 0 && netSteam > 0 ? netSteam / effBuy : 0;
  const leg1ProfitPct = m1 > 0 ? (m1 - 1) * 100 : -100;

  const expensiveRareItem = effBuy >= 250 && (item.c === 'Knives' || item.c === 'Gloves');
  const unverifiedMarkup = expensiveRareItem
    ? calcNetSteamUsd(steamAskUsd, steamFeeMode, steamCustomFeePct) / effBuy - 1
    : 0;
  const needsSteamSaleVerification = unverifiedMarkup > 0.25 && !hasExactRecentSteamSale;
  const sparseAskPremium = expensiveRareItem && hasExactRecentSteamSale
    && Number(item.st7) <= 2 && steamAskUsd >= Number(lastTrade.p) * 1.25;
  const canRecommendSteamSale = !needsSteamSaleVerification && !sparseAskPremium
    && (item.steamWindowDays !== 30 || hasExactRecentSteamSale);

  const netSell = calcNetSellUsd(marketSellUsd, sellFeePct, withdrawFeePct);
  const m2 = steamUsd > 0 && netSell > 0 ? netSell / steamUsd : 0;
  const leg2LossPct = m2 > 0 ? (1 - m2) * 100 : 100;

  const spikeRatio = steam30 > 0 ? (steamRaw - steam30) / steam30 : 0;
  const stability30 = Math.abs(spikeRatio);
  const isSpiky = stability30 > 0.22;

  const velocity = computeVelocityProfile(item, marketplace, 'ALL');
  // Real structural spreads: deep CSFloat book (q>=45) OR tight Youpin898 order book (ypo/yp>=93% aligned with Buff163)
  const isStableDeepBook =
    marketplace === 'YOUPIN'
      ? (Number(item.ypo) || 0) > 0 &&
      velocity.bidAskPct >= 93 &&
      stability30 <= 0.14 &&
      (vsBuffPct === null || Math.abs(vsBuffPct) <= 9) &&
      (velocity.sold7d >= 5 || velocity.mktVol >= 35)
      : (Number(item.q) || 0) >= 45 &&
      (velocity.bidAskPct === 0 || velocity.bidAskPct >= 88) &&
      stability30 <= 0.14 &&
      velocity.sold7d >= 5;

  const ypBuffOutlier =
    marketplace === 'YOUPIN' && item.c !== 'Case' && vsBuffPct !== null && Math.abs(vsBuffPct) > 22;

  // Re-open unusual spreads only with independent, recent support on both markets.
  const supportedPremium = marketplace === 'CSFLOAT' && hasExactRecentSteamSale && currentAsk > 0
    && item.st7 >= 7 && item.st30 >= 30 && item.stPeakDay7 > 0 && item.stPeakDay7 <= item.st7 * 0.5
    && hasCurrentFloatHistory(item, now) && item.cf7 >= 7 && item.cf30 >= 30
    && item.cfPeakDay7 > 0 && item.cfPeakDay7 <= item.cf7 * 0.5
    && item.cfAvg7 > 0 && Math.abs(marketBuyUsd / item.cfAvg7 - 1) <= 0.10
    && cashBidUsd >= marketBuyUsd * 0.88 && stability30 <= 0.14
    && !item.ph && !velocity.isPatternSensitive;
  const isAnomalySpread =
    ypBuffOutlier ||
    leg1ProfitPct > 65 ||
    (leg1ProfitPct > 44 && !isStableDeepBook) ||
    (velocity.isPatternSensitive && leg1ProfitPct > 38 && !isStableDeepBook);

  return {
    steamUsd,
    steamSellUsd,
    steamAskUsd,
    steamRaw,
    stLast,
    stReal,
    askOverSalePct,
    hasRealSteamSales,
    hasExactRecentSteamSale,
    needsSteamSaleVerification,
    canRecommendSteamSale,
    marketBuyUsd,
    marketSellUsd,
    cashBidUsd,
    buff163Usd,
    buff163OrderUsd,
    vsBuffPct,
    isBelowBuff,
    isOverBuff,
    trendPct30,
    trendStatus,
    effBuy,
    netSteam,
    netSell,
    m1,
    leg1ProfitPct,
    m2,
    leg2LossPct,
    spikeRatio,
    stability30,
    isSpiky,
    isStableDeepBook,
    isAnomalySpread, supportedPremium,
    velocity,
    hasValidMarket: marketBuyUsd > 0 && steamUsd > 0 && (item.steamWindowDays !== 30 || currentAsk > 0 || hasExactRecentSteamSale)
  };
}

export function cashResult(capital, spent, received, buyReserveUsd, exitSlippageUsd) {
  // Round the two executable legs separately so displayed cash flows
  // reconcile to the last cent, including fractional percentage fees.
  const entryCostUsd = cent(spent + buyReserveUsd);
  const exitProceedsUsd = cent(received - exitSlippageUsd);
  const totalSlipUsd = buyReserveUsd + exitSlippageUsd;
  const cashOnlyProfitUsd = cent(exitProceedsUsd - entryCostUsd);
  return { entryCostUsd, exitProceedsUsd, cashOnlyProfitUsd, cashOnlyRoiPct: capital > 0 ? cent(cashOnlyProfitUsd / capital * 100) : 0,
    buyReserveUsd, exitSlippageUsd, totalSlipUsd, endCashUsd: cent(capital + cashOnlyProfitUsd) };
}

export function slipCost(amount, qty, depth, coefficient) {
  if (qty <= 1 || depth == null) return 0;
  return amount * Math.min(4.5, coefficient * Math.sqrt(qty / Math.max(15, depth || 30))) / 100;
}

export function computeLoopMetrics(params) {
  const {
    capitalUsd = 200,
    pM1Usd = 0,
    pS1Usd = 0,
    pS2Usd = 0,
    pM2Usd = 0,
    acquisitionListings = null, exitListings = null, maxEntryQty = Infinity, useBuyOrderForLeg2 = false,
    buyFeePct = 0,
    sellFeePct = 2.0,
    withdrawFeePct = 0,
    steamFeeMode = 'EXACT_VALVE',
    steamCustomFeePct = 13.04
  } = params;

  const cap0 = Math.max(0, Number(capitalUsd) || 0);
  const effPM1 = calcEffectiveBuyUsd(pM1Usd, buyFeePct);
  const netS1 = calcNetSteamUsd(pS1Usd, steamFeeMode, steamCustomFeePct);
  const exactSteamDetail = calcExactValveSteamFee(pS1Usd);

  const m1 = effPM1 > 0 ? netS1 / effPM1 : 0;
  const leg1ProfitPct = effPM1 > 0 ? (m1 - 1) * 100 : 0;

  const netM2 = calcNetSellUsd(pM2Usd, sellFeePct, withdrawFeePct);
  const m2 = pS2Usd > 0 ? netM2 / pS2Usd : 0;
  const conversionLossPct = pS2Usd > 0 ? (1 - m2) * 100 : 0;

  const mCycle = m1 * m2;
  const netCycleRoiPct = (mCycle - 1) * 100;
  const breakEvenLossLimitPct = m1 > 0 ? (1 - 1 / m1) * 100 : 0;
  const marginOfSafetyPct = breakEvenLossLimitPct - conversionLossPct;

  let cashWallet = cap0;
  let steamWallet = 0;
  const realisticCycles = [];

  for (let k = 1; k <= 12; k++) {
    let q1 = Math.min(wholeUnits(cashWallet, effPM1), Math.max(0, Math.floor(maxEntryQty)));
    if (acquisitionListings !== null && q1 > 1) {
      let low = 1;
      let high = q1;
      while (low < high) {
        const qty = Math.ceil((low + high) / 2);
        const reserve = 1 + estimateAcquisitionSlippagePct(qty, acquisitionListings) / 100;
        if (qty * effPM1 * reserve <= cashWallet + 1e-8) low = qty;
        else high = qty - 1;
      }
      q1 = low;
    }
    const spentM1 = q1 * effPM1;
    cashWallet -= spentM1;
    const cashLeftAfterLeg1 = cashWallet;

    steamWallet += q1 * netS1;
    const steamAfterLeg1 = steamWallet;

    const q2 = wholeUnits(steamWallet, pS2Usd);
    const spentS2 = q2 * pS2Usd;
    steamWallet -= spentS2;

    const cashReturnM2 = q2 * netM2;
    cashWallet += cashReturnM2;
    const reserve = slipCost(spentM1, q1, acquisitionListings, 1.8);
    const exitSlip = useBuyOrderForLeg2 ? 0 : slipCost(cashReturnM2, q2, exitListings, 1.5);
    const settlement = cashResult(cap0, k === 1 ? spentM1 : cap0 - cashWallet + cashReturnM2, cashReturnM2, reserve, exitSlip);
    cashWallet -= settlement.totalSlipUsd;

    const steamCashEquiv = steamWallet * (m2 > 0 ? m2 : 0);
    const cashEquivPortfolio = cashWallet + steamCashEquiv;
    const nominalPortfolio = cashWallet + steamWallet;

    const netProfit = cashEquivPortfolio - cap0;
    const netRoiPct = cap0 > 0 ? (netProfit / cap0) * 100 : 0;

    const theoMult = Math.pow(Math.max(0, mCycle), k);
    const theoPortfolio = cap0 * theoMult;

    realisticCycles.push({
      ...settlement,
      cycle: k,
      days: k * 14,
      weeks: k * 2,
      q1,
      spentM1,
      cashLeftAfterLeg1,
      steamAfterLeg1,
      q2,
      spentS2,
      cashReturnM2,
      cashWallet,
      steamWallet,
      steamCashEquiv,
      cashEquivPortfolio,
      nominalPortfolio,
      netProfit,
      netRoiPct,
      theoMult,
      theoPortfolio,
      theoProfit: theoPortfolio - cap0,
      theoRoiPct: cap0 > 0 ? ((theoPortfolio - cap0) / cap0) * 100 : 0
    });
  }

  return {
    capitalUsd: cap0,
    pM1Usd,
    effPM1,
    pS1Usd,
    netS1,
    exactSteamDetail,
    m1,
    leg1ProfitPct,
    pS2Usd,
    pM2Usd,
    netM2,
    m2,
    conversionLossPct,
    mCycle,
    netCycleRoiPct,
    breakEvenLossLimitPct,
    marginOfSafetyPct,
    firstCycle: realisticCycles[0],
    realisticCycles
  };
}

export function computeSensitivityMatrix(baseParams) {
  const shifts = [-8, -4, 0, 4, 8];
  const grid = [];

  for (const s1Shift of shifts) {
    const row = [];
    for (const m2Shift of shifts) {
      const adjPS1 = baseParams.pS1Usd * (1 + s1Shift / 100);
      const adjPM2 = baseParams.pM2Usd * (1 + m2Shift / 100);
      const effPM1 = calcEffectiveBuyUsd(baseParams.pM1Usd, baseParams.buyFeePct);
      const netS1 = calcNetSteamUsd(adjPS1, baseParams.steamFeeMode, baseParams.steamCustomFeePct);
      const netM2 = calcNetSellUsd(adjPM2, baseParams.sellFeePct, baseParams.withdrawFeePct);

      const m1 = effPM1 > 0 ? netS1 / effPM1 : 0;
      const m2 = baseParams.pS2Usd > 0 ? netM2 / baseParams.pS2Usd : 0;
      const roiPct = (m1 * m2 - 1) * 100;
      row.push({ s1Shift, m2Shift, roiPct, isCenter: s1Shift === 0 && m2Shift === 0 });
    }
    grid.push(row);
  }

  return { shifts, grid };
}

export function findOptimalPairs(items, opts, capitalUsd = 200) {
  const advisor = analyzeCapitalStrategies(items, opts, capitalUsd, {
    style: 'ALL',
    maxQty: 0,
    minSpeed: 'FAST',
    cleanOnly: true
  });
  return advisor.strategies.slice(0, 3).map((s) => ({
    leg1: s.pair.leg1,
    leg2: s.pair.leg2,
    q1: s.pair.c1.q1, q2: s.pair.c1.q2,
    mCycle: 1 + s.pair.cashOnlyRoiPct / 100,
    roiPct: s.pair.cashOnlyRoiPct
  }));
}

export function getCapitalTierInfo(capitalUsd) {
  const c = Math.max(0, Number(capitalUsd) || 0);
  if (c < 75) {
    return {
      id: 'MICRO',
      badge: bi('Micro Budget', 'Mikro Bütçe'),
      rangeLabel: '< $75',
      advice: bi(
        'Use fast $0.40–$5 cases/skins + $4–$20 liquid exit skins so minimal balance gets stuck in Steam Wallet.',
        'Düşük bütçede hızlı satılan $0.40–$5 kasa/skinler + $4–$20 popüler skinlerle içeride bakiye bırakmadan dönün.'
      ),
      minL1Price: 0.28,
      maxL1Price: Math.max(c * 0.85, 10),
      minL2Price: 2.5,
      maxL2Price: Math.max(c * 0.75, 22),
      defaultMaxQ1: 120,
      splitPlan: [
        {
          pct: 100,
          role: bi('Focused Liquid Pair', 'Tek Hızlı Likit Çift'),
          note: bi('Avoids splitting small capital into awkward leftover cents.', 'Sermayeyi bölmeden yüksek tam-sayı verimi.')
        }
      ]
    };
  }
  if (c < 400) {
    return {
      id: 'STARTER',
      badge: bi('Growth Budget', 'Büyüme Bütçesi'),
      rangeLabel: '$75 – $400',
      advice: bi(
        'Sweet spot for CS2 arbitrage: either run 1–10 high-liquidity skins for minimal clicks or active cases for faster Steam growth.',
        'En akıcı aralık: ister 1–10 adet hızlı üst skinle düşük eforlu dönün, ister aktif kasalarla Steam bakiyesini büyütün.'
      ),
      minL1Price: 0.4,
      maxL1Price: c,
      minL2Price: 6,
      maxL2Price: Math.min(c * 0.65, 140),
      defaultMaxQ1: 180,
      splitPlan: [
        {
          pct: 70,
          role: bi('Primary Fast Spread', 'Ana Hızlı Spread'),
          note: bi('Strong 7-day sales volume for reliable Steam exit.', 'Yüksek 7g satış hacmiyle hızlı Steam çıkışı.')
        },
        {
          pct: 30,
          role: bi('Secondary Liquid Hedge', 'İkinci Likit Eşya'),
          note: bi('Diversifies 7-day hold price movement risk.', '7G hold fiyat oynaklık riskini dengeler.')
        }
      ]
    };
  }
  if (c < 1500) {
    return {
      id: 'PRO',
      badge: bi('Mid-High Budget', 'Orta-Üst Bütçe'),
      rangeLabel: '$400 – $1,500',
      advice: bi(
        'Skip hundreds of tiny cases — $5+ liquid rifles and $30–$220 exit skins clear cleanly in 14–16 days without inventory clutter.',
        'Yüzlerce ucuz eşya yerine $5+ hızlı satılan skinler ve $30–$220 likit tüfeklerle az işlemde 14–16 günde temiz döngü kurun.'
      ),
      minL1Price: Math.max(2, c / 160),
      maxL1Price: c,
      minL2Price: 18,
      maxL2Price: Math.min(c * 0.5, 360),
      defaultMaxQ1: 150,
      splitPlan: [
        {
          pct: 50,
          role: bi('Core Liquid Skin / Case', 'Ana Likit Skin / Kasa'),
          note: bi('Low unit count with fast Steam turnover.', 'Düşük adetle hızlı listeleme.')
        },
        {
          pct: 35,
          role: bi('Popular Rifle / AWP Lane', 'Popüler Tüfek / AWP'),
          note: bi('Tight P2P Bid/Ask for rapid cashout.', 'Yüksek P2P Bid/Ask ile hızlı nakit.')
        },
        {
          pct: 15,
          role: bi('Cash Reserve', 'Nakit Tampon'),
          note: bi('Covers leftover rounding & dip buys.', 'Küsurat tamamlama & anlık fırsatlar.')
        }
      ]
    };
  }
  return {
    id: 'WHALE',
    badge: bi('Pro Desk Capital', 'Yüksek Sermaye'),
    rangeLabel: '$1,500+',
    advice: bi(
      'Buying thousands of cheap cases breaks CS2’s 1,000-slot limit and drains books. Trade $20+ liquid rifles, knives & gloves across split lanes.',
      'Yüksek sermayede binlerce ucuz kasa 1.000 slot sınırını aşar. $20+ yüksek hacimli popüler skinler ve likit bıçaklarla az parça çalışın.'
    ),
    minL1Price: Math.max(10, c / 100),
    maxL1Price: c,
    minL2Price: 50,
    maxL2Price: Math.min(c * 0.45, 1100),
    defaultMaxQ1: 100,
    splitPlan: [
      {
        pct: 45,
        role: bi('High-Tier Liquid Skins ($20+)', 'Üst Bant Likit Skin ($20+)'),
        note: bi('Low trade count with strong 7d volume.', 'Az parça, yüksek 7g satış hacmi.')
      },
      {
        pct: 40,
        role: bi('Covert / Liquid Knife Lane', 'Covert / Bıçak Hattı'),
        note: bi('High capital density per trade.', 'Büyük bakiye taşıma gücü.')
      },
      {
        pct: 15,
        role: bi('Buy-Order & Risk Buffer', 'Buy-Order & Risk Tamponu'),
        note: bi('Absorbs hold volatility & instant exits.', 'Volatilite ve hızlı çıkış rezervi.')
      }
    ]
  };
}

export function estimateExecutionReality(metrics, item1, item2, opts = {}) {
  const c1 = metrics.firstCycle;
  const q1 = c1.q1 || 0;
  const q2 = c1.q2 || 0;
  const depth1 = Number(item1?.q) || 0;
  const isCSFloat = opts.marketplace !== 'YOUPIN';

  const vel1 = computeVelocityProfile(item1, opts.marketplace, 1);
  const vel2 = computeVelocityProfile(item2, opts.marketplace, 2);

  // V5.1 Quantity-relative & Queue-Competition fill-time model:
  // Selling large q2 into a congested book (low turnover30Pct + high listing overhang) faces undercut queue drag.
  const queueEff2 =
    vel2.turnover30Pct > 0 && vel2.turnover30Pct < 15 && (Number(item2?.q) || 0) >= 250
      ? 0.6
      : vel2.turnover30Pct > 0 && vel2.turnover30Pct < 22 && (Number(item2?.q) || 0) >= 250
        ? 0.78
        : 0.95;
  const dayRate = (vel, item, leg) => item ? Math.min(vel.estDailySales, getSaleCapacity(item, opts.marketplace, leg).daily) : vel.estDailySales;
  const estFillDays1 =
    q1 <= 0 ? 0 : Math.min(60, Math.max(0, Math.ceil(q1 / Math.max(0.1, dayRate(vel1,item1,1) * 0.85)) - 1));
  const estFillDays2 =
    opts.useBuyOrderForLeg2 || q2 <= 0
      ? 0
      : Math.min(60, Math.max(0, Math.ceil(q2 / Math.max(0.1, dayRate(vel2,item2,2) * queueEff2)) - 1));

  let extraBuyDays = 0;
  let extraSellSteamDays = Math.max(vel1.extraSellDays, estFillDays1);
  let extraCashoutDays = opts.useBuyOrderForLeg2 ? 0 : Math.max(vel2.extraSellDays, estFillDays2);
  const reasons = [];

  if (item1 && (vel1.tier === 'D' || vel1.tier === 'C')) {
    reasons.push(
      bi(
        `Step 1 (${item1.n}): ${vel1.slowWarning || 'Low sales speed may delay Steam exit.'}`,
        `1. Adım (${item1.n}): ${vel1.slowWarning || 'Satış hacmi düşük, Steam çıkışı uzayabilir.'}`
      )
    );
  }
  if (item2 && (vel2.tier === 'D' || vel2.tier === 'C')) {
    reasons.push(
      bi(
        `Step 2 (${item2.n}): ${vel2.slowWarning || 'Cashout exit may sell slowly.'}`,
        `2. Adım (${item2.n}): ${vel2.slowWarning || 'Nakit dönüş satışı yavaş olabilir.'}`
      )
    );
  }

  if (item1 && q1 > vel1.estWeeklyCap && (q1 > 10 || (vel1.stHist && q1 > vel1.st7 && q1 >= 2))) {
    const weeksNeeded = Math.min(8, Math.ceil(q1 / Math.max(1, vel1.estWeeklyCap)));
    extraSellSteamDays += weeksNeeded * 3;
    reasons.push(
      bi(
        `Buying ${q1.toLocaleString('en-US')} units exceeds weekly market absorption (~${vel1.estWeeklyCap}/wk); selling will take longer.`,
        `1. Adımda ${q1.toLocaleString('tr-TR')} adet almak haftalık satış temposunun (~${vel1.estWeeklyCap} ad/hf) üzerinde; satış süresi uzar.`
      )
    );
  }

  const storageUnits = q1 > 1000 ? Math.ceil((q1 - 950) / 1000) : 0;
  if (q1 > 2000) {
    extraBuyDays += Math.min(14, Math.ceil(q1 / 600));
    extraSellSteamDays += Math.min(20, Math.ceil(q1 / 450));
    reasons.push(
      bi(
        `${q1.toLocaleString('en-US')} items cannot be cycled in 14 days: requires ${storageUnits} Storage Units and sweeps thin books.`,
        `${q1.toLocaleString('tr-TR')} adet eşya tek seferde dönmez: ${storageUnits} Storage Unit gerekir ve döngü haftalarca uzar.`
      )
    );
  } else if (q1 > 950) {
    extraBuyDays += 3;
    extraSellSteamDays += 5;
    reasons.push(
      bi(
        `${q1.toLocaleString('en-US')} items exceed CS2’s 1,000-slot inventory limit (${storageUnits} Storage Units needed).`,
        `${q1.toLocaleString('tr-TR')} adet CS2'nin 1.000 envanter slot sınırını aşıyor (${storageUnits} Storage Unit gerekir).`
      )
    );
  } else if (q1 > 300) {
    extraBuyDays += 1;
    extraSellSteamDays += 2;
  }

  let bookRatio1 = 0;
  if (isCSFloat && depth1 > 0 && q1 > 0) {
    bookRatio1 = (q1 / depth1) * 100;
    if (bookRatio1 > 100) {
      extraBuyDays += Math.min(10, Math.ceil(q1 / Math.max(20, depth1)) * 2);
      reasons.push(
        bi(
          `Step 1 count (${q1.toLocaleString('en-US')}) exceeds active CSFloat listings (${depth1}) — price slippage guaranteed.`,
          `1. Adım adet (${q1.toLocaleString('tr-TR')}) mevcut CSFloat ilan derinliğinden (${depth1}) fazla — fiyat kayması (slippage) oluşur.`
        )
      );
    } else if (bookRatio1 > 45) {
      extraBuyDays += 2;
    }
  }

  const totalExtra = extraBuyDays + extraSellSteamDays + extraCashoutDays;
  const batchDelay = Math.max(0, Math.ceil(c1.steamAfterLeg1 / 2000) - 1);
  const minDays = 14 + Math.floor(totalExtra * 0.5) + batchDelay;
  const maxDays = 14 + Math.max(totalExtra, 1) + batchDelay;

  let level = 'smooth';
  let label = bi('Smooth (~14–15 Days)', 'Akıcı (~14–15 Gün)');
  let pillCls = 'pill-mint';

  if (q1 > 1500 || bookRatio1 > 120 || vel1.tier === 'D' || vel2.tier === 'D' || maxDays >= 28) {
    level = 'impractical';
    label = bi(`Impractical (~${minDays}–${maxDays}+ Days)`, `Pratik Değil (~${minDays}–${maxDays}+ Gün)`);
    pillCls = 'pill-crimson';
  } else if (q1 > 400 || vel1.tier === 'C' || vel2.tier === 'C' || maxDays >= 20) {
    level = 'slow';
    label = bi(`Extended (~${minDays}–${maxDays} Days)`, `Süre Uzar (~${minDays}–${maxDays} Gün)`);
    pillCls = 'pill-amber';
  } else if (totalExtra >= 2) {
    level = 'moderate';
    label = bi(`Smooth+ (~${minDays}–${maxDays} Days)`, `Akıcı (~${minDays}–${maxDays} Gün)`);
    pillCls = 'pill-gold';
  }

  return {
    level,
    label,
    pillCls,
    minDays,
    maxDays,
    extraDays: totalExtra,
    estFillDays1,
    estFillDays2,
    storageUnits,
    bookRatio1,
    vel1,
    vel2,
    reasons,
    needsUpperTierSuggestion: level === 'impractical' || level === 'slow'
  };
}

/**
 * Computes an honest 35-99% Quant Confidence Score V3 using quantity-relative fill time,
 * 30d price stability, order-book depth, and true anomaly guards.
 */
function computePairConfidence(l1, l2, c1, reality) {
  let conf = 94;

  // Bonuses for institutional-grade depth, Buff163 fair value, trend safety & 30d stability
  if (l1.m.stability30 <= 0.07) conf += 3;
  if (l1.m.isBelowBuff) conf += 4;
  if (l1.m.isOverBuff) conf -= 7;
  if (l1.m.trendStatus === 'FALLING') conf -= 9;
  else if (l1.m.trendStatus === 'STABLE' || l1.m.trendStatus === 'RISING') conf += 2;
  if (l2.m.trendStatus === 'FALLING') conf -= 6;
  if (l1.vel.bidAskPct >= 91) conf += 2;
  if (l2.vel.bidAskPct >= 91) conf += 2;
  if (l1.vel.tier === 'A' && l2.vel.tier === 'A') conf += 3;

  // Velocity & fill-time risk
  const avgVel = (l1.vel.score + l2.vel.score) / 2;
  if (avgVel < 78) conf -= Math.round((78 - avgVel) * 0.42);
  if (reality.extraDays > 2) conf -= Math.min(18, (reality.extraDays - 1) * 2);

  // Genuine anomaly vs modest pattern/high-ticket realism adjustment
  if (l1.m.isAnomalySpread) conf -= 20;
  if (l1.vel.isKnifeOrGlove) conf -= 4;
  if (l1.vel.isPatternSensitive) conf -= l1.m.isStableDeepBook ? 6 : 14;
  if (l2.vel.isPatternSensitive) conf -= l2.m.isStableDeepBook ? 4 : 10;
  if (l2.m.leg2LossPct < 2.5 && l2.vel.tier !== 'A') conf -= 12;

  // Wide Bid/Ask on cashout exit
  if (l2.vel.bidAskPct > 0 && l2.vel.bidAskPct < 88) conf -= 8;

  // Buying a large share of weekly market supply
  if (c1.q1 > 3 && c1.q1 > l1.vel.estWeeklyCap * 0.65) conf -= 8;

  return Math.max(35, Math.min(99, Math.round(conf)));
}

function estimateAcquisitionSlippagePct(quantity, listings) {
  if (quantity <= 1) return 0;
  return Math.min(4.5, 1.8 * Math.sqrt(quantity / Math.max(15, listings || 30)));
}

export function analyzeCapitalStrategies(items, opts, capitalUsd = 200, filters = {}) {
  const cap = positive(capitalUsd);
  const tier = getCapitalTierInfo(cap);
  const isCSFloat = opts.marketplace !== 'YOUPIN';

  const style = filters.style || 'ALL';
  const cleanOnly = filters.cleanOnly !== false;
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

  const leg1Pool = [];
  const unverifiedEntries = [];
  const leg2Pool = [];

  for (const item of items) {
    if (item.sEst || item.isCustom) continue;
    const qty = Number(item.q) || 0;
    if (isCSFloat && qty < 12) continue;

    if (cleanOnly) {
      if (item.st || item.sv) continue;
      if (item.c === 'Capsule' && (item.v7 || 0) < 35) continue;
    }

    const m = evaluateItemMetrics(item, opts);
    if (!m.hasValidMarket || m.isSpiky) continue;

    const vel = m.velocity;
    const entryVel = computeVelocityProfile(item, opts.marketplace, 1);

    // Leg 1 eligibility (V3: allows deep-book structural spreads & liquid 1-3x knives/gloves in FAST mode!)
    const passCategoryL1 = style === 'CASES' ? item.c === 'Case' : true;
    const passAnomalyL1 = minSpeed === 'MODERATE' || !m.isAnomalySpread || m.supportedPremium;
    if (passCategoryL1 && m.effBuy >= 0.25 && m.effBuy <= cap && (m.needsSteamSaleVerification ||
      (isCSFloat && m.leg1ProfitPct >= 40 && !m.supportedPremium && item.v7 >= 3 && item.v30 >= 10 && !item.ph))) {
      unverifiedEntries.push({ name: item.n, premium: m.leg1ProfitPct });
    }
    if (
      allowedTiers.has(entryVel.tier) && m.canRecommendSteamSale &&
      passCategoryL1 &&
      passAnomalyL1 &&
      m.effBuy >= 0.25 &&
      m.effBuy <= cap &&
      m.leg1ProfitPct >= 2.0 &&
      (m.leg1ProfitPct <= 64 || m.supportedPremium)
    ) {
      const q1Est = Math.min(wholeUnits(cap, m.effBuy), effectiveMaxQ1, getSaleCapacity(item, opts.marketplace, 1).qty,
        isCSFloat ? Math.floor(qty * 0.6) : Infinity);
      if (q1Est > 0) {
        leg1Pool.push({ item, m, vel: entryVel, qty, q1Est });
      }
    }

    // Leg 2 eligibility: strictly eliminate thin-book FN float-overpay anomalies & enforce real Bid/Ask on BOTH CSFloat & Youpin898
    // Leg 2 eligibility: strictly eliminate thin-book FN float-overpay anomalies, Doppler gems/overpay phases, & enforce real Bid/Ask
    const isUnsafeDopplerL2 = Boolean(item.isGem || item.phPrem);
    const bidAskOk = vel.bidAskPct === 0 || vel.bidAskPct >= (isCSFloat ? 83 : 88);
    const l2AllowedTier = allowedTiers.has(vel.tier) && (minSpeed === 'MODERATE' || vel.tier === 'A' || vel.tier === 'B');
    const l2NoKnifeExit = !vel.isKnifeOrGlove || (cap >= 1500 && vel.sold7d >= 8 && qty >= 60);
    const l2MinPrice = Math.min(25, Math.max(tier.minL2Price, cap / 45));
    const l2MinVol = minSpeed === 'MODERATE' || cap >= 1500 ? 15 : 35;
    const maxL2Loss = cap >= 1500 || minSpeed === 'MODERATE' ? 23 : 14.5;
    const l2NotAnomaly = m.leg2LossPct >= 3.0 || (vel.tier === 'A' && vel.mktVol >= 150 && m.leg2LossPct >= 0.5);

    if (
      !isUnsafeDopplerL2 &&
      l2AllowedTier &&
      l2NoKnifeExit &&
      bidAskOk &&
      l2NotAnomaly &&
      (vel.mktVol >= l2MinVol || vel.weeklyUsd >= 600) &&
      m.steamUsd >= Math.min(l2MinPrice, cap * 0.45) &&
      m.steamUsd <= Math.max(tier.maxL2Price, cap * 1.25, 1900) &&
      m.leg2LossPct >= 0 &&
      m.leg2LossPct <= maxL2Loss
    ) {
      leg2Pool.push({ item, m, vel: computeVelocityProfile(item, opts.marketplace, 2), qty });
    }
  }

  // Rank by deployable dollar spread as well as margin. Never relax a
  // user's liquidity filters to fill an empty list.
  const potential = x => x.q1Est * (x.m.netSteam - x.m.effBuy);
  const l1ByDollars = [...leg1Pool].sort((a, b) => potential(b) - potential(a)).slice(0, 20);
  const l2ByDepth = leg2Pool.map(x => ({ x, value: getSaleCapacity(x.item, opts.marketplace, 2).qty * x.m.netSell }))
    .sort((a, b) => b.value - a.value).slice(0, 12).map(({ x }) => x);
  const l1ByProfit = [...leg1Pool].sort((a, b) => b.m.leg1ProfitPct - a.m.leg1ProfitPct).slice(0, 22);
  const l1BySpeed = [...leg1Pool].sort((a, b) => b.vel.score - a.vel.score || b.m.leg1ProfitPct - a.m.leg1ProfitPct).slice(0, 14);
  const l1LowQty = [...leg1Pool].filter((x) => x.q1Est <= 10).sort((a, b) => b.m.leg1ProfitPct - a.m.leg1ProfitPct).slice(0, 16);
  const l1Cases = [...leg1Pool].filter((x) => x.item.c === 'Case').sort((a, b) => b.m.leg1ProfitPct - a.m.leg1ProfitPct).slice(0, 10);

  const l2ByLoss = [...leg2Pool].sort((a, b) => a.m.leg2LossPct - b.m.leg2LossPct).slice(0, 22);
  const l2BySpeed = [...leg2Pool].sort((a, b) => b.vel.score - a.vel.score || a.m.leg2LossPct - b.m.leg2LossPct).slice(0, 16);
  const l2ByOrder = [...leg2Pool]
    .filter((x) => x.vel.bidAskPct >= 92)
    .sort((a, b) => a.m.leg2LossPct - b.m.leg2LossPct)
    .slice(0, 12);

  const l1Candidates = Array.from(
    new Map([...l1ByDollars, ...l1ByProfit, ...l1BySpeed, ...l1LowQty, ...l1Cases].map((x) => [x.item.n, x])).values()
  );
  const l2Candidates = Array.from(
    new Map([...l2ByDepth, ...l2ByLoss, ...l2BySpeed, ...l2ByOrder].map((x) => [x.item.n, x])).values()
  );

  const rawEvaluatedPairs = [];

  for (const l2 of leg2Pool) {
    l2.limit = Math.min(getSaleCapacity(l2.item, opts.marketplace, 2).qty,
      hasCurrentSteamAsk(l2.item) && l2.item.stSellCnt > 0 ? l2.item.stSellCnt : Infinity,
      isCSFloat ? Math.floor(l2.qty * 0.8) : 60, style === 'LOW_QTY' ? 20 : cap >= 1500 ? 60 : 38);
  }
  // Scan every eligible pair before the expensive risk model. Keep the original
  // diversity shortlist plus the strongest cash matches for every entry.
  const preferredEntries = new Set(l1Candidates);
  const preferredExits = new Set(l2Candidates);
  let scannedPairs = 0, profitablePairs = 0, targetPairs = 0;
  for (const l1 of leg1Pool) {
    const costs = [0];
    for (let q = 1; q <= l1.q1Est; q++) {
      const spent = q * l1.m.effBuy;
      const cost = spent + slipCost(spent, q, l1.qty, 1.8);
      if (cost > cap + 1e-8) break;
      costs.push(cent(cost));
    }
    const matches = [];
    for (const l2 of leg2Pool) {
      if ((l1.item.mhn || l1.item.n) === (l2.item.mhn || l2.item.n) || !l2.limit || costs.length < 2) continue;
      scannedPairs++;
      if (l1.m.m1 * l2.m.m2 <= 1) continue;
      let maxEntryQty = 0, bestNet = 0;
      for (let q = 1; q < costs.length; q++) {
        const exits = wholeUnits(q * l1.m.netSteam, l2.m.steamUsd);
        if (exits > l2.limit) break;
        if (!exits) continue;
        const gross = exits * l2.m.netSell;
        const net = cent(cent(gross - (opts.useBuyOrderForLeg2 ? 0 : slipCost(gross, exits, l2.qty, 1.5))) - costs[q]);
        if (net > bestNet) { maxEntryQty = q; bestNet = net; }
      }
      if (!maxEntryQty) continue;
      profitablePairs++;
      if (bestNet >= cap * 0.4) targetPairs++;
      matches.push({ l2, bestNet, maxEntryQty });
    }
    matches.sort((a,b) => b.bestNet - a.bestNet);
    for (const [index, { l2, maxEntryQty }] of matches.entries()) {
      if (index >= 3 && !(preferredEntries.has(l1) && preferredExits.has(l2))) continue;
      const sim = computeLoopMetrics({
        ...opts, capitalUsd: cap, maxEntryQty, acquisitionListings: l1.qty, exitListings: l2.qty,
        pM1Usd: l1.m.marketBuyUsd, pS1Usd: l1.m.steamSellUsd,
        pS2Usd: l2.m.steamUsd, pM2Usd: l2.m.marketSellUsd
      });
      const c1 = sim.firstCycle;
      if (!(c1.cashOnlyProfitUsd > 0) || c1.q2 > l2.limit) continue;
      const reality = estimateExecutionReality(sim, l1.item, l2.item, opts);
      const utilizedPct = c1.steamAfterLeg1 > 0 ? ((c1.steamAfterLeg1 - c1.steamWallet) / c1.steamAfterLeg1) * 100 : 0;
      const speedScore = Math.round((l1.vel.score + l2.vel.score) / 2);
      const avgDays = (reality.minDays + reality.maxDays) / 2;

      const estSlippagePct = cent(c1.totalSlipUsd / cap * 100);
      const slippageAdjProfit = c1.cashOnlyProfitUsd;
      const slippageAdjRoi = c1.cashOnlyRoiPct;
      const bid = l2.m.cashBidUsd;
      const instantNetM2 = calcNetSellUsd(bid, opts.sellFeePct, opts.withdrawFeePct);
      const buyReserve = c1.buyReserveUsd;
      const instantFloorProfit = bid > 0 ? cent(c1.q2 * instantNetM2 - c1.spentM1 - buyReserve) : null;
      const instantFloorRoi = instantFloorProfit === null ? null : instantFloorProfit / cap * 100;

      const execution = evaluateExecutionStress({
        entryLines: [{ item: l1.item, qty: c1.q1, unitSteamUsd: l1.m.steamSellUsd || l1.m.steamUsd, spentUsd: c1.spentM1 }],
        exitLines: [{ item: l2.item, qty: c1.q2, unitSteamUsd: l2.m.steamUsd, unitSellUsd: l2.m.marketSellUsd, unitNetSellUsd: l2.m.netSell, slippageUsd: c1.exitSlippageUsd }],
        capitalUsd: cap,
        idleCashUsd: c1.cashLeftAfterLeg1,
        buyReserveUsd: buyReserve,
        marketplace: opts.marketplace,
        useBuyOrderForLeg2: opts.useBuyOrderForLeg2,
        netSteam: (price) => calcNetSteamUsd(price, opts.steamFeeMode, opts.steamCustomFeePct)
      });
      const stressProfitUsd = execution.cashProfitUsd;
      const stressRoiPct = stressProfitUsd / cap * 100;

      const roiPer14d = slippageAdjRoi * (14 / Math.max(14, avgDays));
      const roiPerDay = c1.cashOnlyRoiPct / Math.max(14, avgDays);

      // Quantity-aware slow check: 1-3x liquid Tier B knife/glove (~1+ sale/day) is NOT slow!
      const slowDayLimit = cap >= 1500 ? 27 : 21;
      const hasSlowLeg =
        l1.vel.tier === 'C' ||
        l2.vel.tier === 'C' ||
        (l1.vel.isKnifeOrGlove && (l1.vel.tier !== 'B' || c1.q1 > (cap >= 1500 ? 8 : 3))) ||
        (l2.vel.isKnifeOrGlove && (l2.vel.tier !== 'B' || c1.q2 > 5)) ||
        reality.maxDays >= slowDayLimit;
      const confidenceScore = computePairConfidence(l1, l2, c1, reality);
      const floorRoiPer14d = instantFloorRoi * (14 / Math.max(14, avgDays));
      const stressRoiPer14d = stressRoiPct * (14 / Math.max(14, avgDays));
      const downsideRoiPer14d = instantFloorProfit === null
        ? stressRoiPer14d
        : Math.min(stressRoiPer14d, floorRoiPer14d);
      const blendedRoiPer14d = roiPer14d * 0.65 + downsideRoiPer14d * 0.35;
      const buffBonus = l1.m.isBelowBuff ? 3.5 : l1.m.isOverBuff ? -4 : 0;
      const trendBonus = l1.m.trendStatus === 'FALLING' ? -6 : l1.m.trendStatus === 'STABLE' ? 1.5 : 0;
      const floorPenalty = instantFloorProfit === null ? -2 : instantFloorProfit < 0 ? -3.5 : 0;
      const l2SpeedBonus =
        (l2.vel.tier === 'A' ? 2.4 : 0) +
        (l2.vel.turnover30Pct >= 22
          ? 1.0
          : l2.vel.turnover30Pct > 0 && l2.vel.turnover30Pct < 14 && c1.q2 >= 12
            ? -2.2
            : 0);
      const q2EffortPenalty = c1.q2 > 14 ? (c1.q2 - 14) * 0.12 : 0;
      const steamZeroPenalty = l1.item.stHist
        ? ((Number(l1.item.st7) || 0) <= 4 && (l1.vel.steamBidAskPct || 0) < 94
          ? -9.0
          : Number(l1.item.st24) === 0 && (Number(l1.item.st7) || 0) < 10
            ? -3.5
            : 0) - ((l1.m.askOverSalePct || 0) >= 6 ? Math.min(5.5, (l1.m.askOverSalePct - 4) * 0.6) : 0)
        : l1.item.st24Checked && l1.item.st24 === 0 && (l1.vel.steamBidAskPct || 0) < 92
          ? -6.5
          : 0;
      const agentScore =
        Math.round(
          (blendedRoiPer14d * 1.55 +
            confidenceScore * 0.24 +
            utilizedPct * 0.08 +
            buffBonus +
            trendBonus +
            floorPenalty +
            l2SpeedBonus +
            steamZeroPenalty -
            q2EffortPenalty) *
          10
        ) / 10;

      rawEvaluatedPairs.push({
        leg1: l1,
        leg2: l2,
        sim,
        c1,
        reality,
        utilizedPct,
        speedScore,
        avgDays,
        estSlippagePct,
        cashOnlyProfitUsd: c1.cashOnlyProfitUsd, cashOnlyRoiPct: c1.cashOnlyRoiPct,
        slippageAdjProfit,
        slippageAdjRoi,
        stressProfitUsd,
        stressCashUsd: execution.cashUsd,
        stressedQty: execution.exitQty,
        execution,
        instantFloorProfit,
        instantFloorRoi,
        roiPer14d,
        roiPerDay,
        hasSlowLeg,
        confidenceScore,
        agentScore
      });
    }
  }

  // V5 STRICT PER-LEG-1 PARETO FRONTIER PRUNING:
  // Mathematically guarantees that for any Leg 1 item, a strictly dominated Leg 2 exit
  // (lower profit AND slower/equal days AND higher/equal item count AND lower/equal trust) can NEVER be chosen!
  const byLeg1 = new Map();
  for (const p of rawEvaluatedPairs) {
    if (p.c1.cashOnlyProfitUsd <= 0) continue;
    const k = p.leg1.item.n;
    if (!byLeg1.has(k)) byLeg1.set(k, []);
    byLeg1.get(k).push(p);
  }

  const evaluatedPairs = [];
  for (const group of byLeg1.values()) {
    for (let i = 0; i < group.length; i++) {
      const a = group[i];
      let dominated = false;
      for (let j = 0; j < group.length; j++) {
        if (i === j) continue;
        const b = group[j];
        const betterOrEqAll =
          b.c1.cashOnlyProfitUsd >= a.c1.cashOnlyProfitUsd - 0.01 &&
          b.reality.maxDays <= a.reality.maxDays &&
          b.c1.q2 <= a.c1.q2 &&
          b.confidenceScore >= a.confidenceScore - 1;
        const strictlyBetterOne =
          b.c1.cashOnlyProfitUsd > a.c1.cashOnlyProfitUsd + 0.25 ||
          b.reality.maxDays < a.reality.maxDays ||
          b.c1.q2 < a.c1.q2 ||
          b.confidenceScore > a.confidenceScore + 1;
        if (betterOrEqAll && strictlyBetterOne) {
          dominated = true;
          break;
        }
      }
      if (!dominated) evaluatedPairs.push(a);
    }
  }

  const usedL1 = new Set();
  const usedL2Counts = new Map();
  const usedPairs = new Set();
  const strategies = [];

  const pickBest = (predicate, scorer, optsPick = {}) => {
    const { requireUniqueL1 = true, l2PenaltyWeight = 0.6 } = optsPick;
    let best = null;
    let bestScore = -Infinity;
    for (const p of evaluatedPairs) {
      if (p.c1.cashOnlyProfitUsd <= 0) continue;
      if (!predicate(p)) continue;
      const pk = `${p.leg1.item.n}|${p.leg2.item.n}`;
      if (usedPairs.has(pk)) continue;
      if (requireUniqueL1 && usedL1.has(p.leg1.item.n)) continue;
      const l2RepeatPenalty = (usedL2Counts.get(p.leg2.item.n) || 0) * l2PenaltyWeight;
      const sc = scorer(p) - l2RepeatPenalty;
      if (sc > bestScore) {
        bestScore = sc;
        best = p;
      }
    }
    if (!best && requireUniqueL1) {
      return pickBest(predicate, scorer, { requireUniqueL1: false, l2PenaltyWeight });
    }
    return best;
  };

  const addStrategy = (id, tagFn, tagClsFn, titleFn, pair) => {
    if (!pair) return;
    usedL1.add(pair.leg1.item.n);
    usedL2Counts.set(pair.leg2.item.n, (usedL2Counts.get(pair.leg2.item.n) || 0) + 1);
    usedPairs.add(`${pair.leg1.item.n}|${pair.leg2.item.n}`);

    let note = pair.leg1.vel.slowWarning || pair.leg2.vel.slowWarning || '';
    if (!note && (pair.leg1.m.isAnomalySpread || pair.leg1.vel.isPatternSensitive)) {
      note = bi(
        `Pattern/float sensitive (${pair.leg1.vel.sold7d} sold/7d) — buy clean lowest listing & check Steam median`,
        `Desen/float duyarlı (7g: ${pair.leg1.vel.sold7d} satış) — alırken en ucuz temiz ilanı & Steam medyanını kontrol et`
      );
    }

    strategies.push({
      id,
      tag: typeof tagFn === 'function' ? tagFn(pair) : tagFn,
      tagCls: typeof tagClsFn === 'function' ? tagClsFn(pair) : tagClsFn,
      title: typeof titleFn === 'function' ? titleFn(pair) : titleFn,
      actionLine: bi(
        `Buy ${pair.c1.q1}x → Sell on Steam → Cash out via ${pair.c1.q2}x`,
        `${pair.c1.q1}x al → Steam'de sat → ${pair.c1.q2}x ile nakde dön`
      ),
      cautionNote: note,
      pair
    });
  };

  // 1. TOP NET PROFIT (Zero artificial L2 penalty — ALWAYS picks the mathematically optimal exit!)
  addStrategy(
    'MAX_PROFIT',
    (p) => (p.hasSlowLeg ? bi('TOP PROFIT · PATIENT', 'EN YÜKSEK KÂR · SABIRLI') : bi('TOP NET PROFIT', 'EN YÜKSEK KÂR')),
    (p) => (p.hasSlowLeg ? 'pill-amber' : 'pill-mint'),
    bi('Highest estimated cash profit', 'En yüksek tahmini nakit kârı'),
    pickBest(
      (p) => p.confidenceScore >= 65,
      (p) => p.cashOnlyProfitUsd,
      { l2PenaltyWeight: 0 }
    )
  );

  // 2. Low-Count Precision Strike (≤10 items, clean & fast, zero L2 sabotage!)
  addStrategy(
    'LOW_QTY_STRIKE',
    (p) => (p.hasSlowLeg ? bi('FEW ITEMS · PATIENT', 'AZ İŞLEM · SABIRLI') : bi('FEW ITEMS · FAST', 'AZ İŞLEM · HIZLI')),
    (p) => (p.hasSlowLeg ? 'pill-amber' : 'pill-gold'),
    bi('Minimal Clicks, Clean Cycle', 'Az Eşya, Zahmetsiz Döngü'),
    pickBest(
      (p) => p.c1.q1 <= 10 && (!p.hasSlowLeg || minSpeed === 'MODERATE'),
      (p) => p.roiPer14d * 1.15 + p.confidenceScore * 0.24 + (p.c1.q1 <= 5 ? 5 : 0) - p.c1.q2 * 0.08,
      { l2PenaltyWeight: 0 }
    )
  );

  // 3. Fastest Instant-Liquidity Cash Flow (strictly Tier A instant-sellers!)
  addStrategy(
    'ULTRA_FAST',
    bi('FASTEST CASH', 'EN HIZLI NAKİT'),
    'pill-ice',
    bi('Instant-Sell High Volume Pair', 'Anında Satılan Çift'),
    pickBest(
      (p) => !p.hasSlowLeg && p.leg1.vel.tier === 'A' && p.speedScore >= 72,
      (p) => p.speedScore * 0.7 + p.roiPer14d * 0.95 + p.confidenceScore * 0.2,
      { l2PenaltyWeight: 0.4 }
    )
  );

  // 4. Highest Capital Efficiency
  addStrategy(
    'MAX_EFF',
    bi('HIGH EFFICIENCY', 'YÜKSEK VERİM'),
    'pill-gold',
    bi('Minimal Leftover Steam Balance', 'En Az Atıl Steam Bakiyesi'),
    pickBest(
      (p) => p.utilizedPct >= 88 && (!p.hasSlowLeg || minSpeed === 'MODERATE'),
      (p) => p.utilizedPct * 1.1 + p.roiPer14d * 1.0 + p.confidenceScore * 0.15,
      { l2PenaltyWeight: 0.5 }
    )
  );

  // 5. Active Liquid Cases Engine
  addStrategy(
    'LIQUID_CASES',
    bi('CASES ONLY', 'KASA MOTORU'),
    'pill-mint',
    bi('High-Volume CS2 Cases', 'Hızlı CS2 Kasa Motoru'),
    pickBest(
      (p) => p.leg1.item.c === 'Case' && p.leg1.vel.score >= 65,
      (p) => p.roiPer14d + p.leg1.vel.score * 0.2,
      { l2PenaltyWeight: 0.5 }
    )
  );

  // 6. High-Alpha Alternative (2nd highest distinct profit opportunity)
  addStrategy(
    'ALT_TOP',
    (p) => (p.hasSlowLeg ? bi('PATIENT · HIGH PROFIT', 'SABIRLI · YÜKSEK KÂR') : bi('HIGH ALPHA ALT', 'ALTERNATİF FIRSAT')),
    (p) => (p.hasSlowLeg ? 'pill-amber' : 'pill-muted'),
    (p) => (p.hasSlowLeg ? bi('Higher Profit (Allow Extra Time)', 'Yüksek Kâr (Satış Uzayabilir)') : bi('Strong Alternative Lane', 'Güçlü Alternatif Fırsat')),
    pickBest(
      () => true,
      (p) => (minSpeed === 'MODERATE' ? p.c1.cashOnlyRoiPct + p.confidenceScore * 0.15 : p.agentScore),
      { l2PenaltyWeight: 0.6 }
    )
  );

  const finalStrategies = strategies.slice(0, 6);

  // SPREAD Agent V5 Executive Briefing + Automatic 2-Lane Knapsack Idle-Cash Optimizer!
  let agentBrief = null;
  if (finalStrategies.length > 0) {
    const ranked = [...finalStrategies].sort((a, b) => b.pair.cashOnlyProfitUsd - a.pair.cashOnlyProfitUsd || b.pair.stressProfitUsd - a.pair.stressProfitUsd);
    const topStrat = ranked[0];
    const p = topStrat.pair;
    const reasons = [];

    reasons.push(
      bi(
        `+${p.roiPerDay.toFixed(2)}%/day (~${p.reality.minDays}–${p.reality.maxDays}d)`,
        `Günde +%${p.roiPerDay.toFixed(2)} (~${p.reality.minDays}–${p.reality.maxDays}g)`
      )
    );

    if (p.instantFloorProfit > 0) {
      reasons.push(
        bi(
          `At current bids: +$${p.instantFloorProfit.toFixed(0)}`,
          `Güncel alış emirleriyle +$${p.instantFloorProfit.toFixed(0)}`
        )
      );
    }

    if (p.leg1.m.vsBuffPct !== null) {
      if (p.leg1.m.vsBuffPct <= 0) {
        reasons.push(
          bi(
            `${Math.abs(p.leg1.m.vsBuffPct).toFixed(1)}% below Buff163`,
            `Buff163'ten %${Math.abs(p.leg1.m.vsBuffPct).toFixed(1)} ucuz`
          )
        );
      } else if (p.leg1.m.vsBuffPct <= 3.5) {
        reasons.push(bi('Matches Buff163 cash price', 'Buff163 küresel fiyatında'));
      }
    }

    if (p.leg1.m.trendStatus === 'FALLING') {
      reasons.push(bi('Caution: 30d downtrend', 'Dikkat: 30g düşüş trendi'));
    } else if (p.leg1.m.trendStatus === 'STABLE') {
      reasons.push(bi('Stable 30d trend', 'Stabil 30g trend'));
    } else if (p.leg1.m.trendStatus === 'RISING') {
      reasons.push(bi('Healthy uptrend', 'Sağlıklı yükseliş'));
    }

    if (p.estSlippagePct > 0.1) {
      reasons.push(
        bi(`Est. slippage ${p.estSlippagePct.toFixed(1)}%`, `Tahmini kayma %${p.estSlippagePct.toFixed(1)}`)
      );
    }

    // V5 KNAPSACK IDLE-CASH OPTIMIZER:
    // If buying q1 leaves >= $25 AND >= 12% of budget sitting idle, find the best Lane 2 to deploy it!
    let knapsackLane2 = null;
    const idleCash = Math.max(0, p.c1.cashLeftAfterLeg1 - p.c1.buyReserveUsd);
    if (!filters._isSubKnapsack && idleCash >= 25 && idleCash >= cap * 0.12) {
      const used = new Set([p.leg1, p.leg2].map(x => x.item.mhn || x.item.n));
      const subItems = items.filter(it => !used.has(it.mhn || it.n));
      const subRes = analyzeCapitalStrategies(subItems, opts, idleCash, {
        style: 'ALL',
        maxQty: Math.min(25, effectiveMaxQ1),
        minSpeed: 'FAST',
        cleanOnly,
        _isSubKnapsack: true
      });
      const subBest = subRes.strategies[0]?.pair;
      if (subBest && subBest.c1.cashOnlyProfitUsd >= 4 && subBest.confidenceScore >= 75) {
        const totalProfit = p.c1.cashOnlyProfitUsd + subBest.c1.cashOnlyProfitUsd;
        const totalRoiPct = (totalProfit / cap) * 100;
        const totalDeployedPct = ((p.c1.spentM1 + subBest.c1.spentM1) / cap) * 100;
        knapsackLane2 = {
          idleCashUsd: idleCash,
          pair: subBest,
          combinedProfitUsd: totalProfit,
          combinedRoiPct: totalRoiPct,
          deployedPct: Math.min(100, totalDeployedPct)
        };
      }
    }

    const splitHint = '';
    agentBrief = {
      strategy: topStrat,
      pair: p,
      headline: bi(
        `Buy ${p.c1.q1}x ${p.leg1.item.n} → cash out via ${p.c1.q2}x ${p.leg2.item.n}`,
        `${p.c1.q1}x ${p.leg1.item.n} al → Steam'de sat → ${p.c1.q2}x ${p.leg2.item.n} ile nakde dön`
      ),
      reasons: reasons.slice(0, 5),
      knapsackLane2,
      splitHint
    };
  }

  return {
    tier,
    effectiveMaxQ1,
    totalCandidates: evaluatedPairs.length,
    searchStats: { scannedPairs, profitablePairs, targetPairs },
    strategies: finalStrategies,
    unverifiedEntryNames: unverifiedEntries.sort((a, b) => b.premium - a.premium).slice(0, 4).map(({ name }) => name),
    agentBrief,
    bestBenchmark: agentBrief?.pair || finalStrategies[0]?.pair || null
  };
}

/**
 * V5.1 Pareto-Optimal Leg 2 Exit Finder for ANY Currently Active Leg 1 Setup:
 * Lets traders compare & 1-click swap among the top 3 mathematically optimal cashout skins
 * (balancing speed, guaranteed buy-order floor, unit count, and net profit).
 */
export function findBestExitsForLeg1(items, leg1Ctx, opts, capitalUsd = 200, limit = 3) {
  if (!Array.isArray(items) || items.length === 0 || !leg1Ctx || leg1Ctx.pM1Usd <= 0 || leg1Ctx.pS1Usd <= 0) {
    return [];
  }
  const cap = positive(capitalUsd);
  const tier = getCapitalTierInfo(cap);
  const isCSFloat = opts.marketplace !== 'YOUPIN';
  const l1Item = leg1Ctx.item || null;
  const l1NameLower = (leg1Ctx.name || l1Item?.n || '').toLowerCase();
  const l1Vel = computeVelocityProfile(l1Item, opts.marketplace, 1);
  const l1Metrics = l1Item
    ? evaluateItemMetrics(l1Item, opts)
    : { stability30: 0.05, isBelowBuff: false, isOverBuff: false, trendStatus: 'STABLE', isAnomalySpread: false };
  const l1Wrap = { item: l1Item || { n: leg1Ctx.name || 'Leg 1' }, m: l1Metrics, vel: l1Vel };

  const minL2Price = Math.min(25, Math.max(tier.minL2Price, cap / 45), cap * 0.45);
  const maxL2Price = Math.max(tier.maxL2Price, cap * 1.25, 1900);
  const rawExits = [];

  for (const item of items) {
    if ((item.mhn || item.n).toLowerCase() === (l1Item?.mhn || l1NameLower).toLowerCase()) continue;
    if (item.sEst || item.isGem || item.phPrem) continue;
    const qty = Number(item.q) || 0;
    if (isCSFloat && qty < 12) continue;
    if (item.st || item.sv) continue;
    if (item.c === 'Capsule' && (item.v7 || 0) < 35) continue;

    const m = evaluateItemMetrics(item, opts);
    if (!m.hasValidMarket || m.isSpiky) continue;
    const vel = computeVelocityProfile(item, opts.marketplace, 2);
    if (vel.tier !== 'A' && vel.tier !== 'B') continue;
    if (vel.isKnifeOrGlove && !(cap >= 1500 && vel.sold7d >= 8 && qty >= 60)) continue;
    if (vel.bidAskPct > 0 && vel.bidAskPct < (isCSFloat ? 83 : 88)) continue;
    if (m.leg2LossPct < 3.0 && !(vel.tier === 'A' && vel.mktVol >= 150 && m.leg2LossPct >= 0.5)) continue;
    if (m.leg2LossPct > (cap >= 1500 ? 23 : 15.5)) continue;
    if (m.steamUsd < minL2Price || m.steamUsd > maxL2Price) continue;

    const sim = computeLoopMetrics({
      capitalUsd: cap,
      maxEntryQty: leg1Ctx.maxEntryQty || Infinity,
      acquisitionListings: l1Item?.q || 0, exitListings: qty, useBuyOrderForLeg2: opts.useBuyOrderForLeg2,
      pM1Usd: leg1Ctx.pM1Usd,
      pS1Usd: leg1Ctx.pS1Usd,
      pS2Usd: m.steamUsd,
      pM2Usd: m.marketSellUsd,
      buyFeePct: opts.buyFeePct,
      sellFeePct: opts.sellFeePct,
      withdrawFeePct: opts.withdrawFeePct,
      steamFeeMode: opts.steamFeeMode,
      steamCustomFeePct: opts.steamCustomFeePct
    });
    const c1 = sim.firstCycle;
    if (c1.q1 <= 0 || c1.q2 <= 0) continue;
    if (hasCurrentSteamAsk(item) && item.stSellCnt > 0 && c1.q2 > item.stSellCnt) continue;
    if (c1.cashOnlyProfitUsd <= 0 || c1.q2 > Math.min(getSaleCapacity(item, opts.marketplace, 2).qty, cap >= 1500 ? 60 : 40)) continue;
    if (l1Item && c1.q1 > getSaleCapacity(l1Item, opts.marketplace, 1).qty) continue;

    const reality = estimateExecutionReality(sim, l1Item, item, opts);
    const avgDays = (reality.minDays + reality.maxDays) / 2;
    const slipRoi = c1.cashOnlyRoiPct;
    const instNetM2 = calcNetSellUsd(m.cashBidUsd, opts.sellFeePct, opts.withdrawFeePct);
    const instantFloorProfit = instNetM2 > 0 ? cent(c1.q2 * instNetM2 - c1.spentM1 - c1.buyReserveUsd) : null;
    const floorRoi = cap > 0 ? (instantFloorProfit / cap) * 100 : 0;

    const roi14 = slipRoi * (14 / Math.max(14, avgDays));
    const floor14 = floorRoi * (14 / Math.max(14, avgDays));
    const blended14 = roi14 * 0.72 + Math.max(0, floor14) * 0.28;
    const l2Wrap = { item, m, vel };
    const conf = computePairConfidence(l1Wrap, l2Wrap, c1, reality);
    const speedBonus =
      (vel.tier === 'A' ? 2.4 : 0) +
      (vel.turnover30Pct >= 22 ? 1.0 : vel.turnover30Pct > 0 && vel.turnover30Pct < 14 && c1.q2 >= 12 ? -2.2 : 0);
    const effortPen = c1.q2 > 14 ? (c1.q2 - 14) * 0.12 : 0;
    const score = Math.round((blended14 * 1.55 + conf * 0.24 + speedBonus - effortPen) * 10) / 10;

    rawExits.push({
      item,
      m,
      vel,
      c1,
      reality,
      instantFloorProfit,
      confidenceScore: conf,
      score
    });
  }

  // Strict Pareto frontier filter
  const pareto = rawExits.filter((a, i) => {
    for (let j = 0; j < rawExits.length; j++) {
      if (i === j) continue;
      const b = rawExits[j];
      const geAll =
        b.c1.cashOnlyProfitUsd >= a.c1.cashOnlyProfitUsd - 0.01 &&
        b.reality.maxDays <= a.reality.maxDays &&
        b.c1.q2 <= a.c1.q2 &&
        b.vel.score >= a.vel.score - 2;
      const gtOne =
        b.c1.cashOnlyProfitUsd > a.c1.cashOnlyProfitUsd + 0.25 ||
        b.reality.maxDays < a.reality.maxDays ||
        b.c1.q2 < a.c1.q2 ||
        b.vel.score > a.vel.score + 2;
      if (geAll && gtOne) return false;
    }
    return true;
  });

  pareto.sort((a, b) => b.c1.cashOnlyProfitUsd - a.c1.cashOnlyProfitUsd || b.score - a.score);
  return pareto.slice(0, limit);
}

export function diagnoseCurrentSetup(metrics, advisorResult, reality) {
  const c1 = metrics.firstCycle;
  const alerts = [];

  if (c1.q1 === 0) {
    return [
      {
        level: 'danger',
        text: bi(
          'Starting capital is below 1 unit of your Leg 1 item. Pick a budget-matched strategy below.',
          'Başlangıç sermayesi 1 adet 1. yön eşyası almaya yetmiyor. Aşağıdan bütçene uygun bir strateji seç.'
        )
      }
    ];
  }

  if (reality && reality.reasons.length > 0) {
    for (const reason of reality.reasons.slice(0, 2)) {
      alerts.push({
        level: reality.level === 'impractical' ? 'danger' : 'warn',
        text: reason
      });
    }
  }

  const trappedSteamPct = c1.steamAfterLeg1 > 0 ? (c1.steamWallet / c1.steamAfterLeg1) * 100 : 0;
  if (c1.q2 === 0) {
    alerts.push({
      level: 'danger',
      text: bi(
        'Net Steam balance after Leg 1 cannot buy 1 unit of your Leg 2 exit skin. Choose a lower-priced exit skin.',
        'Steam bakiyesi 2. yön eşyasından 1 adet almaya yetmiyor. Daha uygun fiyatlı bir dönüş skini seç.'
      )
    });
  } else if (trappedSteamPct > 18) {
    alerts.push({
      level: 'warn',
      text: bi(
        `${trappedSteamPct.toFixed(1)}% of your Steam balance stays leftover after Leg 2. Pick a smaller exit skin to boost efficiency.`,
        `Steam bakiyenin %${trappedSteamPct.toFixed(1)}'i dönüş eşyasına yetmediği için içeride kalıyor.`
      )
    });
  }

  if (metrics.netCycleRoiPct <= 0) {
    alerts.push({
      level: 'danger',
      text: bi(
        'This pair is unprofitable after current fees (M₁ × M₂ ≤ 1.00). Pick a recommended strategy below.',
        'Bu eşleşme mevcut komisyonlarla kâr üretmiyor (M₁ × M₂ ≤ 1.00).'
      )
    });
  } else if (alerts.length === 0) {
    alerts.push({
      level: 'good',
      text: bi(
        `Fast & Optimized: ${(100 - trappedSteamPct).toFixed(1)}% active capital utilization • Est. ${reality?.minDays || 14}–${reality?.maxDays || 15} days.`,
        `Hızlı & Optimize: %${(100 - trappedSteamPct).toFixed(1)} aktif sermaye verimi • Tahmini süre ${reality?.minDays || 14}–${reality?.maxDays || 15} gün.`
      )
    });
  }

  return alerts;
}
