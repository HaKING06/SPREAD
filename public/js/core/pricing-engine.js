/**
 * SPREAD V14.0 — Robust Real Clearing-Price & Multi-Scenario Estimation Engine
 *
 * Distinguishes active listing asks from realized transaction prices.
 * Computes five transparent execution scenarios per item:
 *   1. instantUsd    — Immediate buy-order / support fill
 *   2. fastUsd       — Rapid undercut (<24h expected fill)
 *   3. realisticUsd  — Robust time-weighted market clearing price (MAD outlier-trimmed)
 *   4. patientUsd    — Patient upper-quartile target (3-7d wait)
 *   5. optimisticUsd — Optimistic ask / 85th-percentile ceiling (display only, never base profit)
 *
 * All calculations are deterministic, cent-rounded, and attach explicit data-quality
 * & uncertainty metadata without fabricating verified confidence when data is absent.
 */

const HOUR_MS = 3600000;
const DAY_MS = 86400000;
const round2 = (n) => Math.round(Number(n) * 100) / 100;
const pos = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

export const ASK_FRESHNESS = {
  LIVE_MS: 20 * 60 * 1000,      // <20m: live orderbook
  FRESH_MS: 2 * HOUR_MS,        // <2h: fresh scheduled observation
  RECENT_MS: 6 * HOUR_MS,       // <6h: usable recent listing
  HISTORY_MS: 24 * HOUR_MS      // <24h: valid historical sales window
};

export function classifyFreshness(timestampMs, now = Date.now()) {
  const ts = Number(timestampMs) || 0;
  if (!(ts > 0)) return { tier: 'NONE', ageMin: Infinity, fresh: false, usable: false };
  const ageMs = now - ts;
  if (ageMs < -120000) return { tier: 'NONE', ageMin: Infinity, fresh: false, usable: false };
  const ageMin = Math.max(0, Math.round(ageMs / 60000));
  if (ageMs < ASK_FRESHNESS.LIVE_MS) return { tier: 'LIVE', ageMin, fresh: true, usable: true };
  if (ageMs < ASK_FRESHNESS.FRESH_MS) return { tier: 'FRESH', ageMin, fresh: true, usable: true };
  if (ageMs < ASK_FRESHNESS.RECENT_MS) return { tier: 'RECENT', ageMin, fresh: false, usable: true };
  if (ageMs < ASK_FRESHNESS.HISTORY_MS) return { tier: 'DAILY', ageMin, fresh: false, usable: false };
  return { tier: 'STALE', ageMin, fresh: false, usable: false };
}

/**
 * Computes weighted quantile from sorted [{ p, w }] array.
 */
export function weightedQuantile(sortedPairs, q) {
  if (!sortedPairs.length) return 0;
  let totalW = 0;
  for (const row of sortedPairs) totalW += row.w;
  if (!(totalW > 0)) return 0;
  const target = Math.max(0, Math.min(1, q)) * totalW;
  let acc = 0;
  for (const row of sortedPairs) {
    acc += row.w;
    if (acc >= target) return row.p;
  }
  return sortedPairs[sortedPairs.length - 1].p;
}

/**
 * MAD (Median Absolute Deviation) outlier filter + robust time-weighted clearing model.
 * Eliminates single special-float / sticker-craft spikes AND fat-finger dumps.
 */
