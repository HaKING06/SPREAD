import { applySteamHistorySeed } from '../core/steam-history-seed.js';
/**
 * SPREAD (spread.haking.tr) — 3-Tier Live Market Data + Steam 24h Verification Service
 */

import { DEFAULT_FX_RATES } from '../core/config.js';

const VERIFY_TTL_MS = 15 * 60 * 1000;
const VERIFY_RETRY_MS = 60 * 1000;
const VERIFIED_STEAM_FIELDS = [
  'st24', 'st24Checked', 'st24VerifiedAt', 'stHist', 'stDailyHist', 'st3', 'st7', 'st14', 'st30', 'st90',
  'stLast', 'stLastH', 'stAvg7', 'stAvg30', 'stPeakDay30', 'stMedian30', 'stMed7', 'stEwma',
  'stQ15', 'stQ25', 'stQ75', 'stQ85', 'stEffDays30', 'stSigmaDaily', 'stMadRatio30',
  'stReal', 'stSales', 'stMed', 'stBuyOrd', 'stRecentAsk', 'stRecentAskAt', 'stRecentBid', 'stRecentLevels',
  'stHistoryVerifiedAt', 'stPeakDay7', 'stHistoryScope', 'stSellOrd', 'stAskLevels', 'stSellCnt', 'stBuyCnt', 'stVerifiedAt', 'stAskVerifiedAt'
];

