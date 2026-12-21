# SPREAD V14.0 — Live Production Verification Report (`https://spread.haking.tr`)

- **Test Date**: 2026-12-21 / 2026-12-22 UTC
- **Production URL**: `https://spread.haking.tr`
- **Deployed Git Commit**: `a20daa8` (Cloudflare Worker Version `e5e8cf5b-5a5c-41fe-a8c7-0d1f6eeee21c`)
- **Real Trades Executed**: None (strictly read-only live verification)

## 1. Live Production API Endpoints

| Endpoint | HTTP | Latency | Live Response Highlights |
| --- | :---: | :---: | --- |
| `GET /api/health` | `200` | `423 ms` | `version: "14.0.0"`, `d1Configured: true`, `archiveConfigured: false`, `steamTotal: 1,402` (`1,018` <6h, `1,402` <24h), `csfloatTotal: 90` |
| `GET /api/backtest` | `200` | `251 ms` | `configured: true`, `modelReadiness: "COLLECTING"`, `totalLoggedRecommendations: 0` (newly provisioned D1 `spread-intel`) |
| `GET /api/collector` | `200` | `383 ms` | `version: "14.0.0"`, `totalSteamFeed: 1,402`, `totalCsfloatFeed: 90` |
| `GET /api/fx` | `200` | `205 ms` | `USD: 1`, `TRY: 51.39`, `CNY: 6.71`, `EUR: 0.936` |
| `GET /api/market?v=14` | `200` | `976 ms` (MISS) | `5,639` live items, `historyCount: 1,018`, `dailyHistoryCount: 384`, `recentAskCount: 1,016`, `csfloatHistoryCount: 90` |

## 2. Live 13-Budget Strategy Verification on Production Data

| Budget | Suite Time | `SPREAD_AI` Net Cash (ROI) | `MAX_NET_PROFIT` | `SAFE_HAVEN` | `PATIENT_HIGH_PROFIT` | Moderate Stress (-5.5%) | Steam Sales Cov. | CSFloat Exit Cov. |
| ---: | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **$15** | 603ms | +$4.72 (+31.5%) | +$4.99 | +$1.77 | +$5.14 | +$0.84 | 0% | 94% |
| **$25** | 689ms | +$7.27 (+29.1%) | +$8.19 | +$2.94 | +$8.34 | +$2.32 | 100% | 98% |
| **$50** | 773ms | +$14.60 (+29.2%) | +$15.18 | +$6.26 | +$15.89 | +$3.44 | 40% | 98% |
| **$100** | 891ms | +$26.01 (+26.0%) | +$28.32 | +$13.40 | +$29.44 | +$5.71 | 65% | 14% |
| **$150** | 1,153ms | +$35.30 (+23.5%) | +$36.24 | +$20.23 | +$53.67 | +$7.93 | 76% | 41% |
| **$300** | 1,311ms | +$59.25 (+19.8%) | +$63.50 | +$30.36 | +$109.75 | +$14.62 | 99% | 20% |
| **$500** | 1,149ms | +$89.36 (+17.9%) | +$89.36 | +$44.32 | +$182.52 | +$9.67 | 51% | 28% |
| **$750** | 999ms | +$112.62 (+15.0%) | +$113.50 | +$59.71 | +$262.66 | -$1.50 | 80% | 22% |
| **$900** | 1,052ms | +$134.77 (+15.0%) | +$134.77 | +$69.59 | +$298.44 | -$3.46 | 83% | 11% |
| **$1,000** | 1,093ms | +$143.72 (+14.4%) | +$143.72 | +$73.65 | +$334.31 | +$1.04 | 85% | 4% |
| **$1,500** | 1,325ms | +$174.47 (+11.6%) | +$175.19 | +$73.96 | +$492.73 | -$41.23 | 100% | 15% |
| **$2,000** | 1,470ms | +$216.89 (+10.8%) | +$216.89 | +$71.24 | +$599.44 | -$78.83 | 100% | 10% |
| **$5,000** | 2,153ms | +$319.45 (+6.4%) | +$327.24 | +$73.96 | +$956.83 | -$201.17 | 74% | 11% |