export function computeRobustSeriesStats(salesRows, nowSec = Math.floor(Date.now() / 1000)) {
  if (!Array.isArray(salesRows) || salesRows.length === 0) return null;
  const valid = [];
  for (const row of salesRows) {
    const t = Number(row?.t ?? row?.time);
    const p = Number(row?.p ?? row?.price_median ?? row?.price);
    const q = Math.max(1, Math.floor(Number(row?.q ?? row?.purchases ?? row?.count) || 1));
    if (Number.isFinite(t) && t > 0 && t <= nowSec + 120 && Number.isFinite(p) && p > 0) {
      valid.push({ t, p, q });
    }
  }
  if (!valid.length) return null;
  valid.sort((a, b) => a.t - b.t);

  const windowStats = (days) => {
    const cutoff = nowSec - days * 86400;
    const sub = valid.filter((r) => r.t > cutoff);
    if (!sub.length) return { qty: 0, vwap: 0, median: 0, mad: 0, madRatio: 0, trimmedVwap: 0, q15: 0, q25: 0, q75: 0, q85: 0 };
    const sorted = [...sub].map((r) => ({ p: r.p, w: r.q })).sort((a, b) => a.p - b.p);
    let qty = 0;
    let val = 0;
    for (const r of sub) {
      qty += r.q;
      val += r.p * r.q;
    }
    const vwap = qty > 0 ? val / qty : 0;
    const median = weightedQuantile(sorted, 0.5);
    const devs = sub.map((r) => ({ p: Math.abs(r.p - median), w: r.q })).sort((a, b) => a.p - b.p);
    const mad = weightedQuantile(devs, 0.5);
    // Consistent normal-scale factor (1.4826 * MAD) with minimum 3% band for penny rounding
    const band = Math.max(median * 0.03, mad * 1.4826 * 2.5);
    let trimQty = 0;
    let trimVal = 0;
    const trimmedSorted = [];
    for (const r of sub) {
      if (Math.abs(r.p - median) <= band) {
        trimQty += r.q;
        trimVal += r.p * r.q;
        trimmedSorted.push({ p: r.p, w: r.q });
      }
    }
    trimmedSorted.sort((a, b) => a.p - b.p);
    const useSorted = trimmedSorted.length ? trimmedSorted : sorted;
    return {
      qty,
      vwap: round2(vwap),
      median: round2(median),
      mad: round2(mad),
      madRatio: median > 0 ? Math.round((mad / median) * 10000) / 10000 : 0,
      trimmedVwap: round2(trimQty > 0 ? trimVal / trimQty : vwap),
      q15: round2(weightedQuantile(useSorted, 0.15)),
      q25: round2(weightedQuantile(useSorted, 0.25)),
      q75: round2(weightedQuantile(useSorted, 0.75)),
      q85: round2(weightedQuantile(useSorted, 0.85))
    };
  };

  const w1 = windowStats(1);
  const w3 = windowStats(3);
  const w7 = windowStats(7);
  const w14 = windowStats(14);
  const w30 = windowStats(30);
  const w90 = windowStats(90);

  // Time-weighted Exponential Moving Average over last 30d (half-life = 3.5 days), MAD-trimmed
  const halfLifeSec = 3.5 * 86400;
  const lambda = Math.LN2 / halfLifeSec;
  const refMed = w7.qty >= 3 ? w7.median : w30.median || valid[valid.length - 1].p;
  const refBand = Math.max(refMed * 0.06, (w30.mad || w7.mad || refMed * 0.04) * 1.4826 * 2.5);
  let ewmaNum = 0;
  let ewmaDen = 0;
  const last30 = valid.filter((r) => r.t > nowSec - 30 * 86400);
  for (const r of last30) {
    if (Math.abs(r.p - refMed) > refBand) continue;
    const ageSec = Math.max(0, nowSec - r.t);
    const decay = Math.exp(-lambda * ageSec);
    // Cap per-bucket volume weight logarithmically so a 1-hour pump cannot dominate the entire curve
    const volW = Math.min(r.q, 25) + Math.log1p(Math.max(0, r.q - 25));
    const w = decay * volW;
    ewmaNum += r.p * w;
    ewmaDen += w;
  }
  const ewmaUsd = round2(ewmaDen > 0 ? ewmaNum / ewmaDen : refMed);

  // Daily distribution & realized daily log-return volatility over last 30d
  const dayVolMap = new Map();
  const dayPriceMap = new Map();
  for (const r of last30) {
    const dayIdx = Math.floor((nowSec - r.t) / 86400);
    if (dayIdx < 0 || dayIdx >= 30) continue;
    dayVolMap.set(dayIdx, (dayVolMap.get(dayIdx) || 0) + r.q);
    const prev = dayPriceMap.get(dayIdx) || { val: 0, q: 0 };
    prev.val += r.p * r.q;
    prev.q += r.q;
    dayPriceMap.set(dayIdx, prev);
  }
  let peakDay7 = 0;
  let peakDay30 = 0;
  let activeDays7 = 0;
  let activeDays30 = 0;
  let sumSqShare30 = 0;
  for (const [dayIdx, q] of dayVolMap.entries()) {
    if (q > 0) {
      activeDays30++;
      if (dayIdx < 7) {
        activeDays7++;
        if (q > peakDay7) peakDay7 = q;
      }
      if (q > peakDay30) peakDay30 = q;
      if (w30.qty > 0) {
        const s = q / w30.qty;
        sumSqShare30 += s * s;
      }
    }
  }
  // Effective active days (1 / Herfindahl index): 1.0 = all volume in 1 day; 30.0 = perfectly uniform daily volume!
  const effectiveDays30 = sumSqShare30 > 0 ? Math.round((1 / sumSqShare30) * 10) / 10 : 0;

  // Daily realized price volatility (std dev of consecutive active day log returns)
  const dailySeries = [...dayPriceMap.entries()]
    .sort((a, b) => b[0] - a[0]) // oldest to newest
    .map(([, d]) => d.val / d.q)
    .filter((p) => p > 0);
  let sigmaDailyPct = 0;
  if (dailySeries.length >= 4) {
    const rets = [];
    for (let i = 1; i < dailySeries.length; i++) {
      const r = Math.log(dailySeries[i] / dailySeries[i - 1]);
      if (Number.isFinite(r) && Math.abs(r) < 0.6) rets.push(r);
    }
    if (rets.length >= 3) {
      const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
      const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, rets.length - 1);
      sigmaDailyPct = Math.round(Math.sqrt(variance) * 10000) / 100;
    }
  }

  const last = valid[valid.length - 1];
  return {
    sold24h: w1.qty,
    sold3d: w3.qty,
    sold7d: w7.qty,
    sold14d: w14.qty,
    sold30d: w30.qty,
    sold90d: w90.qty,
    peakDay7,
    peakDay30,
    activeDays7,
    activeDays30,
    effectiveDays30,
    sigmaDailyPct,
    ewmaUsd,
    vwap3Usd: w3.vwap,
    vwap7Usd: w7.trimmedVwap || w7.vwap,
    vwap14Usd: w14.trimmedVwap || w14.vwap,
    vwap30Usd: w30.trimmedVwap || w30.vwap,
    median7Usd: w7.median,
    median30Usd: w30.median,
    madRatio30: w30.madRatio,
    q15Usd: w30.q15 || w7.q15,
    q25Usd: w30.q25 || w7.q25,
    q75Usd: w7.qty >= 3 ? w7.q75 : w30.q75,
    q85Usd: w30.q85 || w7.q85,
    lastSaleUsd: round2(last.p),
    lastSaleAgeH: Math.max(0, Math.round((nowSec - last.t) / 3600)),
    recentSales: valid.slice(-6).map(({ t, p, q }) => ({ t, p: round2(p), q }))
  };
}

