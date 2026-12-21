import { archiveBatch } from './archive.js';
import { steamBuckets, steamRecord, steamFields } from './steam-history.js';
import { recordProviderHealth, logRecommendationBatch, logPriceSnapshotBatch } from './d1-store.js';

export const STATE_KEY = 'market-evidence-v1';
const HOUR = 3600000;

export async function readCollector(env) {
  if (!env?.SPREAD_EVIDENCE) return {};
  return (await env.SPREAD_EVIDENCE.get(STATE_KEY, 'json')) || {};
}

export function cashFields(row, now = Date.now()) {
  if (!row?.live || !(row.at <= now && now - row.at < 24 * HOUR)) return {};
  return {
    cfVerifiedAt: row.at,
    cf24: row.sold24h,
    cf7: row.sold7d,
    cf30: row.sold30d,
    cfPeakDay7: row.peakDay7,
    cfPeakDay30: row.peakDay30,
    cfAvg7: row.avg7Usd,
    ...(row.med7Usd ? { cfMed7: row.med7Usd } : {}),
    ...(row.med30Usd ? { cfMed30: row.med30Usd } : {}),
    ...(row.sold90d ? { cf90: row.sold90d } : {}),
    ...(row.sigmaDailyPct ? { cfSigmaDaily: row.sigmaDailyPct } : {})
  };
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function download(url, stats) {
  const t0 = Date.now();
  const response = await fetch(url, {
    signal: AbortSignal.timeout(8000),
    headers: { 'Accept-Language': 'en-US,en;q=0.9', 'User-Agent': 'SpreadTerminal-Collector/14.0 (+https://spread.haking.tr)' }
  });
  stats.status = response.status;
  stats.latencyMs = Date.now() - t0;
  if (response.status === 429 || response.status === 403) {
    const raw = response.headers.get('retry-after');
    const until = Number(raw) > 0 ? Date.now() + Number(raw) * 1000 : Date.parse(raw);
    const strikes = Math.min(4, (stats.strikes || 0) + 1);
    stats.strikes = strikes;
    const backoffMs = Math.min(4 * HOUR, 1800000 * Math.pow(1.6, strikes - 1));
    stats.retryAt = Math.max(Date.now() + backoffMs, until || 0);
  }
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  stats.strikes = 0;
  return response;
}

export async function collectMarkets(env, parseGraph, now = Date.now(), snapshotHook = null) {
  const store = env.SPREAD_EVIDENCE;
  const previous = await readCollector(env);
  if (previous.started && now - previous.started < 90000) return;

  const response = await env.ASSETS.fetch(new Request('https://spread.haking.tr/data/catalog.json'));
  if (!response.ok) throw new Error('No catalog');
  const catalogItems = (await response.json()).items.filter((x) => !x.ph && (!x.mhn || x.mhn === x.n));
  const names = catalogItems.map((x) => x.n);
  const allowed = new Set(names);
  if (!names.length) throw new Error('Empty catalog');

  const state = {
    started: now,
    size: names.length,
    lastBacktestLogAt: previous.lastBacktestLogAt || 0,
    steam: {},
    cash: {},
    stats: {}
  };

  // Retain Steam histories up to 24h (legacy stHist stays <6h; V14 stDailyHist uses 6-24h)
  for (const [key, row] of Object.entries(previous.steam || {})) {
    if (allowed.has(key) && now - row.observed < 24 * HOUR) state.steam[key] = row;
  }
  for (const [key, row] of Object.entries(previous.cash || {})) {
    if (allowed.has(key) && now - row.at < 24 * HOUR) state.cash[key] = row;
  }

  async function run(source, count, task) {
    const last = previous.stats?.[source] || {};
    const stats = (state.stats[source] = {
      cursor: last.cursor || 0,
      retryAt: last.retryAt || 0,
      strikes: last.strikes || 0,
      lastSuccess: last.lastSuccess || 0,
      status: last.status || 0,
      latencyMs: last.latencyMs || 0,
      updated: 0,
      attempted: 0
    });
    if (stats.retryAt > now) return;
    stats.batch = last.retryAt ? 1 : Math.min(count, (last.batch || 1) + 1);
    stats.retryAt = 0;
    for (let i = 0; i < stats.batch; i++) {
      const name = names[stats.cursor % names.length];
      stats.cursor = (stats.cursor + 1) % names.length;
      stats.attempted++;
      try {
        const updated = await task(name, stats);
        stats.updated += updated;
        if (updated) stats.lastSuccess = Date.now();
      } catch {
        stats.status = 0;
      }
      if (stats.retryAt || Date.now() - now > 65000) break;
      if (i + 1 < stats.batch) await pause(8500);
    }
    await recordProviderHealth(env, source, {
      status: stats.status,
      ok: stats.updated > 0,
      retryAt: stats.retryAt,
      latencyMs: stats.latencyMs,
      note: stats.retryAt ? `cooldown(${stats.strikes})` : `updated=${stats.updated}/${stats.attempted}`
    }, now);
  }

  await Promise.all([
    run('steam', 5, async (name, stats) => {
      const r = await download('https://steamcommunity.com/market/listings/730/' + encodeURIComponent(name), stats);
      if (!r) return 0;
      const html = await r.text();
      const buckets = steamBuckets(html);
      const observed = Date.now() - Number(r.headers.get('age') || 0) * 1000;
      let updated = 0;
      for (const n of new Set([name, ...buckets.keys()])) {
        if (!allowed.has(n)) continue;
        const row = steamRecord(html, n, observed, buckets);
        if (!row?.history || observed <= (state.steam[n]?.observed || 0)) continue;
        state.steam[n] = row;
        updated++;
      }
      return updated;
    }),
    run('cash', 8, async (name, stats) => {
      const r = await download('https://csfloat.com/api/v1/history/' + encodeURIComponent(name) + '/graph', stats);
      if (!r) return 0;
      const at = Date.now() - Number(r.headers.get('age') || 0) * 1000;
      const row = parseGraph(await r.json(), at);
      if (!row || at <= (state.cash[name]?.at || 0)) return 0;
      state.cash[name] = { ...row, at };
      return 1;
    })
  ]);

  if (env.CS2_SH_API_KEY) {
    await archiveBatch(env.CS2_SH_API_KEY, names, state, previous, now, parseGraph);
  }

  // Hourly walk-forward snapshot logging to Cloudflare D1 (runs even when user PC is off!)
  if (env.SPREAD_DB && typeof snapshotHook === 'function' && now - (state.lastBacktestLogAt || 0) >= 6 * HOUR) {
    try {
      const pack = await snapshotHook(env, now);
      if (pack?.recommendations?.length) {
        await logRecommendationBatch(env, pack.recommendations, now);
      }
      if (pack?.snapshots?.length) {
        await logPriceSnapshotBatch(env, pack.snapshots, now);
      }
      state.lastBacktestLogAt = now;
    } catch {
      // Never abort KV save if optional D1 backtest snapshot fails
    }
  }

  state.finished = Date.now();
  await store.put(STATE_KEY, JSON.stringify(state));
}

export { steamFields };
