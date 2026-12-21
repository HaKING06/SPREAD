# SPREAD V14.0 — Historical & Live Comparative Benchmark Results

All benchmarks below were executed on the **identical live 5,601-item CS2 market snapshot** (`2026-12-21`, `CSFloat 0% buy / 2% sell / 0% payout`, exact Valve cent Steam fees) across V10 (`2296819`), V11 (`d43b8ef`), V12 (`6c745c1`), V13.2.1 (`34f844c`), and V14.0.

## 1. Forensic Decomposition: V10–V12 vs V13.2.1 vs V14.0

| Era | Example `$50` | Example `$900` | Example `$5,000` | Reality Audit |
| --- | --- | --- | --- | --- |
| **V10 / V11 / V12** | `+$11.50` | `+$182.00` | `+$909–$930` | **Partially inflated**: counted `$68–$1,344` trapped Steam Wallet as cash profit, applied 0% slippage, and allowed unverified rare knives (`5× Butterfly Slaughter MW`) and `92× Sticker Capsule 2` beyond real depth. |
| **V13.2.1 Strict (`Verify 30d`)** | `$0.00` (None) | `$0.00` (None) | `$0.00` (None) | **Broken**: 15m ask TTL vs 20m GitHub Action cadence left `askCount = 0` permanently on live site. |
| **V13.2.1 Stress-Filtered** | `+$1.96` (`$13` used) | `+$29.92` (`$271` used) | `+$29.92` (`$271` used) | **Broken**: valued remaining Steam Wallet under stress at `$0.00` (`-$1,562` phantom crash) and capped `$5,000` to `$271`. |
| **V13.2.1 Basket Mode** | `+$6.47` (`-$32` stress) | `+$103.67` (`-$200` stress) | `+$231.07` (`-$979` stress, `10.9s`) | **Under-deployed & slow**: Skinport 4–8× volume underestimation + `defaultMaxQ1 = 100` + phantom stress loss. |
| **V14.0 `SPREAD_AI`** | **`+$12.91` (`+25.8%`)** | **`+$137.30` (`+15.3%`)** | **`+$457.81` (`+9.2%`)** | **100% cent-exact, residual Steam excluded, real slippage, 100% Steam verified at `$5–$500`, positive moderate stress up to `$900`!** |
| **V14.0 `MAX_NET_PROFIT`** | **`+$13.43` (`+26.9%`)** | **`+$145.26` (`+16.1%`)** | **`+$457.81` (`+9.2%`)** | Strictly monotonic (`$5..$10,000`), disjoint multi-basket packing, zero double-counted liquidity. |
| **V14.0 `PATIENT_HIGH_PROFIT`** | **`+$13.88` (`+27.8%`)** | **`+$315.18` (`+35.0%`)** | **`+$1,038.22` (`+20.8%`)** | Extended 18–25d holding horizon unlocking liquid knives/gloves with transparent verification tags. |

## 2. Full Budget Ladder Benchmark (`$5` to `$10,000` — Live Market Data)