## 3. Direct Upstream Steam & CSFloat Listing Spot-Check (`$50`, `$150`, `$300`, `$900` Picks)

| Recommended Item | SPREAD V14 Feed | Direct Live CSFloat | Direct Live Steam (`priceoverview`) | Verdict |
| --- | --- | --- | --- | :---: |
| **Stockholm 2021 Legends Sticker Capsule** | CF `$0.62` (`q=1,703`) → Steam `$0.94` (`30d=6,537`) | Ask `$0.62`, `q=1,703`, `7d=578`, `30d=3,190`, `med7=$0.63` | Low `$0.94`, Median `$0.94`, `24h=325` | **EXACT MATCH** |
| **Shanghai 2024 Legends Autograph Capsule** | CF `$0.15` (`q=1,835`) → Steam `$0.23` (`30d=16,071`) | Ask `$0.15`, `q=1,835`, `7d=3,452`, `30d=5,426` | Low `$0.23`, Median `$0.23`, `24h=216` | **EXACT MATCH** |
| **Rio 2022 Challengers Sticker Capsule** | CF `$0.12` (`q=775`) → Steam `$0.19` | Ask `$0.12`, `q=775`, `30d=1,390`, `med7=$0.12` | Low `$0.18`, Median `$0.18`, `24h=596` | **MATCH (±$0.01)** |
| **MP9 \| Featherweight (Factory New)** *(Leg 2)* | Steam `$0.65` → CF `$0.65` (`q=149`) | Ask `$0.65`, `q=149`, `7d=63`, `30d=288` | Low `$0.64`, Median `$0.65`, `24h=41` | **EXACT MATCH** |

## 4. Live Browser QA & Responsive Audit (`1280px`, `768px`, `390px`)

### First Pass Issues Found & Immediately Fixed (Commit `a20daa8`)
1. **Stress Drawer `Days` & `Liquidation` field names** (`v14-advisor-panel.js`): Fixed `sc.estCashoutDays -> sc.estimatedDays` and `sc.liquidationValueUsd -> sc.estimatedLiquidationValueUsd`, plus added strict regression assertions in `scripts/verify-v14.mjs`.
2. **Telemetry Bar Steam 24h DB Total**: Summed `historyCount + dailyHistoryCount` so live UI displays `1,402` instead of only the `6–24h` bucket (`384`).
3. **Tablet (`768px`) Header Button Clipping**: Added `@media (min-width: 640px) and (max-width: 1024px)` flex wrapping so `Vault / JSON`, `Support`, `?`, and `◐` wrap cleanly onto row 2 within `760px`.

### Post-Fix Re-Verification Results (All PASS)
- **Desktop (`1280×900`)**: `0` broken assets/images, `12/12` positive strategy cards across `$50/$300/$900/$5,000`, `Steam Sales DB: 1402`, `CSFloat Sales DB: 90`, 5-Scenario Price drawer & 10-Scenario Stress drawer (`Liquidation` `$0.00–$2.15`, `Days` `~17d–~29d`, zero `undefined`/`NaN`), Load Plan to Desk updated KPIs + 11 skin images + 46 market links cleanly.
- **Tablet (`768×1024`)**: `html`/`header` width `760px` (`<= 768px`), 2-column strategy card grid, `0` clipped header buttons (`clippedBtns768: []`).
- **Mobile (`390×844`)**: `html`/`body` width `382.4px` (`<= 390px`), 1-column strategy card stack, 2-column KPI grid, internal horizontal scroll on `.v14-table-scroll` drawers without pushing page width past `390px`, clean fixed bottom thumb navigation.
- **Security / CSP**: Only external console notice was Cloudflare's optional auto-injected `beacon.min.js` being cleanly blocked by SPREAD's strict `script-src 'self'` CSP header — confirming zero third-party script execution.
