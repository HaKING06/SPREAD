export const MAX_ENTRY_PRODUCTS = 5;
export const MAX_EXIT_PRODUCTS = 10;
export const DIVERSIFIED_BUDGET_USD = 1500;
const DAY_MS = 86400000;

export function isCurrentQuote(timestamp, now, ttlMs) {
  const age = now - Number(timestamp);
  // The edge clock can run slightly ahead of the user's device.
  return timestamp > 0 && age >= -120000 && age < ttlMs;
}

export function hasCurrentSteamHistory(item, now = Date.now()) {
  if (!item?.stHist || (item.stHistoryScope && item.stHistoryScope !== 'exact-usd')) return false;
  if (item.stHistoryVerifiedAt != null) return isCurrentQuote(item.stHistoryVerifiedAt, now, DAY_MS);
  // A bundled historical observation is usable only while its last trade is recent.
  const sale = Array.isArray(item.stSales) && item.stSales.at(-1);
  return !sale ? item.stSales == null : isCurrentQuote(Number(sale.t) * 1000, now, DAY_MS * 7);
}

export function hasCurrentFloatHistory(item, now = Date.now()) {
  return isCurrentQuote(item?.cfVerifiedAt, now, DAY_MS);
}

export function isRareTradeItem(item) {
  return item.c === 'Gloves' || item.c === 'Knives' || /^★ /.test(item.n || '');
}

function count(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

// Keep all three windows on the same market. A Steam 24h observation
// cannot be subtracted from a Skinport week. Supply never proves demand.
export function getSaleCapacity(item, marketplace, leg, now = Date.now()) {
  if (!item) return { daily: 0, month: 0, observed: false, qty: 0 };
  const steam = leg === 1;
  const csfloat = !steam && marketplace !== 'YOUPIN' && hasCurrentFloatHistory(item, now);
  const observed = steam ? hasCurrentSteamHistory(item, now) : csfloat;
  const month = count(steam && observed ? item.st30 : csfloat ? item.cf30 : item.v30);
  const week = count(steam && observed ? item.st7 : csfloat ? item.cf7 : item.v7);
  const today = count(steam && observed ? item.st24 : csfloat ? item.cf24 : item.v24);
  // Drop the busiest day from each window, including a spike that happened
  // yesterday. A verified zero is authoritative even if a proxy is liquid.
  const weekPeak = observed ? Math.max(today, count(steam ? item.stPeakDay7 : item.cfPeakDay7)) : today;
  const monthPeak = observed ? Math.max(weekPeak, count(steam ? item.stPeakDay30 : item.cfPeakDay30)) : today;
  if (week > month || weekPeak >= week || monthPeak >= month) {
    return { daily: 0, month, observed, qty: 0 };
  }
  const monthRate = (month - monthPeak) / 29;
  const weekRate = (week - weekPeak) / 6;
  const daily = Math.min(monthRate, weekRate);
  const rare = isRareTradeItem(item);
  // A deep, sustained book can absorb a larger lot. Rare items retain
  // their own tighter upper limit regardless of reported turnover.
  const deep = !rare && daily >= 12 && month >= 360;
  const cap = Math.floor(daily * (deep ? (observed ? 5 : 4) : observed ? 3 : 2));
  return { daily, month, observed, qty: rare ? Math.min(observed ? 4 : 2, Math.max(1, cap)) : Math.max(1, cap) };
}
