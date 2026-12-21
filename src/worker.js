import { cashFields, readCollector, collectMarkets } from './collector.js';
import { readSkinport, historyUrl, validateVolume } from './volume.js';
import { BRAND, PATH_TO_TAB, ROUTES } from '../public/js/core/config.js';
import { DICT } from '../public/js/core/i18n.js';
import { calcRealisticSteamSell, steamRecord, steamFields } from './steam-history.js';
import { readProviderHealth, readWalkForwardReport } from './d1-store.js';
import { runV14StrategySuite } from '../public/js/core/strategy-profiles.js';
/**
 * SPREAD (spread.haking.tr) — Cloudflare Worker + Static Assets Entry Point
 *
 * Routes:
 *   GET /api/market        -> Live CSFloat + Steam + Youpin898 + Market.CSGO volume (1m Edge cache)
 *   GET /api/steam-verify  -> Live Steam Market 24h sold volume & median price for active desk items (15m cache)
 *   GET /api/fx            -> Live USD / TRY / CNY / EUR exchange rates (1h Edge cache)
 *   *                      -> Cloudflare Static Assets binding (env.ASSETS)
 */

const MARKET_CACHE_TTL = 60;
const STEAM_CACHE_TTL = 180;  // 3 minutes for live active Steam listing freshness
const FX_CACHE_TTL = 3600;    // 1 hour

const UPSTREAM = {
  waxpeer: 'https://api.waxpeer.com/v1/prices',
  csfloatLive: 'https://csfloat.com/api/v1/listings/price-list',
  csfloatOrders: 'https://prices.csgotrader.app/latest/csfloat.json',
  buff163: 'https://prices.csgotrader.app/latest/buff163.json',
  steam: 'https://prices.csgotrader.app/latest/steam.json',
  youpin: 'https://prices.csgotrader.app/latest/youpin898.json',
  marketCsgo: 'https://market.csgo.com/api/v2/prices/USD.json',
  fx: 'https://open.er-api.com/v6/latest/USD'
};

function round2(n) {
  return Math.round(n * 100) / 100;
}

function parseSteamNumber(str) {
  if (!str || typeof str !== 'string') return 0;
  const cleaned = str.replace(/[^0-9.,]/g, '').replace(/,/g, '');
  const v = parseFloat(cleaned);
  return Number.isFinite(v) ? v : 0;
}

const count = (value) => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 0;
const price = (value) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0;

async function loadHistory(times) {
  try {
    const payload = await fetchJsonWithTimeout(
      'https://raw.githubusercontent.com/HaKING06/SPREAD/market-volume/volume.json', 5500);
    const rows = validateVolume(payload);
    times.skinport = new Date(payload.observed).toISOString();
    return rows;
  } catch {
    return fetchJsonWithTimeout(historyUrl, 9500, 'skinport', times);
  }
}

async function fetchJsonWithTimeout(url, timeoutMs = 12000, source = null, sourceTimes = null) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'SpreadTerminal-Worker/1.2 (+https://spread.haking.tr)',
        ...(source === 'skinport' ? { 'Accept-Encoding': 'br' } : {})
      }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (!sourceTimes) return await res.json();
    const now = Date.now();
    const modified = Date.parse(res.headers.get('last-modified'));
    const observed = Math.min(now, modified || now - count(res.headers.get('age')) * 1000);
    const maxHours = source === 'csfloatLive' ? 1 : source === 'skinport' ? 6 : 36;
    if (now - observed > maxHours * 3600000) throw new Error('Stale feed');
    const result = source === 'skinport' ? await readSkinport(res) : await res.json();
    sourceTimes[source] = new Date(observed).toISOString();
    return result;
  } finally {
    clearTimeout(id);
  }
}

const PHASE_SUFFIX_RE = /\s+-\s+(Phase [1-4]|Ruby|Sapphire|Black Pearl|Emerald)$/i;
const GEM_PHASE_SET = new Set(['Ruby', 'Sapphire', 'Emerald', 'Black Pearl']);

function stripPhaseSuffix(name) {
  return String(name || '').replace(PHASE_SUFFIX_RE, '').trim();
}

function expandSearchTokens(normQ) {
  const out = [];
  for (const tok of normQ.split(' ').filter(Boolean).slice(0, 8)) {
    if (tok === 'fn') out.push('factory');
    else if (tok === 'mw') out.push('minimal');
    else if (tok === 'ft') out.push('field');
    else if (tok === 'ww') out.push('well');
    else if (tok === 'bs') out.push('battle');
    else if (tok === 'p1') out.push('phase', '1');
    else if (tok === 'p2') out.push('phase', '2');
    else if (tok === 'p3') out.push('phase', '3');
    else if (tok === 'p4') out.push('phase', '4');
    else if (tok === 'bp') out.push('black', 'pearl');
    else if (tok === 'sap' || tok === 'saphire') out.push('sapphire');
    else if (tok === 'em') out.push('emerald');
    else if (tok === 'rub') out.push('ruby');
    else out.push(tok);
  }
  return out;
}

let inFlightMarketPromise = null;

async function readEvidence(env) {
  const [steam, cfFeed, state] = await Promise.all([
    readSteamFeed(),
    readCsfloatFeed(),
    readCollector(env).catch(() => ({}))
  ]);
  for (const [name, row] of Object.entries(state.steam || {})) {
    if (row.observed > (steam[name]?.observed || 0)) steam[name] = row;
  }
  const cash = { ...cfFeed };
  for (const [name, row] of Object.entries(state.cash || {})) {
    if (row.at > (cash[name]?.at || 0)) cash[name] = row;
  }
  return { steam, cash, stats: state.stats || {} };
}

async function readSteamFeed() {
  try {
    const data = await fetchJsonWithTimeout('https://raw.githubusercontent.com/HaKING06/SPREAD/steam-data/steam.json', 4500);
    return data && typeof data === 'object' ? data : {};
  } catch { return {}; }
}

async function readCsfloatFeed() {
  try {
    const data = await fetchJsonWithTimeout('https://raw.githubusercontent.com/HaKING06/SPREAD/csfloat-data/csfloat.json', 4500);
    return data && typeof data === 'object' ? data : {};
  } catch { return {}; }
}

