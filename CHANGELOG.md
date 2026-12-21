# Changelog

## 13.2.1 - 2026-12-22

- Restore profit-first estimates as a separate mode alongside verified and stress-filtered scans.

## 13.2.0 - 2026-12-21

- Require observed Steam sales, fresh listings, CSFloat exit history and nonnegative stress in the default portfolio scan.
- Limit downside on optional estimates, separate trapped wallet funds and support an optional CS2_SH_API_KEY archive provider.

## 13.1.0 - 2026-12-21

- Compare independent baskets on a separate indicative screen. Preserve strict Steam verification.
- Cross-check reference prices with Waxpeer. Respect collector cooldowns during interactive checks.

## 13.0.0 - 2026-12-21

- Run scheduled market collection on Cloudflare with persistent cursors, per-source cooldowns and a public freshness endpoint.
- Schedule priority Steam observations on GitHub Actions. Compare pairs of cash exits within the same wallet and market limits.

## 12.9.1 - 2026-12-21

- Recheck expired Steam asks for promising sales-backed routes on budget and filter changes.
- Compare smaller allocations and up to ten exits under the verified filter.

## 12.9.0 - 2026-12-21

- Restrict default advisor results to exact Steam USD records with 30-day history, a recent sale and a current listing.
- Match listing buckets by wear, cap exit units at the best visible price and show per-product evidence in the risk panel.
- Publish time-stamped histories from the independent desktop collector.

## 12.8.0 - 2026-12-21

- Use grouped integer lots to search medium budgets across up to five entry and six exit products.
- Compare a higher estimated patient basket alongside the fast basket, including stress, time and Steam coverage.

## 12.7.0 - 2026-12-21

- Scan all eligible single pairs at whole quantities, then simulate the strongest cash matches and diversified shortlist.
- Recheck high premiums against recent Steam and CSFloat sales. Consider additional exits based on actual basket wallet size.
- Explain first-leg, conversion and deployed returns separately in the risk panel.

## 12.6.0 - 2026-12-21

- Refresh Skinport turnover on a separate schedule, validate its age and omit missing volumes in live calculations.
- Expand cash-profit searches for small balances and complementary allocations for large budgets.

## 12.5.0 - 2026-12-21

- Compare estimated cash profit after fees and slippage, excluding residual Steam balances. Preserve single-plan quantity caps across the desk and shared links.
- Size integer lots against sustained demand, avoid overlapping Steam books and compare an additional basket ranked by stressed cash.
- Share the Worker between local and live APIs, refresh Skinport turnover, use dated CSFloat sales and discard missing or expired price evidence.
- Show entry cost, net proceeds, idle wallet funds and sales coverage separately in Turkish and English.

## 12.4.1 - 2026-12-15

- Serve SPREAD tool routes directly on Cloudflare with route-specific canonical and language links.
- Include both language versions of the tracker and add reciprocal sitemap language links.

## 12.4.0 - 2026-12-07

- Show comparable net totals and a separately labeled difference when switching plans.
- Keep case, fast and patient baskets discoverable when no single strategy fits.
- Simplify plan panels and update the About explanation of cash, Steam balances and stress.

## 12.3.0 - 2026-12-07

- Compare balanced, patient and separate half-budget baskets with individual profit and downside figures.
- Wait for the initial price feed before presenting recommendations and label snapshot fallback.

## 12.2.0 - 2026-12-07

- Compare large and partial budget allocations using net dollar profit after slippage, and combine profitable routes with separate order books.
- Expand the search across product counts and allow deeper, consistently liquid markets to take larger lots.
- Show planned cash profit beside the remaining Steam balance.

## 12.1.0 - 2026-12-07

- Support five entry products and ten exit products in the Agent, desk, share links and Tracker.
- Size large baskets and rare items using 30-day and recent turnover without treating a one-day surge as recurring demand.
- Rebalance desk quantities across the selected products and leave excess capital idle when capacity is limited.

## 12.0.1 - 2026-12-03

- Match Steam history to the exact USD item and wear instead of reading adjacent series.
- Retain the verified Vice Minimal Wear sale during Steam outages while the sale is less than seven days old.
- Verify high-premium gloves and knives before recommending their Steam sale. Reject thin histories with listings far above the last sale.

## 12.0.0 - 2026-12-03

- Price single and basket routes with one execution stress model using recent Steam fills, verified asks and visible supply, cash-market spreads and recent CSFloat sales.
- Separate modeled cash proceeds from residual Steam wallet value, show price evidence coverage, and include execution stress in the simulation without assuming current bids guarantee a future exit.
- Use shared market-logo links in Agent plans, desk previews, basket rows and the scanner.

## 11.6.0 - 2026-12-03

- Restore colored strategy badges, item artwork and liquidity details in basket cards.
- Share a visual item row across single and basket strategies with direct Steam and cash marketplace links.
- Keep the mobile header controls inside their horizontal scroll area.

## 11.5.0 - 2026-12-03

- Apply editable baskets from every strategy card and compare alternative exits with the same filters.
- Reserve cash for estimated entry slippage and rank baskets with two-leg price stress.
- Show an instant-exit estimate only when every exit item has a cash-market bid.

## 11.4.0 - 2026-11-27

- Rank single strategies using an adverse two-leg price scenario, including whole-unit exit sizing and a cash reserve.
- Treat missing cash market bids as unknown instead of substituting asking prices.

## 11.3.0 - 2026-11-27

- Use the current Steam lowest listing for purchase sizing when histogram quotes are unavailable.
- Include estimated acquisition slippage in the single-strategy budget check.

## 11.2.1 - 2026-11-27

- Restored the previous page template to fix duplicate controls and broken markup.

## 11.2.0 - 2026-11-27

- Instant cashout calculations require a buy order for the selected cash marketplace.
- Recent Steam order-book asks take precedence over historical reference prices for Steam purchases.
- On-demand Steam verification expires and is preserved across bulk market refreshes.
- Half-Kelly sizing uses simulated gains and losses plus a capital-loss stress observation and can recommend zero allocation.
- Fixed duplicate and malformed markup and aligned the public release and package versions.