async function fetchJsonSafe(url, timeoutMs = 12000, fetchOpts = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...fetchOpts, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function mergeCatalogAndPrices(catalogItems, priceMap, customItems = []) {
  const merged = [];
  const seen = new Set();

  for (const ci of customItems) {
    if (!ci || !ci.name || seen.has(ci.name)) continue;
    seen.add(ci.name);
    merged.push({
      n: ci.name,
      c: ci.category || 'Özel',
      wp: '',
      w: ci.wear || '',
      r: 'Kullanıcı',
      rc: '#f0b90b',
      st: 0,
      sv: 0,
      img: ci.img || '/assets/brand/logo-192.png',
      s: Number(ci.steamUsd) || 0,
      s7: Number(ci.steamUsd) || 0,
      s30: Number(ci.steamUsd) || 0,
      s90: Number(ci.steamUsd) || 0,
      cf: Number(ci.csfloatUsd) || 0,
      cfo: 0,
      q: Number(ci.qty) || 99,
      yp: Number(ci.youpinUsd) || Number(ci.csfloatUsd) || 0,
      v24: 10,
      v7: 60,
      v30: 240,
      vm: Number(ci.csfloatUsd) || 0,
      mv: 200,
      isCustom: true,
      customId: ci.id
    });
  }

  for (const meta of catalogItems || []) {
    const p = priceMap?.[meta.n];
    if (!p || seen.has(meta.n)) continue;
    seen.add(meta.n);
    merged.push({
      ...meta,
      waxSteam: Number(p.waxSteam) || 0,
      steamWindowDays: p.steamWindowDays || 0,
      stHistoryVerifiedAt: p.stHistoryVerifiedAt,
      stPeakDay7: p.stPeakDay7 || 0,
      cfPeakDay7: p.cfPeakDay7 || 0,
      cfPeakDay30: p.cfPeakDay30 || 0,
      volumeSource: p.volumeSource || 'snapshot',
      cfQuoteSource: p.cfQuoteSource || 'snapshot',
      ypQuoteSource: p.ypQuoteSource || 'snapshot',
      s: Number(p.s) || 0,
      s7: Number(p.s7) || Number(p.s) || 0,
      s30: Number(p.s30) || Number(p.s) || 0,
      s90: Number(p.s90) || Number(p.s) || 0,
      sEst: Boolean(p.sEst),
      cf: Number(p.cf) || 0,
      cfo: Number(p.cfo) || 0,
      q: Number(p.q) || 0,
      yp: Number(p.yp) || 0,
      ypo: Number(p.ypo) || 0,
      b: Number(p.b) || 0,
      bo: Number(p.bo) || 0,
      v24: Number(p.v24) || 0,
      v7: Number(p.v7) || 0,
      v30: Number(p.v30) || 0,
      vm: Number(p.vm) || 0,
      mv: Number(p.mv) || 0,
      cf24: Number(p.cf24) || 0,
      cf7: Number(p.cf7) || 0,
      cf30: Number(p.cf30) || 0,
      cf90: Number(p.cf90) || 0,
      cfAvg7: Number(p.cfAvg7) || 0,
      cfMed7: Number(p.cfMed7) || 0,
      cfMed30: Number(p.cfMed30) || 0,
      cfSigmaDaily: Number(p.cfSigmaDaily) || 0,
      cfVerifiedAt: Number(p.cfVerifiedAt) || 0,
      st24: Number(p.st24) || 0,
      st24Checked: Boolean(p.st24Checked),
      st24VerifiedAt: p.st24VerifiedAt,
      stHist: Boolean(p.stHist),
      stDailyHist: Boolean(p.stDailyHist),
      stHistoryScope: p.stHistoryScope || null,
      stVerifiedAt: Number(p.stVerifiedAt) || 0,
      stAskVerifiedAt: Number(p.stAskVerifiedAt) || 0,
      stRecentAsk: Number(p.stRecentAsk) || 0,
      stRecentAskAt: Number(p.stRecentAskAt) || 0,
      stRecentBid: Number(p.stRecentBid) || 0,
      stRecentLevels: Array.isArray(p.stRecentLevels) ? p.stRecentLevels : [],
      st3: Number(p.st3) || 0,
      st7: Number(p.st7) || 0,
      st14: Number(p.st14) || 0,
      st30: Number(p.st30) || 0,
      st90: Number(p.st90) || 0,
      stLast: Number(p.stLast) || 0,
      stLastH: Number(p.stLastH) || 0,
      stAvg7: Number(p.stAvg7) || 0,
      stAvg30: Number(p.stAvg30) || 0,
      stPeakDay30: Number(p.stPeakDay30) || 0,
      stMedian30: Number(p.stMedian30) || 0,
      stMed7: Number(p.stMed7) || 0,
      stEwma: Number(p.stEwma) || 0,
      stQ15: Number(p.stQ15) || 0,
      stQ25: Number(p.stQ25) || 0,
      stQ75: Number(p.stQ75) || 0,
      stQ85: Number(p.stQ85) || 0,
      stEffDays30: Number(p.stEffDays30) || 0,
      stSigmaDaily: Number(p.stSigmaDaily) || 0,
      stMadRatio30: Number(p.stMadRatio30) || 0,
      stReal: Number(p.stReal) || 0,
      stSales: Array.isArray(p.stSales) ? p.stSales : [],
      stMed: Number(p.stMed) || 0,
      stBuyOrd: Number(p.stBuyOrd) || 0,
      stAskLevels: p.stAskLevels || [],
      stSellOrd: Number(p.stSellOrd) || 0,
      stSellCnt: Number(p.stSellCnt) || 0,
      stBuyCnt: Number(p.stBuyCnt) || 0,
      isCustom: false
    });
  }

  return merged;
}

export class MarketService {
  constructor() {
    this.catalogRaw = null;
    this.priceMap = {};
    this.fxRates = { ...DEFAULT_FX_RATES };
    this.sourceMode = 'loading';
    this.sourceTimes = {};
    this.updatedAt = null;
    this.fxUpdatedAt = null;
    this.feeds = {};
    this.steamEvidence = {};
    this.steamLiveCache = new Map();
    this.syncGeneration = 0;
  }

  async loadInitial(customItems = []) {
    const [catalog, snapshot] = await Promise.all([
      fetchJsonSafe('/data/catalog.json', 15000),
      fetchJsonSafe('/data/market-snapshot.json', 15000)
    ]);

    this.catalogRaw = catalog;
    this.priceMap = snapshot.prices || {};
    applySteamHistorySeed(this.priceMap);
    this.fxRates = { ...DEFAULT_FX_RATES, ...(snapshot.fx || {}) };
    this.sourceMode = 'snapshot';
    this.updatedAt = snapshot.updatedAt || new Date().toISOString();
    this.fxUpdatedAt = snapshot.updatedAt || new Date().toISOString();

    return mergeCatalogAndPrices(this.catalogRaw.items, this.priceMap, customItems);
  }

  async syncLive(customItems = [], forceRefresh = false) {
    const generation = ++this.syncGeneration;
    const minuteBucket = Math.floor(Date.now() / 60000);
    const marketUrl = `/api/market?v=14${forceRefresh ? '&refresh=1' : ''}&_m=${minuteBucket}`;
    const [marketRes, fxRes] = await Promise.allSettled([
      fetchJsonSafe(marketUrl, 25000, { cache: 'no-store' }),
      this.fetchLiveFx()
    ]);

    let marketUpdated = false;
    const fresh = ts => ts > 0 && Date.now() - ts >= -180000 && Date.now() - ts < VERIFY_TTL_MS * 2;
    const payload = marketRes.status === 'fulfilled' ? marketRes.value : null;
    if (generation === this.syncGeneration && payload?.ok && fresh(Date.parse(payload.updatedAt))
      && payload.prices && Object.keys(payload.prices).length && payload.feeds?.steam) {
      const mergedPrices = Object.create(null);
      for (const [k, val] of Object.entries(payload.prices)) {
        if (!val || !(val.s > 0) || !(val.cf > 0 || val.yp > 0)) continue;
        const prev = this.priceMap[k];
        const next = { ...val };
        // Preserve only individual verified records, never a missing upstream price
        // or an old volume when the new observation is zero.
        if ((fresh(prev?.stVerifiedAt) || fresh(prev?.st24VerifiedAt)) && !val.stHist) {
          for (const field of VERIFIED_STEAM_FIELDS) if (prev[field] != null) next[field] = prev[field];
        }
        if (fresh(prev?.stAskVerifiedAt) && prev.stAskVerifiedAt > (val.stAskVerifiedAt || 0)) {
          for (const field of ['stAskVerifiedAt','stSellOrd','stAskLevels','stSellCnt']) next[field] = prev[field];
        }
        if (fresh(prev?.cfVerifiedAt) && prev.cfVerifiedAt > (val.cfVerifiedAt || 0)) {
          for (const field of ['cf24','cf7','cf30','cf90','cfPeakDay7','cfPeakDay30','cfAvg7','cfMed7','cfMed30','cfSigmaDaily','cfVerifiedAt']) {
            if (prev[field] != null) next[field] = prev[field];
          }
        }
        mergedPrices[k] = next;
      }
      if (Object.keys(mergedPrices).length) {
        this.priceMap = mergedPrices;
        this.sourceTimes = payload.sourceTimes || {};
        this.sourceMode = payload.mode || 'live-edge';
        this.updatedAt = payload.updatedAt;
        this.feeds = payload.feeds || {};
        this.steamEvidence = payload.steamEvidence || {};
        marketUpdated = true;
      }
    }
    if (generation === this.syncGeneration && !marketUpdated) {
      this.sourceMode = 'snapshot';
      this.feeds = {};
    }

    if (fxRes.status === 'fulfilled' && fxRes.value) {
      this.fxRates = { ...this.fxRates, ...fxRes.value.rates };
      this.fxUpdatedAt = fxRes.value.updatedAt;
    }

    return {
      marketUpdated,
      sourceMode: this.sourceMode,
      updatedAt: this.updatedAt,
      fxRates: { ...this.fxRates },
      items: mergeCatalogAndPrices(this.catalogRaw?.items || [], this.priceMap, customItems)
    };
  }

  /**
   * Fetches real-time Steam Market 24h Volume & Median + Steam Order-Book Histogram
   * (Highest Buy Order + Active Sell Wall!) AND CSFloat Sales History (in CSFLOAT mode only)
   * for up to 6 active desk / basket / top strategy items.
   */
  async verifySteamLive(names = [], liveItemsRef = null, marketplace = 'CSFLOAT', retry = false) {
    const mkt = marketplace === 'YOUPIN' ? 'YOUPIN' : 'CSFLOAT';
    const unique = Array.from(new Set(names.filter(Boolean))).slice(0, 6);
    const cacheKeyOf = (n) => `${mkt}:${n}`;
    const missing = unique.filter((n) => retry || (this.steamLiveCache.get(cacheKeyOf(n))?.expiresAt || 0) <= Date.now());
    if (missing.length > 0) {
      try {
        const params = [];
        for (const n of missing) {
          const refIt = Array.isArray(liveItemsRef) ? liveItemsRef.find((x) => x.n === n) : null;
          params.push(`name=${encodeURIComponent(n)}`);
          params.push(`nid=${Number(refIt?.nid) || 0}`);
        }
        const res = await fetchJsonSafe(`/api/steam-verify?v=14&mkt=${mkt}&${params.join('&')}`, 9000, { cache: 'no-store' });
        if (res?.ok && res.items) {
          for (const [k, v] of Object.entries(res.items)) {
            const fetchedAt = Date.parse(res.updatedAt);
            if (!missing.includes(k) || !v || !Number.isFinite(fetchedAt) || fetchedAt > Date.now() + 120000
              || fetchedAt < (this.steamLiveCache.get(cacheKeyOf(k))?.fetchedAt || 0)) continue;
            const ttl = v.histLive && (mkt === 'YOUPIN' || v.csfloat?.live) ? VERIFY_TTL_MS : VERIFY_RETRY_MS;
            this.steamLiveCache.set(cacheKeyOf(k), { record: v, fetchedAt, expiresAt: fetchedAt + ttl });
          }
        }
      } catch {
        // Silent fallback
      }
    }
    const out = {};
    for (const n of unique) {
      const entry = this.steamLiveCache.get(cacheKeyOf(n));
      const rec = entry?.expiresAt > Date.now() ? entry.record : null;
      if (rec) {
        out[n] = rec;
        const it = Array.isArray(liveItemsRef) ? liveItemsRef.find((x) => x.n === n) : null;
        if (rec.live) {
          const prevRef = it || this.priceMap[n] || {};
          const nowSec = Math.floor(Date.now() / 1000);
          const prevTape24 = Array.isArray(prevRef.stSales)
            ? prevRef.stSales.reduce((acc, r) => acc + (Number(r?.t) >= nowSec - 86400 ? Math.max(1, Number(r?.q) || 1) : 0), 0)
            : 0;
          const hasValidHist =
            rec.histLive && rec.historyScope === 'exact-usd' &&
            (Number(rec.sold30d) > 0 || (Array.isArray(rec.recentSales) && rec.recentSales.length > 0));
          const liveVol24 = Number(rec.volume24h);
          const canApply24 =
            hasValidHist ||
            (Boolean(rec.sold24hChecked) &&
              Number.isFinite(liveVol24) &&
              (liveVol24 > 0 || prevTape24 === 0));
          const liveAsk = Number(rec.steamSellOrderUsd) || Number(rec.lowestUsd) || 0;
          const patch = {
            ...(canApply24
              ? { st24: Math.max(0, Math.round(liveVol24), hasValidHist ? 0 : prevTape24), st24Checked: true, st24VerifiedAt: entry.fetchedAt }
              : {}),
            ...(hasValidHist
              ? {
                stHist: true,
                stHistoryScope: rec.historyScope,
                stHistoryVerifiedAt: rec.historyVerifiedAt || entry.fetchedAt,
                stPeakDay7: rec.peakDay7 || 0,
                stVerifiedAt: entry.fetchedAt,
                st7: Math.max(Number(rec.sold7d) || 0, Number(rec.volume24h) || 0),
                st30: Math.max(Number(rec.sold30d) || 0, Number(rec.sold7d) || 0),
                stLast: Number(rec.lastSaleUsd) || 0,
                stLastH: Number(rec.lastSaleAgeH) || 0,
                stAvg7: Number(rec.avg7Usd) || 0,
                stAvg30: Number(rec.avg30Usd) || 0,
                stPeakDay30: Number(rec.peakDay30) || 0,
                stMedian30: Number(rec.median30Usd) || 0,
                stReal: Number(rec.realisticSellUsd) || 0,
                stSales: Array.isArray(rec.recentSales) ? rec.recentSales : []
              }
              : {}),
            ...(rec.medianUsd > 0 ? { stMed: rec.medianUsd } : {}),
            ...(rec.steamBuyOrderUsd > 0 ? { stBuyOrd: rec.steamBuyOrderUsd } : {}),
            ...(liveAsk > 0
              ? { s: liveAsk, stSellOrd: liveAsk, stVerifiedAt: entry.fetchedAt, stAskVerifiedAt: Math.max(entry.fetchedAt, rec.askVerifiedAt || 0) }
              : {}),
            ...(liveAsk > 0 ? { stAskLevels: rec.askLevels || [], stSellCnt: rec.steamSellCount || 1 } : {}),
            ...(rec.steamBuyCount > 0 ? { stBuyCnt: rec.steamBuyCount } : {})
          };
          // Never let cached realistic clearing price exceed a newly-dropped live Steam lowest ask!
          if (!hasValidHist && liveAsk > 0 && Number(prevRef.stReal) > liveAsk) {
            patch.stReal = Math.round(liveAsk * 100) / 100;
          }
          // When live 24h sales exceed snapshot 7d/30d, keep 7d/30d monotonic!
          if (!hasValidHist && canApply24 && prevRef.stHist) {
            if (patch.st24 > (Number(prevRef.st7) || 0)) patch.st7 = patch.st24;
            if ((patch.st7 || Number(prevRef.st7) || 0) > (Number(prevRef.st30) || 0)) {
              patch.st30 = patch.st7 || Number(prevRef.st7) || 0;
            }
          }
          if (this.priceMap[n] && !(this.priceMap[n].stVerifiedAt > entry.fetchedAt)) Object.assign(this.priceMap[n], patch);
          if (it && !(it.stVerifiedAt > entry.fetchedAt)) Object.assign(it, patch);
        }
        // Hydrate live CSFloat sales ONLY when CSFloat data was requested & returned
        if (mkt === 'CSFLOAT' && rec.csfloat?.live) {
          const cashHistory = {
            cf24: rec.csfloat.sold24h,
            cfPeakDay7: rec.csfloat.peakDay7 || 0,
            cfPeakDay30: rec.csfloat.peakDay30 || 0,
            cf7: rec.csfloat.sold7d,
            cf30: rec.csfloat.sold30d,
            cfAvg7: rec.csfloat.avg7Usd,
            cfVerifiedAt: entry.fetchedAt
          };
          if (this.priceMap[n]) Object.assign(this.priceMap[n], cashHistory);
          if (it) Object.assign(it, cashHistory);
        }
      }
    }
    return out;
  }

  async fetchLiveFx() {
    try {
      const apiFx = await fetchJsonSafe('/api/fx', 8000);
      if (apiFx?.ok && apiFx.rates) {
        return { rates: apiFx.rates, updatedAt: apiFx.updatedAt };
      }
    } catch {
      // Fallback to direct CORS-enabled open.er-api.com
    }
    const direct = await fetchJsonSafe('https://open.er-api.com/v6/latest/USD', 8000);
    if (direct?.rates) {
      return {
        rates: {
          USD: 1,
          TRY: Number(direct.rates.TRY) || DEFAULT_FX_RATES.TRY,
          CNY: Number(direct.rates.CNY) || DEFAULT_FX_RATES.CNY,
          EUR: Number(direct.rates.EUR) || DEFAULT_FX_RATES.EUR
        },
        updatedAt: direct.time_last_update_utc || new Date().toISOString()
      };
    }
    return null;
  }

  async lookupLiveItems(query) {
    const q = String(query || '').trim();
    if (q.length < 2) return [];
    try {
      const res = await fetchJsonSafe(`/api/item-lookup?q=${encodeURIComponent(q)}`, 8000);
      if (res?.ok && Array.isArray(res.items)) return res.items;
    } catch {
      // Silent fallback
    }
    return [];
  }

  rebuildWithCustomItems(customItems) {
    return mergeCatalogAndPrices(this.catalogRaw?.items || [], this.priceMap, customItems);
  }
}
