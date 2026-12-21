# SPREAD V14.0 — Profit Calculation & Joint Optimization Engine

## 1. Exact Integer-Cent Financial Accounting

All cash and Steam Wallet flows inside `public/js/core/v14-optimizer.js` are computed in **integer cents** (`1 USD = 100 cents`) to eliminate floating-point drift and ensure every fee is deducted **strictly once**:

1. **Leg 1 Acquisition Cost**:
   - Effective unit buy cost: `effBuyCents = ceil(buyUsd * (1 + buyFeePct / 100) * 100)`
   - Category-calibrated acquisition slippage (`computeSlippagePct`): flat-floor commodities (cases/capsules) use minimal multi-listing slippage (`0.2%–1.5%`), play skins scale smoothly with order depth, and thin rare knives use steeper impact curves.
   - `entryCostCents = qty * effBuyCents + ceil(spentCents * buySlipPct / 100)`
   - **Hard Constraint**: `sum(entryCostCents) <= capitalCents` (zero budget overrun).
2. **Leg 1 Steam Proceeds (Exact Valve Cent Solver)**:
   - Valve charges `max($0.01, floor(buyerCents * 0.05))` Steam fee + `max($0.01, floor(buyerCents * 0.10))` CS2 fee per item.
   - `netSteamCents = qty * floor(calcNetSteamUsd(steamSellUsd) * 100)`.
   - Never uses naive `÷ 1.15` when `EXACT_VALVE` mode is active, catching the `$0.03 -> $0.01` (`66.67%`) minimum-fee trap automatically.
3. **Leg 2 Steam Purchase & Orderbook Stepping**:
   - Uses real multi-level Steam ask ladders (`stAskLevels` / `stRecentLevels`) via `computeOrderbookFillCents` when available, otherwise `qty * ceil(steamBuyUsd * 100)`.
   - **Hard Constraint**: `sum(steamCostCents) <= sum(netSteamCents)` (zero Steam Wallet overrun).
4. **Leg 2 Cashout & Minimum Seller Fee Enforcement**:
   - Marketplace seller fee enforces exact `$0.01` minimum when `sellFeePct > 0`: `marketFeeCents = max(1, ceil(grossSellCents * sellFeePct / 100))` — completely eliminating penny-skin `$0.06 -> $0.07` zero-fee illusions.
   - Withdrawal fee (if configured) applies strictly once after marketplace fee: `withdrawFeeCents = ceil(afterMarketFee * withdrawFeePct / 100)`.
   - Exit slippage applies strictly once (never double-deducted on buy-order exits).
5. **True Realizable Net Cash Profit**:
   - `cashOnlyProfitCents = totalNetExitCashCents - entryCostCents`
   - `idleCashCents = capitalCents - entryCostCents`
   - `leftoverSteamCents = totalNetSteamCents - totalSteamUsedCents` (**strictly excluded from cash profit** and displayed transparently as a separate Steam remainder).
   - `endCashCents = capitalCents + cashOnlyProfitCents`

## 2. Five-Scenario Clearing-Price Model (`pricing-engine.js`)

Active listing prices are never assumed to execute instantly. For every item, V14 computes 5 monotonically ordered clearing scenarios (`instant <= fast <= realistic <= patient <= optimistic`):

| Scenario | Construction | Intended Use |
| --- | --- | --- |
| **1. Instant** | Steam highest buy-order (`stBuyOrd` / `stRecentBid`), or `q15` / conservative bid estimate | Immediate liquidity floor |
| **2. Fast** | `min(ask, q25, ewma * 0.985)` | `FAST_CASH` (14–16d target) |
| **3. Realistic** | MAD-trimmed EWMA + 7d/30d weighted median + recent fill anchor, strictly capped by `min(ask, actual clearing + spread tolerance)` | Default (`SPREAD_AI`, `MAX_NET_PROFIT`, `SAFE_HAVEN`) |
| **4. Patient** | `min(ask, max(realistic, q75))` | `PATIENT_HIGH_PROFIT` (18–26d target) |
| **5. Optimistic** | Active ask ceiling / `q85` (never used for default profit projections) | Informational upside bound |

Example validation (`★ Sport Gloves | Vice MW`: CSFloat `$815`, Steam Ask `$1,422`, Actual Recent Sale `$1,050`): V14 computes `realisticUsd = $1,060.58` and raises `PHANTOM_ASK`, preventing the `$1,422` illusion.

## 3. Joint Two-Leg Optimization Algorithm (`v14-optimizer.js`)

