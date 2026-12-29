# Changelog

All notable changes to **SPREAD** (`https://spread.haking.tr`) are documented here.

## [14.3.1] — 2026-12-29

- Keep the two-minute collector independent of six-hour strategy calculations. Preserve provider batches, cooldowns and price freshness rules.
- Generate the filtered collector name index at build time. Run the existing four-budget simulation in GitHub Actions and authenticate D1 ingestion with GitHub OIDC.

## [14.0.0] — 2026-12-22 — Next Generation SPREAD Agent

### Added
- **5-Scenario Clearing-Price Engine** (`public/js/core/pricing-engine.js`): Computes `Instant`, `Fast`, `Realistic` (MAD-trimmed EWMA + 7d/30d weighted median), `Patient`, and `Optimistic` clearing prices with uncertainty and data-quality metadata.
- **Manipulation & Fake-Rise Guard** (`public/js/core/manipulation-guard.js`): 7 empirically calibrated 0–100 quality metrics and 10 anomaly flags (`FAKE_RISE`, `PUMP_VOLUME_SPIKE`, `PHANTOM_ASK`, `DOWNTREND_CRASH`, `OVER_BUFF163`, `STEAM_WAX_DIVERGENCE`, `CRAFT_OUTLIER`, `THIN_BOOK`, `LOW_DEMAND_CAPSULE`, `PATTERN_SENSITIVE`).
- **Dynamic Liquidity & Capacity Engine** (`public/js/core/liquidity-capacity.js`): Category-calibrated slippage, multi-level Steam orderbook stepping, sustained demand stripping 1-day spikes, strict rare-item caps (eliminating 42-glove bugs), and removal of arbitrary `defaultMaxQ1 = 100` limits on high-volume cases.
- **Joint Two-Leg Integer-Cent Optimizer & Dynamic Multi-Basket Splitter** (`public/js/core/v14-optimizer.js`): Full-catalog `O(N)` pass, Reachable-Horizon Multiple-Choice Knapsack DP, Exact Disjoint Leg 2 Exit Knapsack, Entry Trimming, Monotonic Checkpoint Seeding (`$5..$10,000`), Equal/Unequal Disjoint Sub-Basket Chaining (`$1,000 × 5`, `$450 + $450`, etc.), V13 Regression Protection Shield, and Exhaustive Brute-Force Exact Verifier (`100.00%` optimality on controlled benchmarks).
- **12 Distinct Strategy Profiles & 4-Route Cross-Market Scanner** (`public/js/core/strategy-profiles.js`): `SPREAD_AI`, `MAX_NET_PROFIT`, `HIGH_YIELD`, `SAFE_HAVEN`, `FAST_CASH`, `CASE_ARBITRAGE`, `CASE_TO_SKIN`, `SKIN_TO_CASE`, `PATIENT_HIGH_PROFIT`, `LOW_FRICTION`, `OPPORTUNITY_HUNTER`, `DYNAMIC_MULTI_BASKET`, plus `CSFloat ↔ Steam ↔ Youpin898` cross-route comparison.
- **10-Scenario Professional Stress Suite & Dynamic Leg-2 Re-Optimization** (`public/js/core/risk-engine.js`): Separates realized cash, remaining Steam wallet, unsold inventory, and conservative liquidation value; dynamically re-optimizes unaffordable Leg 2 exits into liquid alternatives; includes 500-trial Correlated Student-t (`df=5`) Monte Carlo simulation.
- **24/7 Autonomous CSFloat Collector & Cloudflare D1 Intelligence** (`scripts/collect-csfloat.mjs`, `.github/workflows/csfloat.yml`, `src/d1-store.js`, `migrations/0001_v14_intel.sql`): Dedicated `csfloat-data` branch synced every 30m respecting `x-ratelimit-remaining`, Cloudflare D1 database `spread-intel` (EEUR), `/api/health`, `/api/backtest`, and walk-forward zero-leakage backtesting (`public/js/core/backtest-engine.js`).
- **V14 Strategy Intelligence Studio UI** (`public/js/views/v14-advisor-panel.js`): Two-phase non-blocking Web Worker (`<150ms` quick estimate -> full 12-profile suite), frozen snapshot consistency (eliminates F5 profit-drop flicker), explicit Total vs Delta labeling, expandable analysis drawers, and full 390px / 768px mobile responsiveness.
- **Comprehensive V14 Verification Suite** (`scripts/verify-v14.mjs`): Unit, property-based 24-budget invariants, monotonicity, brute-force optimality, stress re-optimization, and zero-leakage backtest proofs.

### Fixed
- **Phantom Stress Loss Bug (`-$1,562`)**: Fixed V13's accounting bug that valued remaining Steam Wallet under stress at `$0.00` and failed to re-optimize Leg 2 exits.
- **Zero-Result Strict Mode (`0%` Steam Coverage)**: Fixed 15-min ask TTL vs 20-min GitHub Action cadence mismatch by introducing tiered freshness windows (`LIVE_ASK < 15m`, `RECENT_ASK < 6h`, `EXACT_HIST < 6h`, `DAILY_HIST 6–24h`) and expanding `collect-steam.mjs` retention from 6h to 24h.
- **4×–8× CSFloat Liquidity Underestimation**: Added autonomous prioritized CSFloat sales-graph collection (`csfloat-data`) instead of relying solely on Skinport volume.
- **Dead Valve HTTP 404 Call**: Removed retired Steam `itemordershistogram` request from `/api/steam-verify`, reducing Steam upstream quota burn by 33%.
- **Penny-Skin Zero-Fee Artifact**: Enforced exact `$0.01` minimum marketplace seller fee on sub-`$0.50` items.
- **F5 Initial Profit-Drop Flicker**: Calculations run over a consistent live snapshot token with monotonic Web Worker sequence IDs.

### Preserved (Regression Protection)
- All V13 engines (`math-engine.js`, `basket-optimizer.js`, `portfolio.js`, `execution-stress.js`, `sale-capacity.js`), existing DOM visual identity, dark/light themes, skin artwork, Steam/CSFloat logos, Vault JSON backups, and all 338 EN/TR i18n keys remain intact and verified (`verify-cash.mjs` + `verify.mjs` 100% passing).

## [13.2.1] — Previous Release
- Strict Steam/CSFloat sales verification, Cloudflare Worker KV collector, optional `CS2_SH_API_KEY` archive integration, and stress-filtered portfolio screening.
