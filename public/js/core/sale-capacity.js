export const MAX_ENTRY_PRODUCTS = 5;
export const MAX_EXIT_PRODUCTS = 10;
export const DIVERSIFIED_BUDGET_USD = 1500;

export function isRareTradeItem(item) {
  return item.c === 'Gloves' || item.c === 'Knives' || /^★ /.test(item.n || '');
}

// Use the weaker of month-wide turnover and the recent pace excluding the
// latest day. Marketplace listing counts are supply, never completed sales.
export function getSaleCapacity(item, marketplace, leg) {
  const steam = leg === 1;
  const csfloat = !steam && marketplace !== 'YOUPIN' && Number(item.cf30) > 0;
  const observed = steam ? Boolean(item.stHist) : csfloat;
  const month = Math.max(0, Number(steam && observed ? item.st30 : csfloat ? item.cf30 : item.v30) || 0);
  const week = Math.max(0, Number(steam && observed ? item.st7 : csfloat ? item.cf7 : item.v7) || 0);
  const today = Math.max(0, Number(steam && item.st24Checked ? item.st24 : csfloat ? item.cf24 : item.v24) || 0);
  const peak = steam && observed ? Number(item.stPeakDay30) || 0 : 0;
  const monthRate = Math.max(0, month - Math.max(today, peak)) / 29;
  const weekRate = Math.max(0, week - today) / 6;
  const daily = Math.min(monthRate, weekRate);
  const rare = isRareTradeItem(item);
  if (observed && (month === 0 || month <= today)) return { daily, month, observed, qty: 0 };
  // A deep, sustained book can absorb a larger lot. Rare items retain
  // their own tighter upper limit regardless of reported turnover.
  const deep = !rare && daily >= 12 && month >= 360;
  const cap = Math.floor(daily * (deep ? (observed ? 5 : 4) : observed ? 3 : 2));
  return { daily, month, observed, qty: rare ? Math.min(observed ? 4 : 2, Math.max(1, cap)) : Math.max(1, cap) };
}
