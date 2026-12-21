import { computeRobustSeriesStats } from '../public/js/core/pricing-engine.js';

const DAY = 86400;
const HOUR = 3600000;
const round2 = (value) => Math.round(value * 100) / 100;

function steamQuery(html, exactName, kind) {
  if (typeof html !== 'string' || !exactName) return null;
  const key = ['market', kind, 730, exactName];
  const marker = '"queryKey":' + JSON.stringify(key);

  for (const escaped of [true, false]) {
    const encode = (value) => (escaped ? JSON.stringify(value).slice(1, -1) : value);
    const boundary = encode('{"state":');
    const token = encode(marker);
    const index = html.indexOf(token);
    if (index < 0) continue;
    const start = html.lastIndexOf(boundary, index);
    if (start < 0) continue;
    try {
      const fragment = html.slice(start, index + token.length);
      const query = JSON.parse((escaped ? JSON.parse('"' + fragment + '"') : fragment) + '}');
      const data = query.state?.data;
      if (data) return data;
    } catch {
      // A changed hydration format must not fall back to another wear's rows.
    }
  }
  return null;
}

export function steamBuckets(html) {
  const buckets = new Map();
  if (!html.includes('\\"eCurrency\\":1,')) return buckets;
  const start = html.indexOf('{\\"success\\":true,\\"appid\\":730,\\"buckets\\":[');
  if (start < 0) return buckets;
  const end = html.indexOf('}"', start);
  if (end < 0) return buckets;
  try {
    const list = JSON.parse(JSON.parse('"' + html.slice(start, end + 1) + '"')).buckets;
    for (const row of list) {
      const ask = Number(row.min_price);
      if (
        typeof row.bucket_id === 'string' &&
        Number.isSafeInteger(ask) &&
        ask >= 0 &&
        (!ask || (row.strPrice?.startsWith('$') && Math.round(Number(row.strPrice.slice(1).replaceAll(',', '')) * 100) === ask))
      ) {
        buckets.set(row.bucket_id, ask / 100);
      }
    }
  } catch {
    /* Reject unrecognized listing pages. */
  }
  return buckets;
}

export function steamRecord(html, name, observed = Date.now(), buckets = steamBuckets(html)) {
  const history = extractSteamPriceHistory(html, name, Math.floor(observed / 1000));
  const order = steamQuery(html, name, 'orderbook');
  const book = order?.eCurrency === 1 ? order : null;
  const ask = buckets.get(name) ?? (book?.amtMinSellOrder || 0) / 100;
  if (!history && !ask) return null;
  const levels = [];
  const pairs = book?.rgCompactSellOrders || [];
  for (let i = 0; i < pairs.length && i < 100; i += 2) {
    const price = pairs[i];
    const count = pairs[i + 1];
    if (
      !Number.isSafeInteger(price) ||
      !Number.isSafeInteger(count) ||
      count <= 0 ||
      (!i ? price !== Math.round(ask * 100) : price < pairs[i - 2])
    ) {
      break;
    }
    levels.push([price, count]);
  }
  return { observed, ask, levels, bid: (book?.amtMaxBuyOrder || 0) / 100, history };
}

/**
 * V14 Tiered Freshness Policy:
 * - Historical sales series (24h/3d/7d/14d/30d/90d + quantiles + MAD + EWMA): valid up to 24h
 *   (so scheduled GitHub Actions data is never discarded unnecessarily!)
 * - Active listing asks:
 *   - freshAsk (< 15 min) preserved strictly for backwards compatibility with legacy strict checks
 *   - recentAsk (< 6 hours) exposed via `stRecentAsk` & `stAskVerifiedAt` so V14 can distinguish
 *     LIVE (<20m), FRESH (<2h), and RECENT (<6h) without wiping 1,400 valid Steam asks to 0!
 */
