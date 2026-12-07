import { applySteamHistorySeed } from '../core/steam-history-seed.js';
/**
 * SPREAD (spread.haking.tr) — 3-Tier Live Market Data + Steam 24h Verification Service
 */

import { DEFAULT_FX_RATES } from '../core/config.js';

const VERIFY_TTL_MS = 15 * 60 * 1000;
const VERIFY_RETRY_MS = 60 * 1000;
const VERIFIED_STEAM_FIELDS = [
  'st24', 'st24Checked', 'stHist', 'st7', 'st30', 'stLast', 'stLastH',
  'stAvg7', 'stAvg30', 'stPeakDay30', 'stMedian30', 'stReal', 'stSales', 'stMed', 'stBuyOrd',
  'stHistoryScope', 'stSellOrd', 'stSellCnt', 'stBuyCnt', 'stVerifiedAt', 'stAskVerifiedAt'
];

async function fetchJsonSafe(url, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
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
      cfAvg7: Number(p.cfAvg7) || 0,
      cfVerifiedAt: Number(p.cfVerifiedAt) || 0,
      st24: Number(p.st24) || 0,
      st24Checked: Boolean(p.st24Checked),
      stHist: Boolean(p.stHist),
      stHistoryScope: p.stHistoryScope || null,
      stVerifiedAt: Number(p.stVerifiedAt) || 0,
      stAskVerifiedAt: Number(p.stAskVerifiedAt) || 0,
      st7: Number(p.st7) || 0,
      st30: Number(p.st30) || 0,
      stLast: Number(p.stLast) || 0,
      stLastH: Number(p.stLastH) || 0,
      stAvg7: Number(p.stAvg7) || 0,
      stAvg30: Number(p.stAvg30) || 0,
      stPeakDay30: Number(p.stPeakDay30) || 0,
      stMedian30: Number(p.stMedian30) || 0,
      stReal: Number(p.stReal) || 0,
      stSales: Array.isArray(p.stSales) ? p.stSales : [],
      stMed: Number(p.stMed) || 0,
      stBuyOrd: Number(p.stBuyOrd) || 0,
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
    this.updatedAt = null;
    this.fxUpdatedAt = null;
    this.feeds = {};
    this.steamLiveCache = new Map();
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
    const [marketRes, fxRes] = await Promise.allSettled([
      fetchJsonSafe(`/api/market${forceRefresh ? '?refresh=1' : ''}`, 18000),
      this.fetchLiveFx()
    ]);

    let marketUpdated = false;
    if (marketRes.status === 'fulfilled' && marketRes.value?.ok && marketRes.value?.prices) {
      const incoming = marketRes.value.prices;
      const mergedPrices = { ...this.priceMap };
      for (const [k, val] of Object.entries(incoming)) {
        const prev = mergedPrices[k] || {};
        mergedPrices[k] = {
          ...prev,
          ...val,
          ...(prev.stVerifiedAt > 0 && Date.now() - prev.stVerifiedAt < VERIFY_TTL_MS
            ? Object.fromEntries(VERIFIED_STEAM_FIELDS.map((field) => [field, prev[field]]))
            : {}),
          sEst: val.sEst ?? (val.s > 0 ? 0 : prev.sEst) ?? 0,
          b: val.b || prev.b || 0,
          bo: val.bo || prev.bo || 0,
          v24: val.v24 || prev.v24 || 0,
          v7: val.v7 || prev.v7 || 0,
          v30: val.v30 || prev.v30 || 0,
          vm: val.vm || prev.vm || 0,
          mv: val.mv || prev.mv || 0
        };
      }
      this.priceMap = mergedPrices;
      this.sourceMode = marketRes.value.mode || 'live-edge';
      this.updatedAt = marketRes.value.updatedAt || new Date().toISOString();
      this.feeds = marketRes.value.feeds || {};
      marketUpdated = true;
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
  async verifySteamLive(names = [], liveItemsRef = null, marketplace = 'CSFLOAT') {
    const mkt = marketplace === 'YOUPIN' ? 'YOUPIN' : 'CSFLOAT';
    const unique = Array.from(new Set(names.filter(Boolean))).slice(0, 6);
    const cacheKeyOf = (n) => `${mkt}:${n}`;
    const missing = unique.filter((n) => (this.steamLiveCache.get(cacheKeyOf(n))?.expiresAt || 0) <= Date.now());
    if (missing.length > 0) {
      try {
        const params = [];
        for (const n of missing) {
          const refIt = Array.isArray(liveItemsRef) ? liveItemsRef.find((x) => x.n === n) : null;
          params.push(`name=${encodeURIComponent(n)}`);
          params.push(`nid=${Number(refIt?.nid) || 0}`);
        }
        const res = await fetchJsonSafe(`/api/steam-verify?v=9&mkt=${mkt}&${params.join('&')}`, 9000);
        if (res?.ok && res.items) {
          for (const [k, v] of Object.entries(res.items)) {
            const fetchedAt = Date.parse(res.updatedAt) || Date.now();
            const ttl = v.live || v.csfloat?.live ? VERIFY_TTL_MS : VERIFY_RETRY_MS;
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
              ? { st24: Math.max(0, Math.round(liveVol24), hasValidHist ? 0 : prevTape24), st24Checked: true }
              : {}),
            ...(hasValidHist
              ? {
                stHist: true,
                stHistoryScope: rec.historyScope,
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
              ? { stSellOrd: liveAsk, stVerifiedAt: entry.fetchedAt, stAskVerifiedAt: entry.fetchedAt }
              : {}),
            ...(rec.steamSellCount > 0 ? { stSellCnt: rec.steamSellCount } : {}),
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
          if (this.priceMap[n]) Object.assign(this.priceMap[n], patch);
          if (it) Object.assign(it, patch);
        }
        // Hydrate live CSFloat sales ONLY when CSFloat data was requested & returned
        if (mkt === 'CSFLOAT' && rec.csfloat?.live) {
          const cashHistory = {
            cf24: rec.csfloat.sold24h,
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