V13 pruned entries and exits independently to a narrow top-10 list and capped `defaultMaxQ1 = 100`, leaving up to 88% of `$5,000` idle and missing high-value combinations.

V14 replaces this with a 4-stage joint solver:
1. **Full-Catalog `O(N)` Pass**: Evaluates all ~5,600+ catalog items in `<15ms`, computing 5-scenario prices, 7 quality/manipulation metrics, and dynamic Leg 1/Leg 2 capacities.
2. **Multiple-Choice Knapsack DP on Leg 1 (Reachable-Horizon Quantization)**:
   - Clamps the DP horizon to `dpHorizonCents = min(capitalCents, sumTopMaxK1CostCents)` so large budgets (`$5,000–$10,000`) retain fine bin resolution instead of wasting bins on unreachable capital.
   - Combines high-margin low-qty items with deep liquid cases/capsules using logarithmic lot ladders.
3. **Exact Disjoint Leg 2 Exit Knapsack + Local Search Polish + Entry Trimming**:
   - Solves Leg 2 over `validExits \ Leg1Keys` (strictly zero orderbook overlap!) via 180-bin MCKP DP + greedy `+1 unit` marginal polish.
   - `trimExcessEntryUnits` automatically trims redundant Leg 1 units that only generate stranded Steam Wallet cents.
4. **Monotonic Checkpoint Seeding & Disjoint Multi-Basket Residual Packing**:
   - Evaluates checkpoint seeds (`$300, $1,000, 35%, 50%, 65%`, plus nearby checkpoints) and chains residual idle cash into **independent disjoint sub-baskets** sharing a global `occupied` orderbook set (zero shared-liquidity double counting!).
   - Guarantees strict budget monotonicity: any executable solution found at budget `b < B` remains available at `B`.
5. **V13 Regression Protection Shield**:
   - `constraints.regressionCandidates` allows passing any legacy V13 plan into the V14 candidate pool (re-evaluated through V14's exact cent-ledger and capacity guards) so valid historical opportunities are never lost.

## 4. Twelve Distinct Strategy Profiles (`strategy-profiles.js`)

1. **`SPREAD_AI`** — Risk/speed/reliability-weighted balanced optimum (`manipulationRisk <= 34`, `liquidityQuality >= 50`, rare-item verification gate).
2. **`MAX_NET_PROFIT`** — Maximum executable net cash dollars across the full budget (mathematically dominates `>= SPREAD_AI`).
3. **`HIGH_YIELD`** — Highest net ROI % per deployed dollar (with meaningful minimum deployment weighting to avoid tiny dust bets).
4. **`SAFE_HAVEN`** — Blue-chip non-rare items (`liquidityQuality >= 68`, `priceStability >= 70`, `volumeStability >= 65`, `manipulationRisk <= 20`).
5. **`FAST_CASH`** — Uses `fast` clearing prices and `targetSellDays = 2` (`daily >= 8` entry, `>= 5` exit) for 14–15 day turnaround.
6. **`CASE_ARBITRAGE`** — High-volume CS2 cases on Leg 1 with optimal multi-asset cashout.
7. **`CASE_TO_SKIN`** — Cases on Leg 1 -> Blue-chip play skins (Rifles/Pistols) on Leg 2.
8. **`SKIN_TO_CASE`** — Reverse route: Play skins/knives on Leg 1 -> high-volume cases/capsules on Leg 2.
9. **`PATIENT_HIGH_PROFIT`** — Extended 18–26d horizon (`targetSellDays = 10`, `patient` clearing price) unlocking high-margin knives & gloves.
10. **`LOW_FRICTION`** — Hard limit of `<= 8` buys and `<= 8` exits (`maxK1 <= 3, maxK2 <= 3`) for minimal trade confirmations.
11. **`OPPORTUNITY_HUNTER`** — High-alpha wider spreads (`>= 20%` Leg 1), transparently tagged `⚠ Verify Listings First`.
12. **`DYNAMIC_MULTI_BASKET`** — Explicitly diversified disjoint multi-basket portfolio (`up to 6 entries / 8 exits`).

## 5. Controlled Brute-Force Optimality Verification

`solveBruteForceExact` exhaustively enumerates every integer combination on controlled 14–16 item instances (`334,000+` to `357,000+` combinations). Across both live market and bundled snapshot proofs, V14 achieved **100.00% of the true global optimum** (`$16.72 / $16.72` live, `$27.83 / $27.83` snapshot). Note: on the full 5,600-item universe, V14 uses quantized MCKP DP + beam/sub-basket search (a high-precision heuristic, not a mathematical global-optimality certificate over all `5600^k` integer tuples).
