# SPREAD V14.0 — System Architecture (`spread.haking.tr`)

## 1. Overview

SPREAD V14.0 is a deterministic, zero-login CS2 two-way arbitrage intelligence platform operating across **CSFloat**, **Youpin898**, and the **Steam Community Market** (`CSFloat / Youpin898 -> Steam -> CSFloat / Youpin898` and cross-market routes).

The platform splits cleanly into four decoupled layers:

1. **24/7 Autonomous Market Data Intelligence Layer** (Cloudflare Workers Cron + Cloudflare KV + Cloudflare D1 + GitHub Actions Scheduled Collectors)
2. **Edge API & Caching Layer** (Cloudflare Workers with Request Deduplication, Stale-While-Revalidate, Per-Provider Circuit Breakers, and Static Assets)
3. **Deterministic Quantitative Optimization & Risk Engine** (Modular ESM running off-main-thread in a Web Worker with monotonic request sequence IDs and strict integer-cent accounting)
4. **Zero-`innerHTML` Client UI & Local Vault** (Strict CSP `script-src 'self'`, Dark/Light themes, 12 Strategy Profiles, Expandable Analytics Drawers, Bilingual EN/TR, Responsive 390px/768px/Desktop layouts)

```
┌─────────────────────────────────────────────────────────────────────────┐
│ 24/7 AUTONOMOUS DATA COLLECTORS (PC-Independent)                        │
│  ├─ GitHub Actions: steam.yml     (every 20m -> steam-data/steam.json)  │
│  ├─ GitHub Actions: csfloat.yml   (every 30m -> csfloat-data/csfloat)   │
│  ├─ GitHub Actions: volume.yml    (every 30m -> market-volume/volume)   │
│  └─ Cloudflare Cron: */2m         (KV evidence + D1 walk-forward logs)  │
└────────────────────────────────────┬────────────────────────────────────┘
                                     ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ CLOUDFLARE EDGE WORKER (src/worker.js)                                  │
│  ├─ GET /api/market?v=14      (60s Edge + 120s SWR + in-flight dedup)   │
│  ├─ GET /api/steam-verify     (15m cache, dead 404 histogram removed)   │
│  ├─ GET /api/health           (freshness, coverage, circuit breakers)   │
│  ├─ GET /api/backtest         (D1 walk-forward 7/14/30/90d metrics)     │
│  ├─ GET /api/collector        (KV + GitHub feed diagnostics)            │
│  ├─ GET /api/item-lookup      (20,000+ global live skin + Doppler)      │
│  └─ GET /api/fx               (1h USD/TRY/CNY/EUR FX rates)             │
└────────────────────────────────────┬────────────────────────────────────┘
                                     ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ CLIENT WEB WORKER (public/js/portfolio-worker.js)                       │
│  ├─ pricing-engine.js       (5-scenario robust clearing price model)    │
│  ├─ manipulation-guard.js   (7 calibrated metrics + fake-rise guard)    │
│  ├─ liquidity-capacity.js   (dynamic category-calibrated depth caps)    │
│  ├─ v14-optimizer.js        (Joint Two-Leg MCKP + Multi-Basket Split)   │
│  ├─ risk-engine.js          (10 stress scenarios + Dynamic Leg-2 ReOpt) │
│  ├─ strategy-profiles.js    (12 distinct profiles + 4 cross routes)     │
│  └─ backtest-engine.js      (strict zero-leakage walk-forward engine)   │
└────────────────────────────────────┬────────────────────────────────────┘
                                     ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ INTERACTIVE DESK UI (public/js/views/v14-advisor-panel.js + legacy)     │
│  ├─ Frozen market snapshot token (eliminates F5 profit-drop flicker)    │
│  ├─ 12 Strategy Profile Cards + Blueprints + Expandable Drawers         │
│  └─ 100% Legacy V13 Regression Protection (old engines kept intact)     │
└─────────────────────────────────────────────────────────────────────────┘
```

## 2. Module Layout

| Path | Responsibility |
| --- | --- |
| `src/worker.js` | Cloudflare Edge router, SWR market aggregator, request deduplication, `/api/health`, `/api/backtest`, `/api/steam-verify` |
| `src/collector.js` | Scheduled 2-minute KV collector with exponential backoff, per-provider circuit breaker, and hourly D1 snapshot hook |
| `src/d1-store.js` | Cloudflare D1 (`spread-intel`) persistence for `price_snapshots`, `recommendations`, and `provider_health` |
| `src/steam-history.js` | Full 24h/3d/7d/14d/30d/90d Steam sales parser (MAD-trimmed EWMA, quantiles, active-day entropy, realized sigma) |
| `migrations/0001_v14_intel.sql` | Idempotent Cloudflare D1 schema migration |
| `scripts/collect-steam.mjs` | V14 priority-queued Steam listings & sales-history collector (`24h` retention) |
| `scripts/collect-csfloat.mjs` | V14 priority-queued CSFloat daily sales-graph collector (`x-ratelimit-remaining` aware) |
| `public/js/core/pricing-engine.js` | 5-scenario Steam & cash clearing price estimator (`Instant / Fast / Realistic / Patient / Optimistic`) |
| `public/js/core/manipulation-guard.js` | Fake-rise, 1-day pump, phantom-ask, crash, craft-skew & cross-market divergence detector (7 scores) |
| `public/js/core/liquidity-capacity.js` | Sustained demand, category-calibrated slippage, multi-level orderbook fill, and dynamic quantity caps |
| `public/js/core/v14-optimizer.js` | Integer-cent Joint Two-Leg Multiple-Choice Knapsack DP, Monotonic Sub-Basket Splitter & Brute-Force verifier |
| `public/js/core/risk-engine.js` | 10-scenario stress suite with Dynamic Leg-2 Re-Optimization & 500-trial Correlated Student-t Monte Carlo |
| `public/js/core/strategy-profiles.js` | 12 distinct strategy profiles (`quickEstimateV14` + `runV14StrategySuite`) & 4-route cross-market scanner |
| `public/js/core/backtest-engine.js` | Zero-leakage walk-forward backtest evaluator (`7d / 14d / 30d / 90d`) |
| `public/js/portfolio-worker.js` | Non-blocking Web Worker with sequence-ID cancellation (`v14_quick` -> `v14_full` + legacy V13 support) |
| `public/js/views/v14-advisor-panel.js` | Zero-`innerHTML` V14 Strategy Intelligence Studio UI |

## 3. Infrastructure Choices & Trade-offs

- **Cloudflare Workers + KV + D1 (`spread-intel`, EEUR region)**: Zero idle cost, runs 24/7 while the user's machine is powered off, sub-5ms SQL latency in Europe/Turkey, native Wrangler deployment.
- **GitHub Actions Orphan Data Branches (`steam-data`, `csfloat-data`, `market-volume`)**: Separates high-frequency market crawl artifacts from application Git history and distributes Steam/CSFloat request IP load cleanly away from Cloudflare Worker shared egress IPs (which hit Steam HTTP 429 aggressively).
- **Zero Paid Vendor Lock-in**: No mandatory paid API keys (`CS2_SH_API_KEY` remains optional and is surfaced honestly in `/api/health` and `/api/collector` when absent).
- **Backward Compatibility & Rollback**: All V13 engines (`math-engine.js`, `basket-optimizer.js`, `portfolio.js`, `execution-stress.js`, `sale-capacity.js`) remain intact and verified by `verify-cash.mjs` and `verify.mjs`.