async function handleApiMarket(request, env, ctx) {
  const url = new URL(request.url);
  const forceRefresh = url.searchParams.get('refresh') === '1';
  const cache = ctx.cache || caches.default;
  const cacheKey = new Request(url.origin + '/api/market?v=14', { method: 'GET' });

  if (!forceRefresh) {
    try {
      const cached = await cache.match(cacheKey);
      if (cached) {
        const headers = new Headers(cached.headers);
        headers.set('X-Spread-Cache', 'HIT');
        return new Response(cached.body, { status: cached.status, headers });
      }
    } catch {
      // Ignore cache errors on workers.dev preview
    }
  }

  try {
    const catalogReq = new Request(url.origin + '/data/catalog.json');

    const sourceTimes = {};
    const fetchFeed = (name, source = name) => fetchJsonWithTimeout(UPSTREAM[name], 12000, source, sourceTimes);
    const [catalogRes, cfLiveRes, cfOrdRes, buffRes, steamRes, ypRes, mcsRes, spRes, historyRes, waxRes] = await Promise.allSettled([
      env.ASSETS.fetch(catalogReq),
      fetchFeed('csfloatLive'),
      fetchFeed('csfloatOrders'),
      fetchFeed('buff163'),
      fetchFeed('steam'),
      fetchFeed('youpin'),
      fetchFeed('marketCsgo', 'marketVol'),
      loadHistory(sourceTimes), readEvidence(env), fetchJsonWithTimeout(UPSTREAM.waxpeer,4500,"waxpeer",sourceTimes)
    ]);

    if (catalogRes.status !== 'fulfilled' || !catalogRes.value.ok) {
      return Response.json({ ok: false, error: 'Catalog asset unavailable' }, { status: 500 });
    }

    const catalog = await catalogRes.value.json();
    const skinport = spRes.status === 'fulfilled' ? spRes.value : new Map();
    const cfLiveArr = cfLiveRes.status === 'fulfilled' && Array.isArray(cfLiveRes.value) ? cfLiveRes.value : [];
    const cfOrdObj = cfOrdRes.status === 'fulfilled' && cfOrdRes.value ? cfOrdRes.value : {};
    const buffObj = buffRes.status === 'fulfilled' && buffRes.value ? buffRes.value : {};
    const steamObj = steamRes.status === 'fulfilled' && steamRes.value ? steamRes.value : {};
    const ypObj = ypRes.status === 'fulfilled' && ypRes.value ? ypRes.value : {};
    const mcsItems = mcsRes.status === 'fulfilled' && Array.isArray(mcsRes.value?.items) ? mcsRes.value.items : [];

    const cfLiveMap = new Map();
    for (const row of cfLiveArr) {
      if (row && typeof row.market_hash_name === 'string' && count(row.min_price) && count(row.quantity)) {
        cfLiveMap.set(row.market_hash_name, {
          minUsd: row.min_price / 100,
          qty: count(row.quantity)
        });
      }
    }

    const mcsMap = new Map();
    for (const row of mcsItems) {
      if (row && typeof row.market_hash_name === 'string') {
        mcsMap.set(row.market_hash_name, count(row.volume));
      }
    }

    const ref = new Map();
    if (waxRes.value?.success && Array.isArray(waxRes.value.items)) {
      for (const row of waxRes.value.items)
        if (row?.name && Number.isSafeInteger(row.steam_price) && row.steam_price>0)
          ref.set(row.name,row.steam_price/1000);
    }
    const histories = historyRes.value?.steam || {};
    const cashGraph = historyRes.value?.cash || {};
    let historyCount = 0, askCount = 0, recentAskCount = 0, dailyHistoryCount = 0, csfloatHistoryCount = 0;
    const prices = {};
    let liveCount = 0;
    let steamCount = 0;
    let youpinCount = 0;
    let cfOrderCount = 0;
    let buffCount = 0;
    let volumeCount = 0;

    for (const item of catalog.items || []) {
      const key = item.n;
      const baseMhn = item.mhn || item.n;
      const ph = item.ph || '';
      const volume = skinport.get(key);
      const st = steamObj[baseMhn];
      const st24 = price(st?.last_24h);
      const st7 = price(st?.last_7d);
      const st30 = price(st?.last_30d);
      const st90 = price(st?.last_90d);
      const steamUsd = st24 > 0 ? st24 : st7 > 0 ? st7 : st30;

      const cfLive = cfLiveMap.get(baseMhn);
      const cfOrd = cfOrdObj[baseMhn];
      const ypNode = ypObj[baseMhn];
      const bObj = buffObj[baseMhn];

      const quote = (node, side) => price(ph ? node?.[side]?.doppler?.[ph] : node?.[side]?.price);
      const cfPrice = ph ? quote(cfOrd, 'starting_at') : cfLive?.minUsd || quote(cfOrd, 'starting_at') || price(cfOrd?.price);
      // Phase-independent supply cannot be offered as executable phase depth.
      const cfQty = ph ? 0 : cfLive?.qty || 0;
      const cfBuyOrder = quote(cfOrd, 'highest_order');
      const ypPrice = quote(ypNode, 'starting_at') || (!ph ? price(ypNode) : 0);
      const ypBuyOrder = quote(ypNode, 'highest_order');
      const bPrice = quote(bObj, 'starting_at');
      const bOrder = quote(bObj, 'highest_order');
      const mv = ph ? 0 : mcsMap.get(baseMhn) || 0;
      const effSteamUsd = steamUsd;

      if (effSteamUsd > 0 && (cfPrice > 0 || ypPrice > 0)) {
        liveCount += 1;
        steamCount++;
        if (ypPrice) youpinCount++;
        if (cfBuyOrder) cfOrderCount++;
        if (bPrice) buffCount++;
        if (skinport.has(key)) volumeCount++;
        const verified = ph ? {} : steamFields(histories[key]);
        const cashEv = ph ? {} : cashFields(cashGraph[key]);
        if (verified.stHist) historyCount++;
        if (verified.stDailyHist) dailyHistoryCount++;
        if (verified.stAskVerifiedAt) askCount++;
        if (verified.stRecentAskAt) recentAskCount++;
        if (cashEv.cfVerifiedAt) csfloatHistoryCount++;
        prices[key] = {
          ...verified,
          waxSteam: ph ? 0 : ref.get(baseMhn) || 0,
          ...cashEv,
          s: round2(effSteamUsd),
          s7: round2(st7 || effSteamUsd),
          s30: round2(st30 || effSteamUsd),
          s90: round2(st90 || effSteamUsd),
          steamWindowDays: st24 ? 1 : st7 ? 7 : 30,
          cfQuoteSource: cfQty ? 'csfloat' : cfPrice ? 'reference' : 'none',
          ypQuoteSource: ypPrice ? 'reference' : 'none',
          volumeSource: volume ? 'skinport' : 'none',
          cf: cfPrice > 0 ? round2(cfPrice) : 0,
          cfo: cfBuyOrder > 0 ? round2(cfBuyOrder) : 0,
          q: cfQty,
          yp: ypPrice > 0 ? round2(ypPrice) : 0,
          ypo: ypBuyOrder > 0 ? round2(ypBuyOrder) : 0,
          b: bPrice > 0 ? round2(bPrice) : 0,
          bo: bOrder > 0 ? round2(bOrder) : 0,
          v24: count(volume?.v24),
          v7: count(volume?.v7),
          v30: count(volume?.v30),
          vm: price(volume?.vm),
          mv
        };
      }
    }
    if (!liveCount) return Response.json({ ok: false, error: 'No matching live prices' }, { status: 503 });
    const payload = {
      ok: true,
      version: '14.0.0',
      mode: 'live-edge',
      steamEvidence: {
        historyCount,
        dailyHistoryCount,
        askCount,
        recentAskCount,
        csfloatHistoryCount
      },
      waxReferences: ref.size,
      updatedAt: new Date().toISOString(),
      sourceTimes,
      ...(!volumeCount && { volumeStatus: spRes.status === 'fulfilled' ? 'empty'
        : /^(HTTP [0-9]{3}|Stale feed|Unexpected sales history format)$/.test(spRes.reason?.message)
          ? spRes.reason.message : spRes.reason instanceof SyntaxError ? 'decode' : 'unavailable' }),
      feeds: {
        csfloatLive: cfLiveMap.size > 0,
        csfloatOrders: cfOrderCount > 0,
        buff163: buffCount > 0,
        steam: steamCount > 0,
        youpin: youpinCount > 0,
        marketVol: mcsMap.size > 0,
        skinport: volumeCount > 0
      },
      count: liveCount,
      prices
    };

    const response = new Response(JSON.stringify(payload), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': `public, max-age=0, must-revalidate, s-maxage=${MARKET_CACHE_TTL}, stale-while-revalidate=120`,
        'X-Spread-Cache': 'MISS',
        'X-Content-Type-Options': 'nosniff'
      }
    });

    try {
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
    } catch {
      // Ignore
    }
    return response;
  } catch (err) {
    return Response.json(
      { ok: false, error: 'Upstream market sync failed', detail: String(err?.message || err) },
      { status: 502 }
    );
  }
}

