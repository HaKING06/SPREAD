# SPREAD V14.0 — Market Data Sources & HTTP 429 Architecture

## 1. Verified Upstream Data Sources

Every data provider was live-audited against real HTTP responses, rate-limit headers, payload structure, and data semantics. Reference prices are **never** treated as realized sales.

| Provider | Endpoint / Feed | Data Provided | Freshness / Cadence | Auth / Cost | Status |
| --- | --- | --- | --- | --- | --- |
| **CSFloat Live Price List** | `csfloat.com/api/v1/listings/price-list` | Real-time lowest active ask (`min_price`) & active listing count (`quantity`) across ~20,000+ items | 60s Edge cache | Free / Public | Active (HTTP 200) |
| **CSFloat Daily Sales Graph** | `csfloat.com/api/v1/history/{name}/graph` | Realized daily CSFloat sold counts & avg prices (up to 2,000+ days); yields `24h/7d/30d/90d`, `med7/med30`, `peakDay`, `sigmaDaily` | Every 30m via `csfloat.yml` (`csfloat-data` branch) + 2m KV cron | Free / Public (`500` req window) | Active (HTTP 200) |
| **Steam Listings HTML** | `steamcommunity.com/market/listings/730/{name}` | Exact USD realized price history (hourly last 30d + multi-year), multi-wear bucket asks, and commodity orderbooks (up to 50 ask levels + highest buy order) | Every 20m via `steam.yml` (`steam-data` branch, 24h retention) | Free / Public | Active (HTTP 200) |
| **Steam Price Overview** | `steamcommunity.com/market/priceoverview/` | On-demand 24h volume, median price, lowest ask for active desk items | 15m Edge cache on `/api/steam-verify` | Free / Public | Active (HTTP 200) |
| **Steam Item Orders Histogram** | `steamcommunity.com/market/itemordershistogram` | *(Retired by Valve)* | **Removed in V14** | N/A | **HTTP 404 (Retired)** |
| **CSGOTrader Feeds** | `prices.csgotrader.app/latest/{steam,csfloat,buff163,youpin898}.json` | Cross-market asks, highest buy-orders (`cfo`, `ypo`, `bo`), Doppler phase pricing, and 24h/7d/30d/90d Steam aggregates | 60s Edge cache | Free / Public | Active (HTTP 200) |
| **Skinport Items & Sales** | `api.skinport.com/v1/items` + `sales/history` | Secondary P2P sales volume fallback (`v24/v7/v30`) published via `volume.yml` (`market-volume` branch) | Every 30m via `volume.yml` | Free / Public | Active (HTTP 200) |
| **Waxpeer Prices** | `api.waxpeer.com/v1/prices` | Independent `steam_price` cross-check (`waxSteam`) for Steam divergence & manipulation detection | 60s Edge cache | Free / Public | Active (HTTP 200) |
| **Market.CSGO Prices** | `market.csgo.com/api/v2/prices/USD.json` | Secondary volume indicator (`mv`) | 60s Edge cache | Free / Public | Active (HTTP 200) |
| **ExchangeRate API** | `open.er-api.com/v6/latest/USD` | Live `USD / TRY / CNY / EUR` conversion rates | 1h Edge cache | Free / Public | Active (HTTP 200) |
| **CS2.sh Historical Archive** | `api.cs2.sh/v1/*` | Optional paid archival Steam/CSFloat orderbooks & sales history | Optional (`env.CS2_SH_API_KEY`) | Paid API key | **Not configured (`HTTP 401`)** — honestly surfaced in `/api/health` |

## 2. Critical Finding: CSFloat vs Skinport Liquidity Gap

Live telemetry proved that Skinport 30-day sales volume is **4.3× to 8.2× smaller** than actual CSFloat sales volume on liquid play skins:

- `AK-47 | B the Monster (Field-Tested)`: CSFloat `1,026 / 30d` vs Skinport `159 / 30d` (`6.5×`)
- `AK-47 | Redline (Field-Tested)`: CSFloat `2,291 / 30d` vs Skinport `279 / 30d` (`8.2×`)
- `Desert Eagle | Printstream (Field-Tested)`: CSFloat `2,990 / 30d` vs Skinport `564 / 30d` (`5.3×`)

In V13.2.1, only 14 items had CSFloat sales graphs in KV, causing exit quantities to fall back to tiny Skinport numbers and severely under-deploying `$300–$5,000` capital. V14 solves this structurally via:
1. Dedicated autonomous `scripts/collect-csfloat.mjs` + `.github/workflows/csfloat.yml` populating `csfloat-data/csfloat.json` every 30 minutes (seeded immediately with 88 top-ranked items, growing to 1,500+ automatically).
2. Conservative calibrated CSFloat liquidity estimation in `liquidity-capacity.js` when a specific item's CSFloat graph has not yet been crawled, clearly flagged as estimated rather than verified.

## 3. HTTP 429 Structural Defenses Implemented

1. **Removed Dead 404 Calls**: Eliminated the retired Steam `itemordershistogram` request from `/api/steam-verify`, cutting per-item Steam HTTP volume by 33%.
2. **Centralized Shared Collection**: Users never query Steam or CSFloat directly; all clients read the shared Cloudflare Edge cache (`/api/market?v=14`).
3. **In-Flight Request Deduplication & SWR**: Concurrent bursts share a single in-flight upstream promise (`inFlightMarketPromise`) with `Cache-Control: public, max-age=60, s-maxage=60, stale-while-revalidate=120`.
4. **Tiered Freshness Windows**:
   - Steam asks: `<15 min` = `LIVE_ASK` (`stSellOrd`), `<6 h` = `RECENT_ASK` (`stRecentAsk`).
   - Steam sales histories: `<6 h` = `EXACT_HIST` (`stHist`), `6–24 h` = `DAILY_HIST` (`stDailyHist`), `>24 h` = expired cleanly.
   - Prevents the V13 bug where a 20-minute GitHub Action vs 15-minute TTL caused `askCount = 0` permanently.
5. **Per-Provider Rate-Limit Budgets & Exponential Backoff**:
   - `collect-csfloat.mjs` inspects `x-ratelimit-remaining` on every response and stops cleanly once remaining drops below `45`.
   - `collector.js` and `collect-steam.mjs` obey `Retry-After` headers, persist cooldown timestamps (`steam-retry.txt`, `csfloat-retry.txt`, KV `retryAt`), escalate backoff exponentially (`30m -> 48m -> 77m -> 123m -> 4h cap`), and log provider telemetry to Cloudflare D1 `provider_health`.
6. **Priority Queue + Adaptive Refresh**: Hot strategy leaders across `$15–$5,000` refresh first (`40m` Steam / `3h` CSFloat), while long-tail catalog items rotate slowly (`12h–18h`).

## 4. Optional Paid Data Providers (Not Activated Without Approval)

If 100% real-time sub-minute Steam & CSFloat depth across all 20,000 items is desired in the future:
- **CS2.sh API**: Already integrated in `src/archive.js`; activating requires setting `CS2_SH_API_KEY` via `wrangler secret put`.
- **PriceEmpire / SteamAnalyst / Buff APIs**: Commercial licensing required; not subscribed or billed in V14.