/**
 * Estimates 5 Steam selling scenarios for Leg 1 AND realistic Steam purchase price for Leg 2.
 */
export function estimateSteamPricing(item, opts = {}, now = Date.now()) {
  const conservative = opts.conservativeSteamPrice !== false;
  const sRaw = pos(item?.s);
  const s7 = pos(item?.s7) || sRaw;
  const s30 = pos(item?.s30) || s7;
  const s90 = pos(item?.s90) || s30;
  const waxSteam = pos(item?.waxSteam);

  const askTs = item?.stAskVerifiedAt || item?.stRecentAskAt || 0;
  const askVal = pos(item?.stSellOrd) || pos(item?.stRecentAsk);
  const askFresh = classifyFreshness(askTs, now);
  const histFresh = classifyFreshness(item?.stHistoryVerifiedAt ?? item?.stVerifiedAt, now);
  const hasUsableAsk = askVal > 0 && askFresh.usable;
  const hasLiveAsk = askVal > 0 && askFresh.fresh;

  // Determine whether exact USD Steam history is currently valid (24h TTL for historical series)
  const hasExactHist = Boolean(
    (item?.stHist || item?.stDailyHist) &&
    (!item.stHistoryScope || item.stHistoryScope === 'exact-usd') &&
    (histFresh.tier !== 'STALE' && histFresh.tier !== 'NONE' || item.stHistoryVerifiedAt == null) &&
    (pos(item.st30) > 0 || pos(item.st7) > 0 || pos(item.stReal) > 0)
  );

  const liveAsk = hasLiveAsk ? askVal : 0;
  const usableAsk = hasUsableAsk ? askVal : 0;
  const activeAsk = liveAsk || usableAsk || sRaw || s7 || s30;
  const steamBid = hasUsableAsk ? (pos(item?.stBuyOrd) || pos(item?.stRecentBid)) : (pos(item?.stBuyOrd) || pos(item?.stRecentBid));

  const st7 = hasExactHist ? pos(item.st7) : 0;
  const st30 = hasExactHist ? pos(item.st30) : 0;
  const stLast = hasExactHist ? pos(item.stLast) : 0;
  const stAvg7 = hasExactHist ? pos(item.stAvg7) : 0;
  const stAvg30 = hasExactHist ? pos(item.stAvg30) : 0;
  const stMed7 = hasExactHist ? pos(item.stMed7) : 0;
  const stMed30 = hasExactHist ? pos(item.stMedian30) : 0;
  const stEwma = hasExactHist ? pos(item.stEwma) : 0;
  const stQ15 = hasExactHist ? pos(item.stQ15) : 0;
  const stQ25 = hasExactHist ? pos(item.stQ25) : 0;
  const stQ75 = hasExactHist ? pos(item.stQ75) : 0;
  const stQ85 = hasExactHist ? pos(item.stQ85) : 0;
  const stRealStored = hasExactHist ? pos(item.stReal) : 0;

  let realisticUsd = 0;
  let fastUsd = 0;
  let instantUsd = 0;
  let patientUsd = 0;
  let optimisticUsd = 0;
  let uncertaintyPct = 12;
  let source = 'REFERENCE';

  if (hasExactHist) {
    source = hasLiveAsk ? 'STEAM_EXACT_LIVE' : hasUsableAsk ? 'STEAM_EXACT_RECENT' : 'STEAM_HISTORY';

    // Robust recent central tendency — resists BOTH single-craft outliers AND stale 30d drag!
    const recentCore = st7 >= 5
      ? (stEwma || stMed7 || stAvg7 || stRealStored)
      : st7 >= 2
        ? ((stMed7 || stAvg7 || stLast) * 0.6 + (stMed30 || stAvg30 || stAvg7) * 0.4)
        : (stMed30 || stAvg30 || stLast || stRealStored);

    // Build weighted robust realistic clearing estimate
    const parts = [];
    if (stMed7 > 0 && st7 >= 3) parts.push({ v: stMed7, w: 0.40 });
    else if (stMed30 > 0) parts.push({ v: stMed30, w: 0.35 });
    if (stEwma > 0) parts.push({ v: stEwma, w: 0.35 });
    if (stAvg7 > 0 && st7 >= 2) parts.push({ v: stAvg7, w: 0.25 });
    else if (stAvg30 > 0) parts.push({ v: stAvg30, w: 0.25 });
    if (!parts.length && stRealStored > 0) parts.push({ v: stRealStored, w: 1 });
    if (!parts.length && stLast > 0) parts.push({ v: stLast, w: 1 });

    let wSum = 0;
    let wVal = 0;
    for (const pt of parts) {
      // Guard any component against >35% outlier spike above recentCore
      const clamped = recentCore > 0 ? Math.min(pt.v, recentCore * 1.25) : pt.v;
      wVal += clamped * pt.w;
      wSum += pt.w;
    }
    let rawRealistic = wSum > 0 ? wVal / wSum : recentCore;

    // Never assume you can sell ABOVE the current lowest active Steam ask!
    if (activeAsk > 0) rawRealistic = Math.min(rawRealistic, activeAsk);
    // On thin items (<5 sales/7d), also cap near recent realized trades (prevents phantom-ask overestimation like Vice MW!)
    if (st7 < 5 && stLast > 0) {
      const capRecent = stMed30 > 0 ? Math.max(stLast, stMed30) * 1.03 : stLast * 1.02;
      rawRealistic = Math.min(rawRealistic, capRecent);
    }
    // If conservative flag is on and there's a big jump vs 30d median on thin volume, blend down
    if (conservative && st7 < 8 && stMed30 > 0 && rawRealistic > stMed30 * 1.15) {
      rawRealistic = stMed30 * 1.12;
    }

    realisticUsd = round2(Math.max(0.03, rawRealistic));
    const supportFloor = stQ15 > 0 ? stQ15 : stQ25 > 0 ? stQ25 : realisticUsd * 0.92;
    instantUsd = round2(steamBid > 0 ? Math.min(steamBid, realisticUsd) : Math.min(realisticUsd * 0.90, supportFloor));
    fastUsd = round2(Math.max(instantUsd, Math.min(activeAsk > 0 ? activeAsk * 0.99 : realisticUsd, realisticUsd * 0.985)));
    patientUsd = round2(Math.max(realisticUsd, Math.min(activeAsk || Infinity, stQ75 > 0 ? stQ75 : realisticUsd * 1.04)));
    optimisticUsd = round2(Math.max(patientUsd, Math.min(activeAsk || Infinity, stQ85 > 0 ? stQ85 : activeAsk || patientUsd)));

    const madR = pos(item.stMadRatio30) || 0.04;
    const sampleUnc = st30 >= 50 ? 1.5 : st30 >= 15 ? 3.5 : st30 >= 5 ? 6.0 : 10.0;
    uncertaintyPct = round2(Math.min(25, sampleUnc + madR * 100 * 0.8 + (hasLiveAsk ? 0 : 1.5)));
  } else {
    // Reference feed path (CSGOTrader Steam 24h/7d/30d + Waxpeer cross-check)
    const refCap = conservative
      ? Math.min(
          sRaw || Infinity,
          s7 > 0 ? s7 * 1.03 : Infinity,
          s30 > 0 ? s30 * 1.12 : Infinity
        )
      : (sRaw || s7 || s30);
    // Cross-validate against real-time Waxpeer steam_price if available and noticeably lower
    let base = Number.isFinite(refCap) ? refCap : activeAsk;
    if (waxSteam > 0 && base > 0 && waxSteam < base * 0.94) {
      // Live Waxpeer reports a lower current Steam price than 5h-old CSGOTrader -> pull toward consensus
      base = base * 0.4 + waxSteam * 0.6;
      source = 'REFERENCE_DIVERGENT';
      uncertaintyPct = 13;
    } else if (waxSteam > 0 && base > 0 && Math.abs(waxSteam / base - 1) <= 0.08) {
      source = 'REFERENCE_CORROBORATED';
      uncertaintyPct = 6.5;
    } else {
      uncertaintyPct = 10.5;
    }
    if (liveAsk > 0) base = Math.min(base, liveAsk);
    else if (usableAsk > 0) base = Math.min(base, usableAsk);
    realisticUsd = round2(Math.max(0, base));
    instantUsd = round2(steamBid > 0 ? Math.min(steamBid, realisticUsd) : realisticUsd * 0.87);
    fastUsd = round2(realisticUsd * 0.98);
    patientUsd = round2(Math.min(activeAsk || realisticUsd * 1.04, realisticUsd * 1.03));
    optimisticUsd = round2(Math.max(patientUsd, activeAsk || patientUsd));
  }

  // Acquisition price when BUYING on Steam (Leg 2):
  // - If true LIVE active Steam listing (<20m) is verified, use it directly!
  // - Otherwise NEVER let a 3-6h stale stRecentAsk or 5h-old CSGOTrader quote undercut live waxSteam / sRaw!
  const waxBuyGuard = waxSteam > 0 && sRaw > 0 && waxSteam <= sRaw * 1.35 ? waxSteam : 0;
  const buyOnSteamUsd = round2(
    liveAsk > 0
      ? liveAsk
      : Math.max(sRaw, waxBuyGuard, usableAsk, realisticUsd)
  );
  const askOverRealisticPct = realisticUsd > 0 && activeAsk > realisticUsd
    ? Math.round(((activeAsk / realisticUsd) - 1) * 1000) / 10
    : 0;

  return {
    source,
    hasExactHist,
    hasLiveAsk,
    hasUsableAsk,
    askFreshness: askFresh,
    histFreshness: histFresh,
    activeAskUsd: round2(activeAsk),
    buyOnSteamUsd,
    steamBidUsd: round2(steamBid),
    instantUsd,
    fastUsd,
    realisticUsd,
    patientUsd,
    optimisticUsd,
    askOverRealisticPct,
    uncertaintyPct
  };
}