/**
 * Live On-Demand Dual Sales Volume Verifier:
 *   1. Real CSFloat Sales History (csfloat.com/api/v1/history/{name}/graph -> rolling 24h, 7d, 30d, 7d avg)
 *   2. Real Steam Community Market 24h Volume & Median Price (priceoverview)
 * Accepts up to 6 item names via ?names=Name1|Name2|... (15m Edge cache)
 */
export function parseCsfloatGraph(arr, now = Date.now()) {
  if (!Array.isArray(arr) || !arr.length) return null;
  const dayMs = 86400000;
  const days = new Map();
  let sold7d = 0, sold30d = 0, peakDay7 = 0, peakDay30 = 0, priced = 0, weighted = 0;
  for (const row of arr) {
    const day = Date.parse(row?.day);
    if (!Number.isFinite(day) || day > now || !Number.isSafeInteger(row.count) || row.count < 0) continue;
    const age = Math.floor(now / dayMs) - Math.floor(day / dayMs);
    if (days.has(age)) continue;
    days.set(age, row.count);
    if (age >= 30) continue;
    sold30d += row.count;
    peakDay30 = Math.max(peakDay30, row.count);
    if (age >= 7) continue;
    sold7d += row.count;
    peakDay7 = Math.max(peakDay7, row.count);
    if (price(row.avg_price)) {
      priced += row.count;
      weighted += row.count * row.avg_price;
    }
  }
  if (!days.size) return null;
  const sold24h = (days.get(0) || 0) + Math.round((days.get(1) || 0) * (1 - now % dayMs / dayMs));
  return { live: true, sold24h, sold7d, sold30d, peakDay7, peakDay30, avg7Usd: priced ? round2(weighted / priced / 100) : 0 };
}

export function parseCsfloatGraphDetailed(arr, now = Date.now()) {
  const base = parseCsfloatGraph(arr, now);
  if (!base) return null;
  const dayMs = 86400000;
  const seen = new Set();
  const prices7 = [];
  const prices30 = [];
  const dailySeries = [];
  let sold90d = 0;

  for (const row of arr) {
    const day = Date.parse(row?.day);
    if (!Number.isFinite(day) || day > now || !Number.isSafeInteger(row.count) || row.count < 0) continue;
    const age = Math.floor(now / dayMs) - Math.floor(day / dayMs);
    if (seen.has(age)) continue;
    seen.add(age);
    if (age < 90) sold90d += row.count;
    const usd = price(row.avg_price) ? row.avg_price / 100 : 0;
    if (age < 30 && usd > 0 && row.count > 0) {
      prices30.push({ p: usd, w: row.count });
      dailySeries.push({ age, p: usd });
      if (age < 7) prices7.push({ p: usd, w: row.count });
    }
  }

  const wMed = (list) => {
    if (!list.length) return 0;
    const sorted = [...list].sort((a, b) => a.p - b.p);
    const total = sorted.reduce((s, r) => s + r.w, 0);
    let acc = 0;
    for (const r of sorted) {
      acc += r.w;
      if (acc >= total * 0.5) return round2(r.p);
    }
    return round2(sorted[sorted.length - 1].p);
  };

  dailySeries.sort((a, b) => b.age - a.age);
  const rets = [];
  for (let i = 1; i < dailySeries.length; i++) {
    const prev = dailySeries[i - 1].p;
    const curr = dailySeries[i].p;
    if (prev > 0 && curr > 0) {
      const r = Math.log(curr / prev);
      if (Math.abs(r) < 0.6) rets.push(r);
    }
  }
  let sigmaDailyPct = 0;
  if (rets.length >= 4) {
    const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
    const variance = rets.reduce((s, r) => s + (r - mean) ** 2, 0) / (rets.length - 1);
    sigmaDailyPct = Math.round(Math.sqrt(variance) * 10000) / 100;
  }

  return {
    ...base,
    sold90d,
    med7Usd: wMed(prices7),
    med30Usd: wMed(prices30),
    sigmaDailyPct
  };
}

