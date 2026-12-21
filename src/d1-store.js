/**
 * SPREAD V14.0 — Cloudflare D1 Market Intelligence & Backtest Store
 *
 * Gracefully degrades (no-ops cleanly) when env.SPREAD_DB is unbound in local tests.
 * Stores:
 *  - Compact timestamped price snapshots (for walk-forward evaluation & volatility calibration)
 *  - Timestamped strategy recommendations across reference budgets ($50, $150, $300, $900, $5,000)
 *  - Per-provider health & HTTP 429 telemetry
 */

import { runWalkForwardBacktest } from '../public/js/core/backtest-engine.js';

export async function recordProviderHealth(env, provider, { status = 0, ok = false, retryAt = 0, latencyMs = 0, note = '' } = {}, now = Date.now()) {
  if (!env?.SPREAD_DB || !provider) return;
  try {
    await env.SPREAD_DB.prepare(
      `INSERT INTO provider_health (provider, updated_at, status, ok_count, err_count, retry_at, latency_ms, last_note)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
       ON CONFLICT(provider) DO UPDATE SET
         updated_at = excluded.updated_at,
         status = excluded.status,
         ok_count = provider_health.ok_count + excluded.ok_count,
         err_count = provider_health.err_count + excluded.err_count,
         retry_at = excluded.retry_at,
         latency_ms = excluded.latency_ms,
         last_note = excluded.last_note`
    ).bind(provider, now, status, ok ? 1 : 0, ok ? 0 : 1, retryAt, Math.round(latencyMs), String(note || '').slice(0, 140)).run();
  } catch {
    // Never block market serving if D1 write fails
  }
}

export async function readProviderHealth(env) {
  if (!env?.SPREAD_DB) return [];
  try {
    const res = await env.SPREAD_DB.prepare('SELECT * FROM provider_health ORDER BY provider ASC').all();
    return res?.results || [];
  } catch {
    return [];
  }
}

export async function logRecommendationBatch(env, records, now = Date.now()) {
  if (!env?.SPREAD_DB || !Array.isArray(records) || !records.length) return 0;
  try {
    const stmt = env.SPREAD_DB.prepare(
      `INSERT OR IGNORE INTO recommendations
       (id, created_at, budget_usd, profile_id, marketplace, expected_profit_usd, expected_roi_pct, expected_days, entry_cost_usd, l1_json, l2_json, verified_status)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`
    );
    const batch = records.map((r) => stmt.bind(
      r.id,
      r.createdAt || now,
      r.budgetUsd,
      r.profileId,
      r.marketplace || 'CSFLOAT',
      r.expectedProfitUsd,
      r.expectedRoiPct,
      r.expectedDays,
      r.entryCostUsd,
      JSON.stringify(r.l1 || []),
      JSON.stringify(r.l2 || []),
      r.verifiedStatus || 'CROSS_CHECKED'
    ));
    await env.SPREAD_DB.batch(batch);
    return batch.length;
  } catch {
    return 0;
  }
}

export async function logPriceSnapshotBatch(env, snapshots, now = Date.now()) {
  if (!env?.SPREAD_DB || !Array.isArray(snapshots) || !snapshots.length) return 0;
  try {
    const stmt = env.SPREAD_DB.prepare(
      `INSERT OR IGNORE INTO price_snapshots
       (item_name, observed_at, steam_realistic, steam_ask, csfloat_ask, youpin_ask, buff_ask, st_sold_7d, cf_sold_7d)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`
    );
    const batch = snapshots.slice(0, 80).map((s) => stmt.bind(
      s.itemName,
      s.observedAt || now,
      s.steamRealistic || 0,
      s.steamAsk || 0,
      s.csfloatAsk || 0,
      s.youpinAsk || 0,
      s.buffAsk || 0,
      s.stSold7d || 0,
      s.cfSold7d || 0
    ));
    await env.SPREAD_DB.batch(batch);
    return batch.length;
  } catch {
    return 0;
  }
}

export async function readWalkForwardReport(env, now = Date.now()) {
  if (!env?.SPREAD_DB) {
    return {
      configured: false,
      ...runWalkForwardBacktest([], [], now)
    };
  }
  try {
    const cutoff = now - 95 * 86400000;
    const [recRes, snapRes] = await Promise.all([
      env.SPREAD_DB.prepare(
        `SELECT * FROM recommendations WHERE created_at >= ?1 ORDER BY created_at DESC LIMIT 600`
      ).bind(cutoff).all(),
      env.SPREAD_DB.prepare(
        `SELECT * FROM price_snapshots WHERE observed_at >= ?1 ORDER BY observed_at ASC LIMIT 8000`
      ).bind(cutoff).all()
    ]);

    const recs = (recRes?.results || []).map((r) => ({
      id: r.id,
      createdAt: Number(r.created_at),
      budgetUsd: Number(r.budget_usd),
      profileId: r.profile_id,
      marketplace: r.marketplace,
      expectedProfitUsd: Number(r.expected_profit_usd),
      expectedRoiPct: Number(r.expected_roi_pct),
      expectedDays: Number(r.expected_days),
      entryCostUsd: Number(r.entry_cost_usd),
      verifiedStatus: r.verified_status,
      l1: JSON.parse(r.l1_json || '[]'),
      l2: JSON.parse(r.l2_json || '[]')
    }));

    const snaps = (snapRes?.results || []).map((s) => ({
      itemName: s.item_name,
      observedAt: Number(s.observed_at),
      steamRealistic: Number(s.steam_realistic) || 0,
      steamAsk: Number(s.steam_ask) || 0,
      csfloatAsk: Number(s.csfloat_ask) || 0,
      youpinAsk: Number(s.youpin_ask) || 0,
      buffAsk: Number(s.buff_ask) || 0,
      stSold7d: Number(s.st_sold_7d) || 0,
      cfSold7d: Number(s.cf_sold_7d) || 0
    }));

    return {
      configured: true,
      recentRecommendations: recs.slice(0, 12).map((r) => ({
        id: r.id,
        createdAt: new Date(r.createdAt).toISOString(),
        budgetUsd: r.budgetUsd,
        profileId: r.profileId,
        expectedProfitUsd: r.expectedProfitUsd,
        expectedRoiPct: r.expectedRoiPct,
        verifiedStatus: r.verifiedStatus
      })),
      ...runWalkForwardBacktest(recs, snaps, now)
    };
  } catch (err) {
    return {
      configured: true,
      error: String(err?.message || err),
      ...runWalkForwardBacktest([], [], now)
    };
  }
}
