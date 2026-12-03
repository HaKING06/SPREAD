const HOUR_MS = 3600000;
const WEEK_MS = 7 * 24 * HOUR_MS;
const ASK_TTL_MS = 15 * 60 * 1000;

export function hasCurrentSteamAsk(item, now = Date.now()) {
  const age = now - Number(item.stAskVerifiedAt);
  return item.stSellOrd > 0 && age >= 0 && age < ASK_TTL_MS;
}

function recentSteamSales(item, now) {
  return (item.stSales || []).filter(({ t, p }) => {
    const age = now - Number(t) * 1000;
    return p > 0 && age >= 0 && age <= WEEK_MS;
  });
}

// Reprice the full cycle using observed depth and turnover when available.
// The residual Steam wallet is valued separately from executable cash proceeds.
export function evaluateExecutionStress({
  entryLines, exitLines, capitalUsd, idleCashUsd, buyReserveUsd,
  marketplace, useBuyOrderForLeg2, netSteam, now = Date.now()
}) {
  let observedEntryUsd = 0;
  let observedExitUsd = 0;
  let entryUsd = 0;
  const steamAvailable = entryLines.reduce((sum, { item, qty, unitSteamUsd, spentUsd }) => {
    const recent = recentSteamSales(item, now);
    const st7 = Number(item.st7) || 0;
    const hasSales = Boolean(item.stHist && recent.length && st7 > 0);
    entryUsd += spentUsd;
    if (hasSales) observedEntryUsd += spentUsd;
    const flowPressure = hasSales ? Math.min(0.06, qty / st7 * 0.06) : 0;
    const saleAnchor = hasSales ? Math.min(unitSteamUsd, ...recent.map(({ p }) => Number(p))) : unitSteamUsd;
    const salePrice = Math.max(0.01, saleAnchor * (1 - (hasSales ? 0.05 : 0.08) - flowPressure));
    return sum + qty * netSteam(salePrice);
  }, 0);

  const steamCommitment = exitLines.reduce((sum, line) => sum + line.qty * line.unitSteamUsd, 0);
  let spent = 0;
  let cash = 0;
  let exitQty = 0;
  let weightedConversion = 0;
  for (const { item, qty, unitSteamUsd, unitSellUsd, unitNetSellUsd } of exitLines) {
    const share = qty * unitSteamUsd / steamCommitment;
    const hasAsk = hasCurrentSteamAsk(item, now);
    const depth = hasAsk ? Number(item.stSellCnt) || 0 : 0;
    const cashSales = marketplace === 'CSFLOAT' ? Number(item.cf7) || 0 : 0;
    const cashAge = now - Number(item.cfVerifiedAt);
    const hasCashHistory = cashSales > 0 && cashAge >= 0 && cashAge <= WEEK_MS;
    const bid = Number(marketplace === 'YOUPIN' ? item.ypo : item.cfo) || 0;
    const quoteGap = bid > 0 && unitSellUsd > 0 ? Math.max(0, 1 - bid / unitSellUsd) : 0;
    const cashPenalty = Math.max(useBuyOrderForLeg2 ? 0.04 : 0.06, Math.min(0.14, quoteGap))
      + (hasCashHistory ? Math.min(0.05, qty / cashSales * 0.05) : 0);
    const price = Math.max(unitSteamUsd, hasAsk ? Number(item.stSellOrd) : 0)
      * (1 + (hasAsk ? 0.04 : 0.06) + (depth > 0 ? Math.min(0.05, qty / depth * 0.05) : 0));
    const netCash = unitNetSellUsd * (1 - cashPenalty);
    const allocatedQty = Math.max(0, Math.min(qty, Math.floor(steamAvailable * share / price)));
    spent += allocatedQty * price;
    cash += allocatedQty * netCash;
    exitQty += allocatedQty;
    weightedConversion += share * netCash / price;
    if (hasAsk) observedExitUsd += qty * unitSteamUsd;
  }

  const cashUsd = idleCashUsd - buyReserveUsd + cash;
  const walletUsd = Math.max(0, steamAvailable - spent);
  const coveragePct = Math.round(50 * (observedEntryUsd / Math.max(0.01, entryUsd)
    + observedExitUsd / Math.max(0.01, steamCommitment)));
  return {
    cashUsd,
    walletUsd,
    exitQty,
    coveragePct,
    profitUsd: Math.round((cashUsd + walletUsd * weightedConversion - capitalUsd) * 100) / 100
  };
}