function parseSteamSummaryCount(htmlStr) {
  if (!htmlStr || typeof htmlStr !== 'string') return 0;
  const m = htmlStr.match(/>([0-9,]+)</);
  if (!m) return 0;
  const v = parseInt(m[1].replace(/,/g, ''), 10);
  return Number.isFinite(v) ? v : 0;
}

  async function fetchTextWithTimeout(url, timeoutMs = 7000) {
    const controller = new AbortController();
    const id = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
          Cookie: 'Steam_Language=english; timezoneOffset=0,0'
        }
      });
      // Steam can return a valid hydrated sales series alongside an HTTP 500.
      // Only extract exact USD history from the body and ignore other errors.
      if (!res.ok && res.status !== 500) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } finally {
      clearTimeout(id);
    }
  }

  async function handleSteamVerify(request, ctx, env) {
    const url = new URL(request.url);
    // IMPORTANT: CS2 skin names contain "|" (e.g. "AK-47 | Redline (FT)"), so use repeated ?name= & ?nid= params!
    const multiNames = url.searchParams.getAll('name');
    const multiNids = url.searchParams.getAll('nid');
    const legacyNames = (url.searchParams.get('names') || '')
      .split(';;')
      .map((s) => s.trim())
      .filter(Boolean);

    const nidMap = new Map();
    multiNames.forEach((n, idx) => {
      const clean = n.trim();
      const nid = parseInt(multiNids[idx] || '0', 10);
      if (clean && Number.isFinite(nid) && nid > 0) nidMap.set(clean, nid);
    });

    const rawNames = Array.from(new Set([...multiNames, ...legacyNames].map((s) => s.trim())))
      .filter((s) => s.length > 0 && s.length <= 130)
      .slice(0, 6);

    if (rawNames.length === 0) {
      return Response.json({ ok: false, error: 'name param required' }, { status: 400 });
    }

    const mkt = (url.searchParams.get('mkt') || 'CSFLOAT').toUpperCase() === 'YOUPIN' ? 'YOUPIN' : 'CSFLOAT';
    const cache = ctx.cache || caches.default;
    const cacheSig = rawNames.map((n) => `${n}:${nidMap.get(n) || 0}`).join(';;');
      const cacheKey = new Request(url.origin + `/api/steam-verify?v=12&mkt=${mkt}&k=` + encodeURIComponent(cacheSig), {
        method: 'GET'
      });

      try {
        const cached = await cache.match(cacheKey);
        if(cached) return cached;
      } catch {
        // Ignore
      }

    const {steam:saved,stats} = await readEvidence(env);
    const steamPaused = stats.steam?.retryAt > Date.now();
    const cashPaused = stats.cash?.retryAt > Date.now();
    const results = {};
      await Promise.allSettled(
        rawNames.map(async (name) => {
          const baseQueryName = stripPhaseSuffix(name);
          const enc = encodeURIComponent(baseQueryName);
          const nid = nidMap.get(name) || 0;
          const fallback = saved[name];
          const cached = steamFields(fallback);
          const askFresh3m = Boolean(cached.stSellOrd && cached.stAskVerifiedAt && Date.now() - cached.stAskVerifiedAt < 180000);
          // Always refresh live Steam active lowest listing (priceoverview) unless verified <3m ago!
          const stPoTask = steamPaused || askFresh3m ? Promise.resolve(null) : fetchJsonWithTimeout(
            `https://steamcommunity.com/market/priceoverview/?appid=730&currency=1&market_hash_name=${enc}`,
            4500
          );
          const stHistTask = Promise.resolve(null);
          const stSalesTask = steamPaused || cached.stHist ? Promise.resolve(null) : fetchTextWithTimeout(`https://steamcommunity.com/market/listings/730/${enc}`, 7000);
          const cfTask =
            !cashPaused && mkt === 'CSFLOAT' && baseQueryName === name
              ? fetchJsonWithTimeout(`https://csfloat.com/api/v1/history/${enc}/graph`, 5000)
              : Promise.resolve(null);

          const [stRes, histRes, salesRes, cfRes] = await Promise.allSettled([stPoTask, stHistTask, stSalesTask, cfTask]);

          const entry = {
            live: false,
            sold24hChecked: false,
            histLive: false,
            medianUsd: 0,
            lowestUsd: 0,
            steamBuyOrderUsd: 0,
            steamSellOrderUsd: 0,
            steamBuyCount: 0,
            steamSellCount: 0,
            csfloat: null
          };
          if (stRes?.status === 'fulfilled' && stRes.value?.success) {
            entry.live = true;
            const rawVol = stRes.value.volume;
            const hasExplicitVol = rawVol !== undefined && rawVol !== null && String(rawVol).trim() !== '';
            const medUsd = round2(parseSteamNumber(stRes.value.median_price));
            const lowUsd = round2(parseSteamNumber(stRes.value.lowest_price));
            if (medUsd > 0) entry.medianUsd = medUsd;
            if (lowUsd > 0) {
              entry.lowestUsd = lowUsd;
              entry.steamSellOrderUsd = lowUsd;
              entry.askVerifiedAt = Date.now();
            }
            if (hasExplicitVol) {
              entry.sold24hChecked = true;
              entry.volume24h = Math.round(parseSteamNumber(rawVol));
            } else if (medUsd <= 0 && lowUsd > 0) {
              entry.sold24hChecked = true;
              entry.volume24h = 0;
            }
          }
          if (histRes?.status === 'fulfilled' && histRes.value?.success === 1) {
            const h = histRes.value;
            const bo = Number(h.highest_buy_order) || 0;
            const so = Number(h.lowest_sell_order) || 0;
            if (bo > 0) entry.steamBuyOrderUsd = round2(bo / 100);
            if (so > 0) entry.steamSellOrderUsd = round2(so / 100);
            entry.steamBuyCount = parseSteamSummaryCount(h.buy_order_summary);
            entry.steamSellCount = so > 0 ? 1 : 0;
            if (so > 0 && Math.round(Number(h.sell_order_graph?.[0]?.[0])*100) === so)
              entry.steamSellCount = Math.max(1, count(h.sell_order_graph[0][1]));
            entry.live = true;
          }
          if (baseQueryName === name) {
            const page = salesRes.status === 'fulfilled' && salesRes.value ? steamRecord(salesRes.value,name) : null;
            const parsedHist = page?.history || (cached.stHist ? fallback.history : null);
            entry.steamPageStatus = salesRes.status === 'rejected'
              ? (/^HTTP [0-9]{3}$/.test(salesRes.reason?.message) ? salesRes.reason.message : 'unavailable')
              : cached.stHist ? 'collected' : page?.history ? 'exact' : 'no-exact-usd';
            if (page?.ask) {
              entry.live = true;
              // Prefer real-time priceoverview lowest_price if fresher/lower, else listings page ask
              entry.steamSellOrderUsd = entry.lowestUsd > 0 ? Math.min(entry.lowestUsd, page.ask) : page.ask;
              entry.askVerifiedAt = page.observed || Date.now();
              entry.askLevels = page.levels;
              entry.steamSellCount = page.levels[0]?.[1] || 1;
            } else if (!entry.steamSellOrderUsd && !entry.lowestUsd && cached.stSellOrd) {
              entry.live = true;
              entry.steamSellOrderUsd = cached.stSellOrd;
              entry.askVerifiedAt = cached.stAskVerifiedAt;
              entry.askLevels = cached.stAskLevels;
              entry.steamSellCount = cached.stSellCnt;
            }
            if (parsedHist) {
              entry.live = true;
              entry.histLive = true;
              entry.historyScope = 'exact-usd';
              entry.historyVerifiedAt = page?.history ? page.observed : fallback.observed;
              entry.sold24hChecked = true;
              entry.volume24h = parsedHist.sold24h;
              entry.sold7d = Math.max(parsedHist.sold7d, parsedHist.sold24h);
              entry.sold30d = Math.max(parsedHist.sold30d, entry.sold7d);
              entry.lastSaleUsd = parsedHist.lastSaleUsd;
              entry.lastSaleAgeH = parsedHist.lastSaleAgeH;
              entry.avg7Usd = parsedHist.avg7Usd;
              entry.avg30Usd = parsedHist.avg30Usd;
              entry.peakDay7 = parsedHist.peakDay7;
              entry.peakDay30 = parsedHist.peakDay30;
              entry.median30Usd = parsedHist.median30Usd;
              entry.recentSales = parsedHist.recentSales;
              const lowestAsk = entry.steamSellOrderUsd || entry.lowestUsd || 0;
              entry.realisticSellUsd = calcRealisticSteamSell({
                lastSaleUsd: parsedHist.lastSaleUsd,
                avg7Usd: parsedHist.avg7Usd,
                avg30Usd: parsedHist.avg30Usd,
                sold7d: entry.sold7d,
                lowestAskUsd: lowestAsk,
                buyOrderUsd: entry.steamBuyOrderUsd
              });
            }
          }
          if (mkt === 'CSFLOAT' && cfRes?.status === 'fulfilled' && cfRes.value) {
            const parsedCf = parseCsfloatGraphDetailed(cfRes.value);
            if (parsedCf) entry.csfloat = parsedCf;
          }
          if (entry.live || entry.csfloat?.live) {
            results[name] = entry;
          }
        })
      );

      const historyTtl = rawNames.every(n => results[n]?.histLive && (mkt === 'YOUPIN' || results[n].csfloat?.live)) ? STEAM_CACHE_TTL : 60;
      const response = new Response(
        JSON.stringify({ ok: true, updatedAt: new Date().toISOString(), items: results }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': `public, max-age=0, must-revalidate, s-maxage=${historyTtl}`,
            'X-Content-Type-Options': 'nosniff'
          }
        }
      );

      try {
        ctx.waitUntil(cache.put(cacheKey, response.clone()));
      } catch {
        // Ignore
      }
    return response;
    }

  async function handleApiFx(request, ctx) {
        const url = new URL(request.url);
        const cache = ctx.cache || caches.default;
        const cacheKey = new Request(url.origin + '/api/fx?v=1', { method: 'GET' });

        try {
          const cached = await cache.match(cacheKey);
          if (cached) {
            const headers = new Headers(cached.headers);
            headers.set('X-Spread-Cache', 'HIT');
            return new Response(cached.body, { status: cached.status, headers });
          }
        } catch {
          // Ignore
        }

        try {
          const data = await fetchJsonWithTimeout(UPSTREAM.fx, 10000);
          const rates = data?.rates || {};
          const payload = {
            ok: true,
            base: 'USD',
            updatedAt: data?.time_last_update_utc || new Date().toISOString(),
            rates: {
              USD: 1,
              TRY: Number(rates.TRY) || 50.67,
              CNY: Number(rates.CNY) || 6.68,
              EUR: Number(rates.EUR) || 0.91
            }
          };

          const response = new Response(JSON.stringify(payload), {
            status: 200,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': `public, max-age=${FX_CACHE_TTL}, s-maxage=${FX_CACHE_TTL}`,
              'X-Spread-Cache': 'MISS',
              'X-Content-Type-Options': 'nosniff'
            }
          });

          try {
            ctx.waitUntil(cache.put(cacheKey, response.clone()));
          } catch {
            // Ignore
          }
          return response;
        } catch (err) {
          return Response.json({ ok: false, error: String(err?.message || err) }, { status: 502 });
        }
      }

  /**
   * V7.0 Global Live Item Lookup: searches FULL 20,000+ CS2 market (CSFloat + Steam + Buff163 + Youpin)
   * so ANY skin — including rare knives, Dopplers, StatTrak™, or >$3,500 items — is always findable!
   */
  function normalizeLookupText(str) {
        return String(str || '')
          .replace(/[★™|()\-_]/g, ' ')
          .replace(/İ/g, 'i')
          .replace(/ı/g, 'i')
          .toLowerCase()
          .replace(/\s+/g, ' ')
          .trim();
      }

  function inferWearCode(name) {
        if (name.includes('(Factory New)')) return 'FN';
        if (name.includes('(Minimal Wear)')) return 'MW';
        if (name.includes('(Field-Tested)')) return 'FT';
        if (name.includes('(Well-Worn)')) return 'WW';
        if (name.includes('(Battle-Scarred)')) return 'BS';
        return '';
      }

  function inferCategory(name) {
        if (name.startsWith('★') && /Gloves|Wraps/i.test(name)) return 'Gloves';
        if (name.startsWith('★')) return 'Knives';
        if (/Case$/i.test(name)) return 'Case';
        if (/Capsule/i.test(name)) return 'Capsule';
        if (/^(AK-47|M4A4|M4A1-S|AWP|AUG|SG 553|FAMAS|Galil|SSG 08|SCAR-20|G3SG1)/i.test(name)) return 'Rifles';
        if (/^(Desert Eagle|USP-S|Glock-18|P250|Five-SeveN|Tec-9|CZ75|Dual Berettas|P2000|R8 Revolver)/i.test(name)) return 'Pistols';
        return 'Skin';
      }

  async function handleItemLookup(request, ctx) {
        const url = new URL(request.url);
        const rawQ = (url.searchParams.get('q') || '').trim();
        const normQ = normalizeLookupText(rawQ);
        if (normQ.length < 2 || rawQ.length > 130) {
          return Response.json({ ok: true, items: [] });
        }

        const cache = ctx.cache || caches.default;
        const cacheKey = new Request(url.origin + '/api/item-lookup?v=2&q=' + encodeURIComponent(normQ), { method: 'GET' });
        try {
          const cached = await cache.match(cacheKey);
          if (cached) return cached;
        } catch {
          // Ignore
        }

        const tokens = expandSearchTokens(normQ);

        const [cfLiveRes, cfOrdRes, steamRes, buffRes, ypRes] = await Promise.allSettled([
          fetchJsonWithTimeout(UPSTREAM.csfloatLive, 10000),
          fetchJsonWithTimeout(UPSTREAM.csfloatOrders, 10000),
          fetchJsonWithTimeout(UPSTREAM.steam, 10000),
          fetchJsonWithTimeout(UPSTREAM.buff163, 10000),
          fetchJsonWithTimeout(UPSTREAM.youpin, 10000)
        ]);

        const cfLiveArr = cfLiveRes.status === 'fulfilled' && Array.isArray(cfLiveRes.value) ? cfLiveRes.value : [];
        const cfOrdObj = cfOrdRes.status === 'fulfilled' && cfOrdRes.value ? cfOrdRes.value : {};
        const steamObj = steamRes.status === 'fulfilled' && steamRes.value ? steamRes.value : {};
        const buffObj = buffRes.status === 'fulfilled' && buffRes.value ? buffRes.value : {};
        const ypObj = ypRes.status === 'fulfilled' && ypRes.value ? ypRes.value : {};

        const cfMap = new Map();
        for (const row of cfLiveArr) {
          if (row && typeof row.market_hash_name === 'string' && Number.isFinite(row.min_price)) {
            cfMap.set(row.market_hash_name, { cf: row.min_price / 100, q: Number(row.quantity) || 0 });
          }
        }

        // Search across all CSFloat + Steam keys (including per-phase Doppler & Gamma Doppler variants!)
        const allNames = new Set([...cfMap.keys(), ...Object.keys(steamObj)]);
        const hits = [];

        for (const mhn of allNames) {
          const cfInfo = cfMap.get(mhn);
          const cfOrd = cfOrdObj[mhn];
          const st = steamObj[mhn];
          const bObj = buffObj[mhn];
          const ypNode = ypObj[mhn];

          const baseCfPrice = cfInfo?.cf || Number(cfOrd?.starting_at?.price) || Number(cfOrd?.price) || 0;
          const st24 = Number(st?.last_24h) || 0;
          const st7 = Number(st?.last_7d) || 0;
          const st30 = Number(st?.last_30d) || 0;
          const st90 = Number(st?.last_90d) || 0;
          const steamUsd = st24 > 0 ? st24 : st7 > 0 ? st7 : st30;
          const baseYpPrice = Number(ypNode?.starting_at?.price ?? ypNode) || 0;
          const baseBPrice = Number(bObj?.starting_at?.price) || 0;
          const sharedEffSteam = steamUsd;

          const doppAsks = cfOrd?.starting_at?.doppler;
          if (doppAsks && typeof doppAsks === 'object' && Object.keys(doppAsks).length > 0) {
            const cheapestPhCf = Math.min(...Object.values(doppAsks).map((v) => Number(v) || Infinity));
            for (const [ph, rawAsk] of Object.entries(doppAsks)) {
              const fullName = `${mhn} - ${ph}`;
              const normPhName = normalizeLookupText(fullName);
              if (!tokens.every((tok) => normPhName.includes(tok))) continue;
              const phCf = Number(rawAsk) || 0;
              const phYp = Number(ypNode?.starting_at?.doppler?.[ph]) || 0;
              const phBf = Number(bObj?.starting_at?.doppler?.[ph]) || 0;
              if (phCf <= 0 && phYp <= 0) continue;
              const isGem = GEM_PHASE_SET.has(ph);
              const isPrem = isGem || (Number.isFinite(cheapestPhCf) && phCf > cheapestPhCf * 1.05);
              hits.push({
                exact: normPhName === normQ ? 1 : 0,
                n: fullName,
                mhn,
                ph,
                c: inferCategory(mhn),
                w: inferWearCode(mhn),
                r: mhn.startsWith('★') ? 'Covert' : 'Classified',
                rc: mhn.startsWith('★') ? '#eb4b4b' : '#d32ce6',
                st: mhn.includes('StatTrak') ? 1 : 0,
                sv: mhn.includes('Souvenir') ? 1 : 0,
                ...(isGem ? { isGem: 1 } : {}),
                ...(isPrem ? { phPrem: 1 } : {}),
                img: '',
                s: round2(sharedEffSteam),
                s7: round2(st7 || sharedEffSteam),
                s30: round2(st30 || sharedEffSteam),
                s90: round2(st90 || sharedEffSteam),
                steamWindowDays: st24 ? 1 : st7 ? 7 : st30 ? 30 : null,
                cfQuoteSource: phCf ? 'reference' : 'none',
                ypQuoteSource: phYp ? 'reference' : 'none',
                volumeSource: 'none',
                cf: round2(phCf),
                cfo: round2(Number(cfOrd?.highest_order?.doppler?.[ph]) || 0),
                q: 0,
                yp: round2(phYp),
                ypo: round2(Number(ypNode?.highest_order?.doppler?.[ph]) || 0),
                b: round2(phBf),
                bo: round2(Number(bObj?.highest_order?.doppler?.[ph]) || 0),
                v24: 0,
                v7: 0,
                v30: 0,
                mv: 0,
                liveLookup: true
              });
            }
            continue;
          }

          const normName = normalizeLookupText(mhn);
          if (!tokens.every((tok) => normName.includes(tok))) continue;
          if (baseCfPrice <= 0 && steamUsd <= 0 && baseYpPrice <= 0) continue;

          const exact = normName === normQ ? 1 : 0;
          hits.push({
            exact,
            n: mhn,
            c: inferCategory(mhn),
            w: inferWearCode(mhn),
            r: mhn.startsWith('★') ? 'Covert' : 'Classified',
            rc: mhn.startsWith('★') ? '#eb4b4b' : '#d32ce6',
            st: mhn.includes('StatTrak') ? 1 : 0,
            sv: mhn.includes('Souvenir') ? 1 : 0,
            img: '',
            s: round2(sharedEffSteam),
            s7: round2(st7 || sharedEffSteam),
            s30: round2(st30 || sharedEffSteam),
            s90: round2(st90 || sharedEffSteam),
            steamWindowDays: st24 ? 1 : st7 ? 7 : st30 ? 30 : null,
            cfQuoteSource: cfInfo?.q ? 'csfloat' : baseCfPrice ? 'reference' : 'none',
            ypQuoteSource: baseYpPrice ? 'reference' : 'none',
            volumeSource: 'none',
            cf: round2(baseCfPrice),
            cfo: round2(Number(cfOrd?.highest_order?.price) || 0),
            q: cfInfo?.q || 0,
            yp: round2(baseYpPrice),
            ypo: round2(Number(ypNode?.highest_order?.price) || 0),
            b: round2(baseBPrice),
            bo: round2(Number(bObj?.highest_order?.price) || 0),
            v24: 0,
            v7: 0,
            v30: 0,
            mv: 0,
            liveLookup: true
          });
        }

        hits.sort((a, b) => b.exact - a.exact || (b.q || 0) - (a.q || 0) || (b.cf || 0) - (a.cf || 0));
        const out = hits.slice(0, 12).map(({ exact, ...rest }) => rest);

        const response = new Response(JSON.stringify({ ok: true, items: out }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'public, max-age=300, s-maxage=300',
            'X-Content-Type-Options': 'nosniff'
          }
        });
        try {
          ctx.waitUntil(cache.put(cacheKey, response.clone()));
        } catch {
          // Ignore
        }
        return response;
      }

  async function serveAppRoute(request, env, tab) {
    const url = new URL(request.url);
    const route = ROUTES[tab];
    const isTurkish = route.trPath !== route.path && url.pathname === route.trPath;
    const lang = isTurkish ? 'tr' : 'en';
    const title = DICT[lang][`route.${tab}.title`];
    const canonical = isTurkish ? route.trPath : route.path;
    const response = await env.ASSETS.fetch(new Request(new URL('/', url), request));
    if (!response.ok || request.method === 'HEAD' || tab === 'calculator') {
      return response;
    }

    return new HTMLRewriter()
      .on('html', {
        element(element) { element.setAttribute('lang', lang); }
      })
      .on('title', {
        element(element) { element.setInnerContent(title); }
      })
      .on('link[rel="canonical"]', {
        element(element) { element.setAttribute('href', BRAND.url + canonical); }
      })
      .on('link[hreflang="en"], link[hreflang="x-default"]', {
        element(element) { element.setAttribute('href', BRAND.url + route.path); }
      })
      .on('link[hreflang="tr"]', {
        element(element) { element.setAttribute('href', BRAND.url + route.trPath); }
      })
      .on('meta[property="og:url"]', {
        element(element) { element.setAttribute('content', BRAND.url + canonical); }
      })
      .transform(response);
  }

  async function buildHourlyBacktestSnapshot(env, now = Date.now()) {
    const req = new Request('https://spread.haking.tr/api/market');
    const res = await handleApiMarket(req, env, { waitUntil() {} });
    if (!res.ok) return null;
    const market = await res.json();
    const catRes = await env.ASSETS.fetch(new Request('https://spread.haking.tr/data/catalog.json'));
    if (!catRes.ok) return null;
    const catalog = (await catRes.json()).items || [];
    const items = catalog.filter((i) => market.prices?.[i.n] && !i.ph).map((i) => ({ ...i, ...market.prices[i.n] }));
    if (!items.length) return null;

    const opts = { marketplace: 'CSFLOAT', sellFeePct: 2.0, buyFeePct: 0, withdrawFeePct: 0 };
    const recommendations = [];
    const trackedNames = new Set();
    const bucketHour = Math.floor(now / 3600000);

    for (const budgetUsd of [50, 150, 300, 900]) {
      const suite = runV14StrategySuite(items, opts, budgetUsd, { now });
      for (const pid of ['SPREAD_AI', 'MAX_NET_PROFIT']) {
        const plan = suite.profiles.find((p) => p.id === pid)?.plan;
        if (!plan) continue;
        recommendations.push({
          id: `${bucketHour}_${pid}_${budgetUsd}`,
          createdAt: now,
          budgetUsd,
          profileId: pid,
          marketplace: 'CSFLOAT',
          expectedProfitUsd: plan.cashOnlyProfitUsd,
          expectedRoiPct: plan.cashOnlyRoiPct,
          expectedDays: plan.avgDays,
          entryCostUsd: plan.entryCostUsd,
          verifiedStatus: plan.verifiedStatus,
          l1: plan.leg1Lines.map((l) => ({ n: l.item.n, qty: l.qty, unitBuyUsd: l.unitBuyUsd, unitSteamUsd: l.unitSteamUsd })),
          l2: plan.leg2Lines.map((l) => ({ n: l.item.n, qty: l.qty, unitSteamUsd: l.unitSteamUsd, unitSellUsd: l.unitSellUsd }))
        });
        for (const l of [...plan.leg1Lines, ...plan.leg2Lines]) trackedNames.add(l.item.n);
      }
    }

    const snapshots = [];
    for (const n of trackedNames) {
      const p = market.prices[n];
      if (!p) continue;
      snapshots.push({
        itemName: n,
        observedAt: now,
        steamRealistic: p.stEwma || p.stReal || p.s || 0,
        steamAsk: p.stSellOrd || p.stRecentAsk || p.s || 0,
        csfloatAsk: p.cf || 0,
        youpinAsk: p.yp || 0,
        buffAsk: p.b || 0,
        stSold7d: p.st7 || 0,
        cfSold7d: p.cf7 || 0
      });
    }
    return { recommendations, snapshots };
  }

  export default {
      async scheduled(event, env, ctx) {
        ctx.waitUntil(collectMarkets(env, parseCsfloatGraphDetailed, Date.now(), buildHourlyBacktestSnapshot));
      },
      async fetch(request, env, ctx) {
        const url = new URL(request.url);

        if (url.pathname === '/api/collector' && request.method === 'GET') {
          const { started, finished, size, steam, cash, stats } = await readCollector(env);
          const ev = await readEvidence(env);
          return Response.json({
            version: '14.0.0',
            archiveConfigured: Boolean(env.CS2_SH_API_KEY),
            d1Configured: Boolean(env.SPREAD_DB),
            started,
            finished,
            size,
            steam: Object.keys(steam || {}).length,
            cash: Object.keys(cash || {}).length,
            totalSteamFeed: Object.keys(ev.steam || {}).length,
            totalCsfloatFeed: Object.keys(ev.cash || {}).length,
            stats
          }, { headers: { 'Cache-Control': 'no-store' } });
        }

        if (url.pathname === '/api/health' && request.method === 'GET') {
          const [collector, ev, providers] = await Promise.all([
            readCollector(env).catch(() => ({})),
            readEvidence(env).catch(() => ({ steam: {}, cash: {}, stats: {} })),
            readProviderHealth(env)
          ]);
          const now = Date.now();
          let freshSteam6h = 0, freshSteam24h = 0, freshCf24h = 0;
          for (const row of Object.values(ev.steam || {})) {
            if (now - (row.observed || 0) < 6 * 3600000) freshSteam6h++;
            if (now - (row.observed || 0) < 24 * 3600000) freshSteam24h++;
          }
          for (const row of Object.values(ev.cash || {})) {
            if (now - (row.at || 0) < 24 * 3600000) freshCf24h++;
          }
          return Response.json({
            ok: true,
            version: '14.0.0',
            updatedAt: new Date(now).toISOString(),
            archiveConfigured: Boolean(env.CS2_SH_API_KEY),
            d1Configured: Boolean(env.SPREAD_DB),
            evidence: {
              steamTotal: Object.keys(ev.steam || {}).length,
              steamFresh6h: freshSteam6h,
              steamFresh24h: freshSteam24h,
              csfloatTotal: Object.keys(ev.cash || {}).length,
              csfloatFresh24h: freshCf24h
            },
            collectorStats: collector.stats || {},
            providers
          }, { headers: { 'Cache-Control': 'public, max-age=30, s-maxage=30' } });
        }

        if (url.pathname === '/api/backtest' && request.method === 'GET') {
          const report = await readWalkForwardReport(env);
          return Response.json({ ok: true, version: '14.0.0', ...report }, {
            headers: { 'Cache-Control': 'public, max-age=300, s-maxage=300' }
          });
        }

        if (url.pathname === '/api/market' && request.method === 'GET') {
          if (!inFlightMarketPromise && url.searchParams.get('refresh') !== '1') {
            inFlightMarketPromise = handleApiMarket(request, env, ctx).finally(() => {
              inFlightMarketPromise = null;
            });
            return (await inFlightMarketPromise).clone();
          }
          return handleApiMarket(request, env, ctx);
        }

        if (url.pathname === '/api/steam-verify' && request.method === 'GET') {
          return handleSteamVerify(request, ctx, env);
        }

        if (url.pathname === '/api/item-lookup' && request.method === 'GET') {
          return handleItemLookup(request, ctx);
        }

        if (url.pathname === '/api/fx' && request.method === 'GET') {
          return handleApiFx(request, ctx);
        }

        if (env.ASSETS) {
          const route = url.pathname.slice(1);
          if (route && Object.hasOwn(PATH_TO_TAB, route) && ['GET', 'HEAD'].includes(request.method)) {
            return serveAppRoute(request, env, PATH_TO_TAB[route]);
          }
          return env.ASSETS.fetch(request);
        }

        return new Response('Not Found', { status: 404 });
      }
    };