/**
 * Estimates 5 Cash-Marketplace selling scenarios (CSFloat / Youpin898) for Leg 2
 * AND realistic acquisition price for Leg 1.
 */
export function estimateCashMarketPricing(item, opts = {}, now = Date.now()) {
  const mkt = opts.marketplace === 'YOUPIN' ? 'YOUPIN' : 'CSFLOAT';
  const useBuyOrder = Boolean(opts.useBuyOrderForLeg2);
  const floorAsk = pos(mkt === 'YOUPIN' ? item?.yp : item?.cf);
  const rawBid = pos(mkt === 'YOUPIN' ? item?.ypo : item?.cfo);
  const bid = rawBid > 0 && floorAsk > 0 && rawBid <= floorAsk * 1.01 ? rawBid : 0;
  const buffAsk = pos(item?.b);

  const cfFresh = classifyFreshness(item?.cfVerifiedAt, now);
  const hasCfHist = mkt === 'CSFLOAT' && cfFresh.tier !== 'STALE' && cfFresh.tier !== 'NONE' && pos(item?.cf7) > 0;
  const cfAvg7 = hasCfHist ? pos(item.cfAvg7) : 0;
  const cfMed7 = hasCfHist ? pos(item.cfMed7) : 0;
  const cfMed30 = hasCfHist ? pos(item.cfMed30) : 0;

  // When selling on CSFloat/Youpin:
  // - If useBuyOrder: instant liquidation at highest buy order (bid)
  // - Otherwise: lowest listing floor, guarded if recent 7d realized median/avg is BELOW current floor
  //   (note: if cfAvg7 > floorAsk due to sticker/float crafts, we NEVER price above floorAsk!)
  let realisticSellUsd = floorAsk;
  let craftSkewRatio = 1;
  if (hasCfHist && floorAsk > 0) {
    const realizedRef = cfMed7 > 0 ? cfMed7 : cfAvg7;
    if (realizedRef > 0) {
      craftSkewRatio = Math.round((realizedRef / floorAsk) * 100) / 100;
      if (realizedRef < floorAsk) {
        // Real trades cleared below today's lowest listing -> pull realistic exit price down!
        realisticSellUsd = Math.max(bid || realizedRef * 0.96, realizedRef * 0.7 + floorAsk * 0.3);
      }
    }
  }
  // Cross-check Youpin against Buff163 (prevents stale Youpin reference spikes)
  if (mkt === 'YOUPIN' && buffAsk > 0 && floorAsk > buffAsk * 1.15) {
    realisticSellUsd = Math.min(realisticSellUsd, buffAsk * 1.06);
  }

  const instantUsd = round2(bid > 0 ? bid : realisticSellUsd * 0.91);
  const fastUsd = round2(Math.max(instantUsd, realisticSellUsd * 0.99));
  const realisticUsd = round2(useBuyOrder ? instantUsd : realisticSellUsd);
  const patientUsd = round2(Math.max(realisticUsd, floorAsk));
  const optimisticUsd = round2(Math.max(patientUsd, cfMed30 > 0 ? Math.min(floorAsk * 1.04, cfMed30) : floorAsk * 1.02));
  const bidAskPct = floorAsk > 0 && bid > 0 ? Math.round((bid / floorAsk) * 1000) / 10 : 0;

  return {
    marketplace: mkt,
    hasLiveFloor: mkt === 'CSFLOAT' ? item?.cfQuoteSource === 'csfloat' : floorAsk > 0,
    hasCashHist: hasCfHist,
    cashFreshness: cfFresh,
    buyOnMarketUsd: round2(floorAsk),
    bidUsd: round2(bid),
    bidAskPct,
    craftSkewRatio,
    instantUsd,
    fastUsd,
    realisticUsd,
    patientUsd,
    optimisticUsd,
    uncertaintyPct: hasCfHist ? 3.5 : bidAskPct >= 90 ? 5.5 : 8.5
  };
}