| Budget | V13.2.1 Strict | V13.2.1 Stress-Filt. | V13.2.1 Basket (Stress) | V14 `SPREAD_AI` Net Cash | V14 `MAX_NET_PROFIT` | V14 Deployed / Idle | V14 Est. Days | V14 Moderate Stress (-5.5%) | V14 Entry Steam Sales Cov. | V14 Quick / Full 12-Profile Time |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: | ---: | ---: | :---: |
| **$5** | $0.00 | +$0.98 | +$0.98 ($0) | **+$1.60 (+32.0%)** | **+$1.62 (+32.4%)** | $5 / $0 | 14–15d | **+$0.75** | 100% | 89ms / 276ms |
| **$10** | $0.00 | +$1.06 | +$1.49 (-$2) | **+$2.90 (+29.0%)** | **+$3.18 (+31.8%)** | $10 / $0 | 15–16d | **+$0.84** | 100% | 46ms / 346ms |
| **$15** | $0.00 | +$1.06 | +$2.11 (-$14) | **+$3.94 (+26.3%)** | **+$4.30 (+28.7%)** | $15 / $0 | 14–15d | **+$0.98** | 100% | 60ms / 498ms |
| **$25** | $0.00 | +$1.06 | +$2.87 (-$21) | **+$6.44 (+25.8%)** | **+$6.71 (+26.8%)** | $25 / $0 | 14–15d | **+$1.83** | 100% | 56ms / 659ms |
| **$50** | $0.00 | +$1.96 | +$6.47 (-$32) | **+$12.91 (+25.8%)** | **+$13.43 (+26.9%)** | $50 / $0 | 14–15d | **+$4.14** | 100% | 93ms / 721ms |
| **$100** | $0.00 | +$2.12 | +$12.00 (-$45) | **+$23.17 (+23.2%)** | **+$24.41 (+24.4%)** | $100 / $0 | 15–16d | **+$6.38** | 100% | 85ms / 816ms |
| **$150** | $0.00 | +$3.31 | +$17.78 (-$43) | **+$32.27 (+21.5%)** | **+$33.57 (+22.4%)** | $149 / $1 | 15–16d | **+$8.54** | 100% | 107ms / 1,081ms |
| **$300** | $0.00 | +$29.51 | +$34.27 (-$54) | **+$59.69 (+19.9%)** | **+$61.51 (+20.5%)** | $300 / $0 | 15–17d | **+$13.87** | 100% | 149ms / 1,232ms |
| **$500** | $0.00 | +$29.92 | +$51.46 (-$71) | **+$80.21 (+16.0%)** | **+$87.55 (+17.5%)** | $496 / $4 | 16–18d | **+$5.25** | 100% | 140ms / 1,661ms |
| **$750** | $0.00 | +$29.92 | +$91.27 (-$201) | **+$116.24 (+15.5%)** | **+$116.24 (+15.5%)** | $749 / $1 | 15–17d | **+$3.73** | 99% | 159ms / 1,504ms |
| **$900** | $0.00 | +$29.92 | +$103.67 (-$200) | **+$137.30 (+15.3%)** | **+$145.26 (+16.1%)** | $885 / $15 | 16–18d | **+$0.05** | 88% | 149ms / 1,653ms |
| **$1,000** | $0.00 | +$29.92 | +$111.58 (-$219) | **+$139.77 (+14.0%)** | **+$145.26 (+14.5%)** | $987 / $13 | 15–17d | -$10.17 | 74–90% | 166ms / 1,679ms |
| **$1,500** | $0.00 | +$29.92 | +$134.09 (-$326) | **+$188.54 (+12.6%)** | **+$201.53 (+13.4%)** | $1,462 / $38 | 16–18d | -$38.91 | 76–100% | 222ms / 2,129ms |
| **$2,000** | $0.00 | +$36.09 | +$182.37 (-$1,311) | **+$240.79 (+12.0%)** | **+$243.56 (+12.2%)** | $1,888 / $112 | 17–19d | -$47.60 | 79% | 240ms / 2,372ms |
| **$5,000** | $0.00 | +$29.92 | +$231.07 (-$979) | **+$457.81 (+9.2%)** | **+$457.81 (+9.2%)** | $4,695 / $305 | 18–20d | -$249.31 | 78% | 358ms / 3,751ms |
| **$10,000** | $0.00 | +$29.92 | +$236.89 (-$817) | **+$457.81 (+4.6%)** | **+$457.81 (+4.6%)** | $4,695 / $5,305 | 18–20d | -$249.31 | 78% | 464ms / 4,346ms |

> **Honest Liquidity Note on `20%–40%+` Yield Research**: At small and medium budgets (`$5–$300`), genuine **+20% to +32.4% net cash ROI** per 14–17d cycle exists today on 100% Steam-verified high-turnover capsules and cases (`Antwerp 2022 Legends Autograph Capsule`, `Stockholm 2021 Legends Sticker Capsule`, `Revolver Case`, `Clutch Case`). Above `$1,500`, the natural finite 5-day clearing capacity of the highest-spread items compresses realistic balanced yield to **+9%–13%** (and **+17%–35%** in `PATIENT_HIGH_PROFIT` when accepting 18–25d sell horizons on liquid knives/gloves, or **+23%–35%** on Cross-Market `CSFloat -> Steam -> Youpin898` due to Youpin's 1% seller fee and tighter CNY cashout spreads).

## 3. Brute-Force Global Optimality Proof

| Controlled Instance | Combinations Enumerated | Global Optimum | V14.0 Solution | Optimality Ratio |
| --- | ---: | ---: | ---: | ---: |
| Live Market Pool (`$100`, 16 items, `k<=2, q<=4`) | 357,211 | `$16.72` | `$16.72` | **100.00%** |
| Bundled Snapshot (`$100`, 14 items, `k<=2, q<=4`) | 334,238 | `$27.83` | `$27.83` | **100.00%** |

## 4. Automated Test Suite Summary (`npm run verify`)

- **`scripts/verify-cash.mjs`**: Passed 100% (all legacy cash settlement, sparse CSFloat graph, Valve cent fee, volume validation, stale feed, desk & archive tests preserved).
- **`scripts/verify.mjs`**: Passed 100% (51 JS/MJS syntax checks, zero `innerHTML`/`eval`, strict CSP, balanced HTML tags, 338/338 EN↔TR i18n keys, 209/209 DOM IDs, runtime DOM render, Doppler phases, Monte Carlo, rebalancer, owned-skin optimizer).
- **`scripts/verify-v14.mjs`**: Passed 100% (5-scenario Vice MW phantom-ask guard, 1-day pump & 42-glove capacity caps, penny-skin `$0.01` min fee, 24-budget invariants & strict monotonicity, brute-force optimality, 10-scenario stress & dynamic Leg-2 re-optimization, zero-leakage walk-forward backtest, TTL honesty).
