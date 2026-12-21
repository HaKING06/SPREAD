import { getSaleCapacity, hasCurrentFloatHistory, hasCurrentSteamHistory, isCurrentQuote } from './sale-capacity.js';

const HOUR_MS = 3600000;
const WEEK_MS = 7 * 24 * HOUR_MS;
const ASK_TTL_MS = 15 * 60 * 1000;
const cents = (usd) => Math.round(usd * 100);
const floorCents = (usd) => Math.floor(usd * 100 + 1e-8);
const positive = (value) => Number.isFinite(Number(value)) && Number(value) > 0;

export function hasCurrentSteamAsk(item, now = Date.now()) {
  return positive(item?.stSellOrd) && isCurrentQuote(item.stAskVerifiedAt, now, ASK_TTL_MS);
}

function lowestRecentSale(item, now) {
  let lowest = Infinity;
  if (!hasCurrentSteamHistory(item, now) || !Array.isArray(item.stSales) || !(item.st7 > 0)) return lowest;
  for (const sale of item.stSales) {
    if (positive(sale?.p) && (sale.q == null || positive(sale.q)) && isCurrentQuote(sale.t * 1000, now, WEEK_MS)) {
      lowest = Math.min(lowest, Number(sale.p));
    }
  }
  return lowest;
}

// Reprice the full cycle using observed depth and turnover when available.
// The residual Steam wallet is valued separately from executable cash proceeds.
export function evaluateExecutionStress({
  entryLines, exitLines, capitalUsd, idleCashUsd, buyReserveUsd = 0,
  marketplace, useBuyOrderForLeg2, netSteam, now = Date.now()
}) {
  let observedEntryUsd = 0;
  let observedExitUsd = 0;
  let observedCashUsd = 0;
  let entryUsd = 0;
  // Integer cents prevent spending more than the Steam wallet on a partial fill.
  const steamCents = entryLines.reduce((sum, { item, qty, unitSteamUsd, spentUsd }) => {
    const recent = lowestRecentSale(item, now);
    const hasSales = Number.isFinite(recent);
    entryUsd += spentUsd;
    if (hasSales) observedEntryUsd += spentUsd;
    const weekly = hasSales && item.st30 != null
      ? Math.min(item.st7, getSaleCapacity(item, marketplace, 1, now).daily * 7) : item.st7;
    const flowPressure = hasSales ? Math.min(0.06, qty / Math.max(1, weekly) * 0.06) : 0;
    const saleAnchor = Math.min(unitSteamUsd, recent, hasCurrentSteamAsk(item, now) ? item.stSellOrd : Infinity);
    const salePrice = Math.max(1, floorCents(saleAnchor * (1 - (hasSales ? 0.05 : 0.08) - flowPressure)));
    return sum + qty * floorCents(netSteam(salePrice / 100));
  }, 0);

  const steamCommitment = exitLines.reduce((sum, line) => sum + line.qty * line.unitSteamUsd, 0);
  let wallet = steamCents;
  let cash = 0;
  let exitQty = 0;
  let weightedConversion = 0;
  const unfilled = [];
  for (const { item, qty, unitSteamUsd, unitSellUsd, unitNetSellUsd, slippageUsd = 0 } of exitLines) {
    if (qty <= 0 || unitSteamUsd <= 0 || unitSellUsd <= 0) continue;
    const share = qty * unitSteamUsd / steamCommitment;
    const hasAsk = hasCurrentSteamAsk(item, now);
    const depth = hasAsk && positive(item.stSellCnt) ? Math.floor(item.stSellCnt) : 0;
    const hasCashHistory = marketplace === 'CSFLOAT' && hasCurrentFloatHistory(item, now);
    const capacity = hasCashHistory && item.cf30 != null ? getSaleCapacity(item, marketplace, 2, now) : null;
    const weekly = capacity ? Math.min(item.cf7, capacity.daily * 7) : Number(item.cf7) || 0;
    const bid = marketplace === 'YOUPIN' ? item.ypo : item.cfo;
    const cashAnchor = Math.min(unitSellUsd, positive(bid) ? bid : Infinity,
      hasCashHistory && positive(item.cfAvg7) ? item.cfAvg7 : Infinity);
    const cashPenalty = Math.max(useBuyOrderForLeg2 ? 0.04 : 0.06, 1 - cashAnchor / unitSellUsd)
      + (hasCashHistory ? Math.min(0.05, qty / Math.max(1, weekly) * 0.05) : 0);
    const stressedAsk = Math.max(unitSteamUsd, hasAsk ? Number(item.stSellOrd) : 0)
      * (1 + (hasAsk ? 0.04 : 0.06) + (depth > 0 ? Math.min(0.05, qty / depth * 0.05) : 0));
    const price = Math.ceil(stressedAsk * 100 - 1e-8);
    const netCash = Math.max(0, floorCents(unitNetSellUsd * (1 - cashPenalty) - slippageUsd / qty));
    const maxQty = Math.min(qty, depth || qty, capacity?.qty ?? qty);
    const allocatedQty = netCash > 0 ? Math.min(maxQty, Math.floor(steamCents * share / price), Math.floor(wallet / price)) : 0;
    wallet -= allocatedQty * price;
    cash += allocatedQty * netCash;
    exitQty += allocatedQty;
    if (maxQty > 0) weightedConversion += share * netCash / price;
    if (allocatedQty < maxQty && netCash > 0) unfilled.push({ qty: maxQty - allocatedQty, price, netCash });
    if (hasAsk) observedExitUsd += qty * unitSteamUsd;
    if (hasCashHistory && weekly > 0) observedCashUsd += qty * unitSteamUsd;
  }

  // All exits draw on one Steam wallet. Pool sub-unit remainders after
  // proportional allocation, without exceeding the original order or supply.
  unfilled.sort((a, b) => b.netCash / b.price - a.netCash / a.price || a.price - b.price);
  for (const line of unfilled) {
    const units = Math.min(line.qty, Math.floor(wallet / line.price));
    wallet -= units * line.price;
    cash += units * line.netCash;
    exitQty += units;
  }

  const cashCents = cents(idleCashUsd - buyReserveUsd) + cash;
  const profitCents = cashCents - cents(capitalUsd);
  const coveragePct = Math.round(50 * (observedEntryUsd / Math.max(0.01, entryUsd)
    + observedExitUsd / Math.max(0.01, steamCommitment)));
  return {
    cashUsd: cashCents / 100,
    cashProfitUsd: profitCents / 100,
    walletUsd: wallet / 100,
    exitQty,
    coveragePct,
    cashCoveragePct: Math.round(100 * observedCashUsd / Math.max(0.01, steamCommitment)),
    profitUsd: (profitCents + Math.round(wallet * weightedConversion)) / 100
  };
}
