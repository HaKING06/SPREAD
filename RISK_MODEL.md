# SPREAD V14.0 — Risk, Manipulation Guard & Stress-Testing Model

## 1. Root Cause of V13.2.1's Phantom `-$1,562` Stress Loss Bug

In V13.2.1 (`public/js/core/execution-stress.js`), stress testing had two severe accounting flaws:
1. **Unvalued Steam Wallet Balance**: `profitUsd = cashCents - capitalCents` treated any Steam Wallet balance remaining after stress as **$0.00 total loss**. On a `$5,000` plan, if a `-5%` dip prevented buying 1 unit of an expensive `$1,200` exit skin, `$1,180` remained in Steam Wallet and was booked as an immediate `-$1,180` realized loss!
2. **No Dynamic Leg-2 Re-Optimization**: When stressed Steam funds fell just short of a planned high-ticket knife/glove, V13 never re-routed the remaining Steam balance into liquid lower-priced play skins (e.g. `$30–$120` AK-47 / M4A1-S / Deagle skins).
3. **Double Haircut**: Applied buy-order exit discounts AND separate slippage deductions simultaneously.

This flaw caused V13's `stress-filtered` mode (`stress >= -profit`) to reject almost every `$500–$5,000` plan, collapsing `$5,000` down to a `$271` sub-plan earning `$29.92`!

## 2. V14 Accounting Separation & Dynamic Leg-2 Re-Optimization (`risk-engine.js`)

For every stress scenario, V14 computes and reports **eight distinct financial quantities**:

1. `realizedCashUsd` — Idle cash + realized cash proceeds from sold exits.
2. `realizedCashProfitUsd` — Realized cash minus total starting capital.
3. `remainingSteamWalletUsd` — Steam Wallet funds left unspent after planned + fallback exits.
4. `unsoldInventoryValueUsd` — Mark-to-market value of any Leg 1 items unsold under liquidity crunches.
5. `liquidationValueUsd` — Conservative cash liquidation value of remaining Steam Wallet (`70%–86%` via stressed M2) + unsold inventory (`94%` minus sell fee).
6. `unrealizedLossUsd` — Difference between realized cash outcome and total economic portfolio value.
7. `netPortfolioOutcomeUsd` — True economic profit/loss (`realizedCash + liquidationValue - capital`).
8. `estCashoutDays` — Stress-adjusted cycle turnaround duration.

**Dynamic Leg-2 Re-Optimization**: Whenever stressed `remainingSteamWallet >= $3.00`, the stress engine automatically routes remaining Steam funds into disjoint, liquid, lower-priced exit candidates from `exitPool` at stressed prices and records `reoptimizedUnits` and `reoptimizedNames`.

## 3. Ten Named Stress Scenarios

| # | Scenario | Leg 1 Steam Shift | Leg 2 Ask Shift | Leg 2 Cash Shift | Turnover Mult | Extra Days |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `NORMAL` | `0%` | `0%` | `0%` | `1.00×` | `+0d` |
| 2 | `MILD_DIP` | `-2.5%` | `+1.5%` | `-2.0%` | `0.95×` | `+1d` |
| 3 | `MODERATE_DIP` | `-5.5%` | `+3.0%` | `-4.5%` | `0.88×` | `+3d` |
| 4 | `SEVERE_CRASH` | `-11.0%` | `+5.0%` | `-9.5%` | `0.75×` | `+6d` |
| 5 | `LIQUIDITY_CRUNCH` | `-3.5%` | `+2.0%` | `-3.0%` | `0.55×` | `+9d` |
| 6 | `EXTENDED_WAIT` | `-4.0%` | `+2.5%` | `-3.5%` | `0.85×` | `+12d` |
| 7 | `ORDERBOOK_SHIFT` | `-2.0%` | `+4.5%` | `-3.5%` | `0.92×` | `+2d` |
| 8 | `LEG2_ASK_SPIKE` | `0%` | `+7.0%` | `-1.0%` | `0.95×` | `+2d` |
| 9 | `CSFLOAT_EXIT_DROP` | `0%` | `+1.0%` | `-8.0%` | `0.90×` | `+2d` |
| 10 | `COMPOUND_TAIL` | `-9.0%` | `+5.5%` | `-8.5%` | `0.65×` | `+10d` |

## 4. Correlated Student-t Monte Carlo Simulation (500 Trials)

- Uses **fat-tailed Student-t (`df = 5`)** shocks (capturing Valve update/case-drop tail crashes better than Gaussian normal distributions).
- Calibrates per-item 14-day volatility (`sigma14dPct`) from **empirical daily log-return volatility** (`stSigmaDaily`, `cfSigmaDaily`) when available, falling back to category priors (Cases ~9%, Rifles ~11%, Gloves/Knives ~14%).
- Models realistic **cross-leg correlation** (`rho = 0.62`, because broad CS2 market selloffs depress both Leg 1 Steam and Leg 2 CSFloat together) and Buff163 mean-reversion drift.
- Deterministic seeded PRNG ensures identical plans yield reproducible `EV`, `PoP`, `P10`, `P50`, `P90`, `CVaR 5%`, and Risk Grade (`A+ / A / B+ / B / C`).

## 5. Manipulation & Fake-Rise Detection (`manipulation-guard.js`)

Computes 7 empirically calibrated 0–100 sub-scores (no arbitrary placeholder numbers):
1. **`priceStability`**: Exponential decay of `max(|jump24vs30|, |trend7vs30|, 2.2 * madRatio, sigmaDaily / 25)`.
2. **`liquidityQuality`**: Log-scaled sustained daily units + weekly dollar turnover (stripping 1-day pump spikes).
3. **`volumeStability`**: Penalizes single-day volume concentration (`peakDay30 / sold30d`) and low effective active-day entropy (`stEffDays30`).
4. **`manipulationRisk`** (0 = clean, 100 = trap): Flags `FAKE_RISE`, `PUMP_VOLUME_SPIKE`, `PHANTOM_ASK`, `DOWNTREND_CRASH`, `OVER_BUFF163`, `STEAM_WAX_DIVERGENCE`, `CRAFT_OUTLIER`, `THIN_BOOK`, `LOW_DEMAND_CAPSULE`, `PATTERN_SENSITIVE`.
5. **`marketDepthQuality`**: Active CSFloat listing depth + bid/ask spread tightness.
6. **`dataReliability`**: Strictly proportional to verified empirical inputs (`stHist`, `stLiveAsk`, `cfHist`, `cfLiveFloor`, `waxSteam` agreement).
7. **`executionConfidence`**: Weighted composite of all six dimensions above.

## 6. Walk-Forward Backtesting & Honesty Policy (`backtest-engine.js`)

- Recommendations across reference budgets (`$50, $150, $300, $900`) and active item prices are logged into Cloudflare D1 (`spread-intel`) by the 24/7 Worker cron.
- Evaluation strictly filters `snapshot.observedAt > recommendation.createdAt && snapshot.observedAt <= createdAt + horizonDays` (**mathematically zero look-ahead leakage**).
- Until `>= 30` matured 14-day cycles accumulate (`>= 200` for ML eligibility), `/api/backtest` honestly reports `modelReadiness = "COLLECTING"` and keeps deterministic quantitative optimization active — never fabricating AI accuracy scores.