export function steamFields(record, now = Date.now()) {
  if (!record || !Number.isSafeInteger(record.observed)) return {};
  const { observed, ask, levels, bid, history: h } = record;
  const age = now - observed;
  if (age < -120000 || age >= 24 * HOUR) return {};
  const askTime = record.askAt ?? observed;
  const askAge = now - askTime;
  const freshAsk = askAge >= -120000 && askAge < 900000 && ask > 0;
  const recentAsk = askAge >= -120000 && askAge < 6 * HOUR && ask > 0;
  const withinLegacyHist = age < 6 * HOUR;

  return {
    ...(freshAsk
      ? {
          stSellOrd: ask,
          stAskVerifiedAt: askTime,
          stBuyOrd: bid,
          stSellCnt: levels?.[0]?.[1] || 1,
          stAskLevels: levels || []
        }
      : {}),
    ...(recentAsk
      ? {
          stRecentAsk: ask,
          stRecentAskAt: askTime,
          stRecentBid: bid || 0,
          stRecentCnt: levels?.[0]?.[1] || 1,
          stRecentLevels: levels || []
        }
      : {}),
    ...(h && withinLegacyHist
      ? {
          stVerifiedAt: observed,
          stHistoryVerifiedAt: observed,
          stHistoryScope: 'exact-usd',
          stHist: true,
          st24: h.sold24h,
          st24Checked: true,
          st24VerifiedAt: observed,
          st3: h.sold3d || 0,
          st7: h.sold7d,
          st14: h.sold14d || 0,
          st30: h.sold30d,
          st90: h.sold90d || 0,
          stPeakDay7: h.peakDay7,
          stPeakDay30: h.peakDay30,
          stEffDays30: h.effectiveDays30 || 0,
          stSigmaDaily: h.sigmaDailyPct || 0,
          stMadRatio30: h.madRatio30 || 0,
          stEwma: h.ewmaUsd || 0,
          stMed7: h.median7Usd || 0,
          stMedian30: h.median30Usd,
          stQ15: h.q15Usd || 0,
          stQ25: h.q25Usd || 0,
          stQ75: h.q75Usd || 0,
          stQ85: h.q85Usd || 0,
          stLast: h.lastSaleUsd,
          stSales: h.recentSales,
          stAvg7: h.avg7Usd,
          stAvg30: h.avg30Usd,
          stReal: calcRealisticSteamSell({ ...h, lowestAskUsd: recentAsk ? ask : 0 })
        }
      : h
        ? {
            // 6h-24h valid daily history snapshot for V14 clearing engine (never sets legacy stHist)
            stDailyHist: true,
            stHistoryVerifiedAt: observed,
            stHistoryScope: 'exact-usd',
            st24: h.sold24h,
            st3: h.sold3d || 0,
            st7: h.sold7d,
            st14: h.sold14d || 0,
            st30: h.sold30d,
            st90: h.sold90d || 0,
            stPeakDay7: h.peakDay7,
            stPeakDay30: h.peakDay30,
            stEffDays30: h.effectiveDays30 || 0,
            stSigmaDaily: h.sigmaDailyPct || 0,
            stMadRatio30: h.madRatio30 || 0,
            stEwma: h.ewmaUsd || 0,
            stMed7: h.median7Usd || 0,
            stMedian30: h.median30Usd,
            stQ15: h.q15Usd || 0,
            stQ25: h.q25Usd || 0,
            stQ75: h.q75Usd || 0,
            stQ85: h.q85Usd || 0,
            stLast: h.lastSaleUsd,
            stSales: h.recentSales,
            stAvg7: h.avg7Usd,
            stAvg30: h.avg30Usd,
            stReal: calcRealisticSteamSell({ ...h, lowestAskUsd: 0 })
          }
        : {})
  };
}

export function extractSteamPriceHistory(html, exactName, nowSec = Math.floor(Date.now() / 1000)) {
  const data = steamQuery(html, exactName, 'pricehistory');
  if (data?.ecurrency !== 1 || !Array.isArray(data.prices)) return null;
  return summarizeSales(data.prices, nowSec);
}

export function summarizeSales(rows, nowSec = Math.floor(Date.now() / 1000)) {
  const robust = computeRobustSeriesStats(rows, nowSec);
  if (!robust) return null;

  return {
    sold24h: robust.sold24h,
    sold3d: robust.sold3d,
    sold7d: robust.sold7d,
    sold14d: robust.sold14d,
    sold30d: robust.sold30d,
    sold90d: robust.sold90d,
    peakDay7: robust.peakDay7,
    peakDay30: robust.peakDay30,
    activeDays7: robust.activeDays7,
    activeDays30: robust.activeDays30,
    effectiveDays30: robust.effectiveDays30,
    sigmaDailyPct: robust.sigmaDailyPct,
    madRatio30: robust.madRatio30,
    ewmaUsd: robust.ewmaUsd,
    median7Usd: robust.median7Usd,
    median30Usd: robust.median30Usd,
    q15Usd: robust.q15Usd,
    q25Usd: robust.q25Usd,
    q75Usd: robust.q75Usd,
    q85Usd: robust.q85Usd,
    lastSaleUsd: robust.lastSaleUsd,
    lastSaleAgeH: robust.lastSaleAgeH,
    avg7Usd: robust.vwap7Usd,
    avg30Usd: robust.vwap30Usd,
    recentSales: robust.recentSales.slice(-4)
  };
}

export function calcRealisticSteamSell({ lastSaleUsd, avg7Usd, avg30Usd, ewmaUsd, median7Usd, median30Usd, sold7d, lowestAskUsd }) {
  // V14 Robust clearing-price: uses MAD-trimmed EWMA & 7d median when volume >= 5,
  // resisting single-craft spikes AND stale 30d drag; falls back conservatively on thin books.
  let base = 0;
  if (sold7d >= 5 && (ewmaUsd > 0 || median7Usd > 0)) {
    const parts = [ewmaUsd, median7Usd, avg7Usd].filter((v) => v > 0);
    base = parts.reduce((a, b) => a + b, 0) / parts.length;
  } else {
    const references = [lastSaleUsd, sold7d >= 2 ? (median7Usd || avg7Usd) : (median30Usd || avg30Usd)].filter((v) => v > 0);
    if (!references.length) return 0;
    base = Math.min(...references);
  }
  if (lowestAskUsd > 0) base = Math.min(base, lowestAskUsd);
  return round2(base);
}
